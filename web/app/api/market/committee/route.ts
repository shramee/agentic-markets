import { marketEnv } from '@/lib/server/env';
import { handle, json } from '@/lib/server/http';
import { MarketCommittee } from '@/lib/server/services/market-committee';
import { MarketIndexer } from '@/lib/server/services/market-indexer';

/**
 * The Committee's caseload: Jobs in Dispute, then the latest Ruled, each with its documents
 * and the openings parties revealed. Openings are only returned for Jobs in Dispute or Ruled.
 */
export const GET = handle(async () => {
  const m = marketEnv();
  await MarketIndexer.fresh();
  return json({ escrow: m.escrow, committee: m.committee, cases: MarketCommittee.cases() });
});
