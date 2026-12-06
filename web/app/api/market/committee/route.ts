import { marketEnv } from '@/lib/server/env';
import { handle, json } from '@/lib/server/http';
import { MarketCommittee } from '@/lib/server/services/market-committee';
import { mistChain } from '@/lib/server/chain';
import { MarketIndexer } from '@/lib/server/services/market-indexer';

/** The latest block's time, which the Escrow's deadlines are measured against; the server's clock if the chain is unreachable. */
async function chainTime(): Promise<number> {
  try {
    return Number((await mistChain().publicClient.getBlock()).timestamp);
  } catch {
    return Math.floor(Date.now() / 1000);
  }
}

/**
 * The Committee's caseload: Jobs in Dispute, then the latest Ruled, each with its documents
 * and the openings parties revealed. Openings are only returned for Jobs in Dispute or Ruled.
 */
export const GET = handle(async () => {
  const m = marketEnv();
  await MarketIndexer.fresh();
  return json({ escrow: m.escrow, committee: m.committee, now: await chainTime(), cases: MarketCommittee.cases() });
});
