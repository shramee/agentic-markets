'use client';
// The dashboard's landing section: the Treasury, what needs the owner, then one
// card for every section with its numbers, each linking to its section.
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Score } from '@/components/market/Reputation';
import { customerJobs, type CustomerJobs as CustomerData } from '@/lib/client/jobs';
import { useMist } from '@/lib/client/MistProvider';
import {
  agentTotals,
  customerSummary,
  customerTodo,
  gasLow,
  nativeText,
  providerFigures,
  providerJobs,
  providerTodo,
  refundsHeld,
  singleFlight,
  type OverviewAgent,
  type ProviderFigures,
  type ProviderTodo,
} from '@/lib/client/overview';
import type { ReputationView } from '@/lib/shared/market-jobs';
import { useToken } from './format';
import { sectionHref, type SectionId } from './sections';
import { TreasuryPanel } from './TreasuryPanel';

const REFRESH_MS = 15_000;
/** The Customer and Provider reads scan the chain and the Job index, so they run less often. */
const SLOW_REFRESH_MS = 60_000;

/** Loads on mount, right after each dashboard task and every `every` ms while idle. A load never starts while the last is running. */
function usePolled<T>(load: () => Promise<T>, every = REFRESH_MS) {
  const { task } = useMist();
  const [state, setState] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });
  const run = useMemo(
    () =>
      singleFlight(() =>
        load().then(
          (data) => setState({ data, error: null }),
          (e: Error) => setState((s) => ({ ...s, error: e.message })),
        ),
      ),
    [load],
  );
  useEffect(() => {
    if (!task) void run(true);
  }, [task, run]);
  useEffect(() => {
    if (task) return;
    const timer = setInterval(() => void run(), every);
    return () => clearInterval(timer);
  }, [task, run, every]);
  return state;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface MemberStats extends ProviderFigures {
  name: string;
  todo: ProviderTodo[];
  reputation: ReputationView;
}

function Figure({ label, value, unit, testId }: { label: string; value: ReactNode; unit?: string; testId?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value" data-testid={testId}>
        {value}
        {unit && <small>{unit}</small>}
      </span>
    </div>
  );
}

function Card({ section, params, title, children }: { section: SectionId; params?: Record<string, string>; title: string; children: ReactNode }) {
  return (
    <Link href={sectionHref(section, params)} className="panel overview-card" aria-label={`${title} overview`}>
      <div className="panel-head">
        <h2>{title}</h2>
        <span className="go">Open →</span>
      </div>
      <div className="panel-body">{children}</div>
    </Link>
  );
}

const Problem = ({ error }: { error: string | null }) => (error ? <div className="notice error">{error}</div> : null);
const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
/** The primary button of an empty card: the card around it is the link, so this only looks like a button. */
const Cta = ({ children }: { children: ReactNode }) => <span className="btn sm coral">{children}</span>;

export function Overview() {
  const t = useToken();
  const { config, api, publicClient, customerKey, keyStore } = useMist();
  const market = !!config.market;

  const agents = usePolled(useCallback(async () => (await api<{ agents: OverviewAgent[] }>('/api/agents')).agents, [api]));
  const keys = usePolled(useCallback(async () => (await api<{ keys: unknown[] }>('/api/keys')).keys.length, [api]));
  const customer = usePolled<CustomerData | null>(useCallback(async () => (market ? customerJobs(config, publicClient, customerKey, api, keyStore) : null), [market, config, publicClient, customerKey, keyStore, api]), SLOW_REFRESH_MS);
  const provider = usePolled<MemberStats[]>(
    useCallback(async () => {
      if (!market) return [];
      const [{ members }, block] = await Promise.all([api<{ members: string[] }>('/api/market/services/mine'), publicClient.getBlock()]);
      const now = Number(block.timestamp);
      return Promise.all(
        members.map(async (name): Promise<MemberStats> => {
          const [{ reputation }, jobs] = await Promise.all([
            api<{ reputation: ReputationView }>(`/api/market/providers/${encodeURIComponent(name)}?limit=1`),
            providerJobs(api, name),
          ]);
          return { name, reputation, todo: providerTodo(jobs, now), ...providerFigures(jobs, now) };
        }),
      );
    }, [market, api, publicClient]),
    SLOW_REFRESH_MS,
  );

  const totals = agents.data && agentTotals(agents.data, t.decimals);
  const summary = customer.data && customerSummary(customer.data.jobs.map((j) => j.job), customer.data.now);
  const refunds = customer.data && refundsHeld(customer.data.jobs);

  // What needs the owner, most pressing first: Customer items, then Provider items for every Member name and agent wallet, then wallets low on gas.
  // Each item opens the Job or action it names.
  const needs: { key: string; href: string; text: string }[] = [];
  if (customer.data) {
    const todo = customerTodo(customer.data.jobs.map((j) => j.job), customer.data.now);
    const text = { accept: 'Inspect the Delivery on', review: 'Leave a Review on', reclaim: 'Reclaim' };
    for (const j of todo) needs.push({ key: `${j.action}-${j.id}`, href: sectionHref('activity', { job: j.id }), text: `${text[j.action]} Job #${j.id}` });
  }
  if (refunds?.keys) needs.push({ key: 'refunds', href: sectionHref('activity', { focus: 'refunds' }), text: `Shield ${t.format(refunds.usdc)} ${t.symbol} in refunds` });
  const providerText = { respond: 'Answer the Dispute on', accept: 'Accept', deliver: 'Deliver' };
  for (const m of provider.data ?? []) {
    for (const j of m.todo) needs.push({ key: `${j.action}-${m.name}-${j.id}`, href: sectionHref('activity', { pjob: j.id }), text: `${providerText[j.action]} Job #${j.id} as ${m.name}` });
  }
  for (const a of agents.data ?? []) {
    if (gasLow(a, config.agentGas)) needs.push({ key: `gas-${a.id}`, href: sectionHref('wallets', { topup: a.id }), text: `Top up gas for ${a.ensSubname ?? a.name}` });
  }

  return (
    <div className="console-section">
      <TreasuryPanel />

      {needs.length > 0 && (
        <section className="panel" aria-label="Needs your attention">
          <div className="panel-head">
            <h2>Needs your attention</h2>
            <span className="tag coral">{needs.length}</span>
          </div>
          <div className="panel-body">
            <ul className="overview-needs" data-testid="overview-needs">
              {needs.map((n) => (
                <li key={n.key}>
                  <Link href={n.href}>{n.text} →</Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <div className="overview">
        {market && (
          <Card section="hire" title="Hire a Service">
            <Empty>
              <Cta>Browse Services</Cta>
            </Empty>
          </Card>
        )}

        {market && (
          <Card section="activity" title="Activity">
            <Problem error={customer.error} />
            {!summary || !customer.data ? (
              <Empty>Reading your Jobs from the Escrow…</Empty>
            ) : customer.data.jobs.length === 0 ? (
              <Empty>
                No Jobs yet.
                <Cta>Hire a Service</Cta>
              </Empty>
            ) : (
              <>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }} data-testid="overview-job-statuses">
                  {summary.byStatus.map((s) => (
                    <span key={s.status} className="tag">
                      {s.status} {s.count}
                    </span>
                  ))}
                </div>
                <div className="overview-numbers">
                  <Figure label="Delivery to inspect" value={summary.inspect} testId="overview-inspect" />
                  <Figure label="Review to leave" value={summary.review} testId="overview-review" />
                  {summary.reclaim > 0 && <Figure label="Job to reclaim" value={summary.reclaim} testId="overview-reclaim" />}
                  <Figure label="Refunds to shield" value={refunds ? t.format(refunds.usdc) : '…'} unit={t.symbol} testId="overview-refunds" />
                </div>
              </>
            )}
          </Card>
        )}

        {market && (
          <Card section="offer" params={provider.data?.length === 0 ? { claim: '1' } : undefined} title="Offer services">
            <Problem error={provider.error} />
            {!provider.data ? (
              <Empty>Loading your Member names…</Empty>
            ) : provider.data.length === 0 ? (
              <Empty>
                Not a Provider yet.
                <Cta>Claim a Member name</Cta>
              </Empty>
            ) : (
              provider.data.map((m) => (
                <div key={m.name} className="stack-sm overview-member" aria-label={`Provider ${m.name}`}>
                  <strong>{m.name}</strong>
                  <div className="overview-numbers">
                    <div className="stat">
                      <span className="stat-label">Reputation</span>
                      <span style={{ fontSize: 14 }} data-testid="overview-reputation">
                        {m.reputation.averageScore === null ? <span className="faint">No Reviews yet</span> : <Score value={m.reputation.averageScore} />}
                      </span>
                      <span className="faint" style={{ fontSize: 12 }}>
                        {plural(m.reputation.reviewCount, 'Review', 'Reviews')}
                      </span>
                    </div>
                    <Figure label="Jobs completed" value={m.reputation.jobsCompleted} testId="overview-completed" />
                    <Figure label="Earned" value={t.format(m.earned)} unit={t.symbol} testId="overview-earned" />
                    <Figure label="Need action" value={m.toAccept + m.toDeliver + m.toRespond} testId="overview-need-action" />
                  </div>
                </div>
              ))
            )}
          </Card>
        )}

        <Card section="wallets" params={totals?.count === 0 ? { create: '1' } : undefined} title="Agent wallets">
          <Problem error={agents.error} />
          {!totals || !agents.data ? (
            <Empty>Loading agent wallets…</Empty>
          ) : totals.count === 0 ? (
            <Empty>
              No agent wallets yet.
              <Cta>Create agent wallet</Cta>
            </Empty>
          ) : (
            <>
              <div className="overview-numbers">
                <Figure label="Agent wallets" value={totals.count} testId="overview-agents" />
                <Figure label={`${t.symbol} held`} value={t.format(totals.usdc)} testId="overview-agents-usdc" />
                <Figure label={`${config.nativeSymbol} held`} value={nativeText(totals.native)} testId="overview-agents-native" />
                <Figure label="Spent today" value={t.format(totals.spentToday)} unit={`of ${t.format(totals.dailyLimit)}`} testId="overview-agents-spent" />
              </div>
              <table className="log">
                <tbody>
                  {agents.data.map((a) => (
                    <tr key={a.id}>
                      <td>{a.ensSubname ?? a.name}</td>
                      <td>
                        {t.format(a.spentToday)} / {t.format(a.dailyLimit)} {t.symbol} today
                      </td>
                      <td className="faint">max {t.format(a.maxPerTx)} per payment</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Card>

        <Card section="mcp" title="MCP access">
          <Problem error={keys.error} />
          {keys.data === null ? (
            <Empty>Loading keys…</Empty>
          ) : keys.data === 0 ? (
            <Empty>
              No API key yet.
              <Cta>Create an MCP key</Cta>
            </Empty>
          ) : (
            <Figure label="API keys" value={keys.data} testId="overview-keys" />
          )}
        </Card>
      </div>
    </div>
  );
}
