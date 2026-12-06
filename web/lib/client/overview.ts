// The numbers on the console's Overview, folded from what the services and
// APIs already return: the Agent list, the Customer's and a Provider's Jobs.
import { formatEther, parseEther } from 'viem';
import { toUnits } from '@/lib/shared/config';
import { customerStanding } from '@/lib/shared/market-escrow';
import { JOB_STATUSES, type JobStatus, type JobView } from '@/lib/shared/market-jobs';
import { jobActions } from '@/lib/shared/market-provider';

/** What `GET /api/agents` returns per Agent that the Overview adds up. */
export interface AgentFigures {
  /** Decimal strings, as the API formats them. */
  balanceUsdc: string;
  balanceNative: string;
  /** Token base units. */
  spentToday: number;
  dailyLimit: number;
  maxPerTx: number;
}

/** An Agent as `GET /api/agents` lists it, with the figures the Overview adds up. */
export interface OverviewAgent extends AgentFigures {
  id: string;
  name: string;
  ensSubname: string | null;
}

export interface AgentTotals {
  count: number;
  /** Token base units. */
  usdc: bigint;
  /** Wei. */
  native: bigint;
  spentToday: bigint;
  dailyLimit: bigint;
}

export function agentTotals(agents: AgentFigures[], tokenDecimals: number): AgentTotals {
  const total: AgentTotals = { count: agents.length, usdc: 0n, native: 0n, spentToday: 0n, dailyLimit: 0n };
  for (const a of agents) {
    total.usdc += toUnits(a.balanceUsdc, tokenDecimals);
    total.native += parseEther(a.balanceNative);
    total.spentToday += BigInt(a.spentToday);
    total.dailyLimit += BigInt(a.dailyLimit);
  }
  return total;
}

export const nativeText = (wei: bigint) => Number(formatEther(wei)).toLocaleString(undefined, { maximumFractionDigits: 4 });

export interface CustomerSummary {
  /** Jobs per status, in the Escrow's order, for the statuses that have any. */
  byStatus: { status: JobStatus; count: number }[];
  /** Jobs whose Delivery is open to inspect. */
  inspect: number;
  /** Closed Jobs still open to a Review. */
  review: number;
  /** Jobs the Provider let lapse, which the Customer can reclaim. */
  reclaim: number;
}

/** A Job waiting on the Customer, and what it waits for: a Delivery to inspect (`accept`), a Review to leave or a Job to reclaim. */
export interface CustomerTodo {
  id: string;
  action: 'accept' | 'review' | 'reclaim';
}

/** The Customer's Jobs that wait on them at `now` (unix seconds, the Escrow's clock): Deliveries, then Reviews, then reclaims, each in Job order. */
export function customerTodo(jobs: JobView[], now: number): CustomerTodo[] {
  const actions = jobs.map((job) => ({ id: job.id, actions: customerStanding(job, now).actions }));
  return (['accept', 'review', 'reclaim'] as const).flatMap((action) => actions.filter((j) => j.actions.includes(action)).map((j) => ({ id: j.id, action })));
}

/** The Customer's Jobs by status and the ones waiting on them, at `now` (unix seconds, the Escrow's clock). */
export function customerSummary(jobs: JobView[], now: number): CustomerSummary {
  const summary: CustomerSummary = { byStatus: [], inspect: 0, review: 0, reclaim: 0 };
  for (const status of JOB_STATUSES) {
    const count = jobs.filter((j) => j.status === status).length;
    if (count) summary.byStatus.push({ status, count });
  }
  for (const { action } of customerTodo(jobs, now)) {
    if (action === 'accept') summary.inspect++;
    else summary[action]++;
  }
  return summary;
}

export interface ProviderFigures {
  /** Token base units: what Released and Ruled Jobs paid the Provider. */
  earned: bigint;
  /** Funded Jobs to accept or decline, Accepted Jobs to deliver, Disputes to answer. */
  toAccept: number;
  toDeliver: number;
  toRespond: number;
}

/** A Job waiting on the Provider: a Funded Job to accept, an Accepted one to deliver, or a Dispute to answer (`respond`). */
export interface ProviderTodo {
  id: string;
  action: 'accept' | 'deliver' | 'respond';
}

/** The Provider's Jobs that wait on them at `now`: Disputes, then Jobs to accept, then Jobs to deliver, each in Job order. */
export function providerTodo(jobs: JobView[], now: number): ProviderTodo[] {
  const actions = jobs.map((job) => ({ id: job.id, actions: jobActions(job, now).map((a) => a.action) }));
  return (['respond', 'accept', 'deliver'] as const).flatMap((action) => actions.filter((j) => j.actions.includes(action)).map((j) => ({ id: j.id, action })));
}

export function providerFigures(jobs: JobView[], now: number): ProviderFigures {
  const f: ProviderFigures = { earned: 0n, toAccept: 0, toDeliver: 0, toRespond: 0 };
  for (const job of jobs) if ((job.status === 'Released' || job.status === 'Ruled') && job.paidToProvider) f.earned += BigInt(job.paidToProvider);
  for (const { action } of providerTodo(jobs, now)) {
    if (action === 'accept') f.toAccept++;
    else if (action === 'deliver') f.toDeliver++;
    else f.toRespond++;
  }
  return f;
}

/** The recent payments of every agent wallet, newest first: the activity `GET /api/agents` returns per wallet. */
export function recentPayments<L extends { id: number; created_at: string }>(agents: { name: string; ensSubname: string | null; logs: L[] }[], limit = 20): { wallet: string; log: L }[] {
  return agents
    .flatMap((a) => a.logs.map((log) => ({ wallet: a.ensSubname ?? a.name, log })))
    .sort((a, b) => b.log.created_at.localeCompare(a.log.created_at) || b.log.id - a.log.id)
    .slice(0, limit);
}

/** Agent wallets whose gas is under half of what a fresh agent wallet gets (the rule the Agent wallets section's funding default uses). */
export const gasLow = (agent: Pick<AgentFigures, 'balanceNative'>, agentGas: string) => Number(agent.balanceNative) < Number(agentGas) / 2;
export const lowGas = (agents: Pick<AgentFigures, 'balanceNative'>[], agentGas: string) => agents.filter((a) => gasLow(a, agentGas)).length;

/** The TestUSDC sitting on the Customer's keys, which Refunds shields into the Treasury; each key counted once. */
export function refundsHeld(jobs: { key: { index: number }; usdc: bigint }[]): { keys: number; usdc: bigint } {
  const byKey = new Map<number, bigint>();
  for (const j of jobs) byKey.set(j.key.index, j.usdc);
  const held = [...byKey.values()].filter((u) => u > 0n);
  return { keys: held.length, usdc: held.reduce((a, b) => a + b, 0n) };
}

const PAGE = 200;

/** Every Job of one Member name's Provider, read through the Jobs API a page at a time. */
export async function providerJobs(api: <T>(path: string) => Promise<T>, member: string): Promise<JobView[]> {
  const jobs: JobView[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = (await api<{ jobs: JobView[] }>(`/api/market/jobs?provider=${encodeURIComponent(member)}&limit=${PAGE}&offset=${offset}`)).jobs;
    jobs.push(...page);
    if (page.length < PAGE) return jobs;
  }
}

/**
 * Runs `load` one at a time. A call made while a load is running is dropped,
 * or with `queue` it runs once after that load settles. `load` must not reject.
 */
export function singleFlight(load: () => Promise<void>) {
  let running = false;
  let queued = false;
  const run = async (queue = false): Promise<void> => {
    if (running) {
      if (queue) queued = true;
      return;
    }
    running = true;
    try {
      await load();
    } finally {
      running = false;
    }
    if (queued) {
      queued = false;
      await run();
    }
  };
  return run;
}
