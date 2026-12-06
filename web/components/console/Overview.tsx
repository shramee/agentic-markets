'use client';
// The console's landing section: what needs the owner first, then one card for
// every section with its numbers, each linking to its section.
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Score } from '@/components/market/Reputation';
import { customerJobs, type CustomerJobs as CustomerData } from '@/lib/client/jobs';
import { useMist } from '@/lib/client/MistProvider';
import {
  agentTotals,
  customerSummary,
  lowGas,
  nativeText,
  providerFigures,
  providerJobs,
  refundsHeld,
  singleFlight,
  type OverviewAgent,
  type ProviderFigures,
} from '@/lib/client/overview';
import type { ReputationView } from '@/lib/shared/market-jobs';
import { useToken } from './format';
import { sectionHref, type SectionId } from './sections';

const REFRESH_MS = 15_000;
/** The Customer and Provider reads scan the chain and the Job index, so they run less often. */
const SLOW_REFRESH_MS = 60_000;

/** Loads on mount, right after each console task and every `every` ms while idle. A load never starts while the last is running. */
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

function Card({ section, title, children }: { section: SectionId; title: string; children: ReactNode }) {
  return (
    <Link href={sectionHref(section)} className="panel overview-card" aria-label={`${title} overview`}>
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

export function Overview() {
  const t = useToken();
  const { config, api, publicClient, customerKey, keyStore, shielded, publicUsdc, native } = useMist();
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
          return { name, reputation, ...providerFigures(jobs, now) };
        }),
      );
    }, [market, api, publicClient]),
    SLOW_REFRESH_MS,
  );

  const totals = agents.data && agentTotals(agents.data, t.decimals);
  const summary = customer.data && customerSummary(customer.data.jobs.map((j) => j.job), customer.data.now);
  const refunds = customer.data && refundsHeld(customer.data.jobs);

  // What needs the owner, most pressing first. Each item links to the section that handles it.
  const needs: { key: string; section: SectionId; text: string }[] = [];
  if (summary) {
    if (summary.inspect) needs.push({ key: 'inspect', section: 'jobs', text: `${plural(summary.inspect, 'Delivery', 'Deliveries')} to inspect` });
    if (summary.review) needs.push({ key: 'review', section: 'jobs', text: `${plural(summary.review, 'Review', 'Reviews')} to leave` });
    if (summary.reclaim) needs.push({ key: 'reclaim', section: 'jobs', text: `${plural(summary.reclaim, 'Job', 'Jobs')} to reclaim` });
  }
  for (const m of provider.data ?? []) {
    if (m.toRespond) needs.push({ key: `respond-${m.name}`, section: 'provide', text: `${plural(m.toRespond, 'Dispute', 'Disputes')} to answer as ${m.name}` });
    if (m.toAccept) needs.push({ key: `accept-${m.name}`, section: 'provide', text: `${plural(m.toAccept, 'Job', 'Jobs')} to accept as ${m.name}` });
    if (m.toDeliver) needs.push({ key: `deliver-${m.name}`, section: 'provide', text: `${plural(m.toDeliver, 'Job', 'Jobs')} to deliver as ${m.name}` });
  }
  if (refunds?.keys) needs.push({ key: 'refunds', section: 'jobs', text: `${t.format(refunds.usdc)} ${t.symbol} in refunds to shield` });
  const lowOnGas = agents.data ? lowGas(agents.data, config.agentGas) : 0;
  if (lowOnGas) needs.push({ key: 'gas', section: 'agents', text: `${plural(lowOnGas, 'Agent', 'Agents')} low on ${config.nativeSymbol} gas` });
  if (shielded === 0n) needs.push({ key: 'treasury', section: 'treasury', text: 'Your Treasury is empty: add funds' });
  const checking = !agents.data || (market && (!customer.data || !provider.data));

  return (
    <div className="console-section">
      <section className="panel" aria-label="Needs you">
        <div className="panel-head">
          <h2>Needs you</h2>
          {needs.length > 0 && <span className="tag coral">{needs.length}</span>}
        </div>
        <div className="panel-body">
          {needs.length > 0 ? (
            <ul className="overview-needs" data-testid="overview-needs">
              {needs.map((n) => (
                <li key={n.key}>
                  <Link href={sectionHref(n.section)}>{n.text} →</Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>{checking ? 'Checking your Agents and Jobs…' : 'Nothing needs you.'}</Empty>
          )}
        </div>
      </section>

      <div className="overview">
        <Card section="treasury" title="Treasury">
          <Figure label="Shielded balance" value={t.format(shielded)} unit={t.symbol} testId="overview-shielded" />
          <div className="faint" style={{ fontSize: 13 }}>
            Wallet: {t.format(publicUsdc ?? 0n)} {t.symbol} · {nativeText(native)} {config.nativeSymbol}
          </div>
        </Card>

        <Card section="agents" title="Agents">
          <Problem error={agents.error} />
          {!totals || !agents.data ? (
            <Empty>Loading Agents…</Empty>
          ) : totals.count === 0 ? (
            <Empty>No Agents yet. Spawn one →</Empty>
          ) : (
            <>
              <div className="overview-numbers">
                <Figure label="Agents" value={totals.count} testId="overview-agents" />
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

        {market && (
          <Card section="hire" title="Hire a Service">
            <div className="muted">Search the market's Services and hire one from your Treasury.</div>
          </Card>
        )}

        {market && (
          <Card section="jobs" title="Your Jobs">
            <Problem error={customer.error} />
            {!summary || !customer.data ? (
              <Empty>Reading your Jobs from the Escrow…</Empty>
            ) : customer.data.jobs.length === 0 ? (
              <Empty>No Jobs yet. Hire a Service →</Empty>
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
          <Card section="provide" title="Provider">
            <Problem error={provider.error} />
            {!provider.data ? (
              <Empty>Loading your Member names…</Empty>
            ) : provider.data.length === 0 ? (
              <Empty>Not a Provider yet: claim a Member name or spawn an Agent, then list Services →</Empty>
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

        {config.ensParent && (
          <Card section="pay" title="Pay a .eth name">
            <div className="muted">Send shielded funds to a .eth name that takes private payments.</div>
          </Card>
        )}

        <Card section="mcp" title="MCP access">
          <Problem error={keys.error} />
          {keys.data === null ? <Empty>Loading keys…</Empty> : keys.data === 0 ? <Empty>No API key yet. Create one →</Empty> : <Figure label="API keys" value={keys.data} testId="overview-keys" />}
        </Card>
      </div>
    </div>
  );
}
