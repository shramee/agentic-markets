// The Committee's caseload: Jobs in Dispute or already Ruled, each with the
// documents the Escrow records and what a party has revealed of them. Openings
// are returned only for these Jobs; the page checks them against the Job's
// on-chain hashes itself.
import 'server-only';
import { documentSlots, type DisputeCase } from '../../shared/market-committee';
import { MarketDocuments } from './market-documents';
import { MarketIndexer } from './market-indexer';

/** Most recent Rulings listed after the open Disputes. */
const RULED_LIMIT = 20;
const OPEN_LIMIT = 200;

export const MarketCommittee = {
  /** Open Disputes first, newest first, then the latest Rulings. */
  cases(): DisputeCase[] {
    const jobs = [
      ...MarketIndexer.jobs({ statuses: ['Disputed'], limit: OPEN_LIMIT, offset: 0 }),
      ...MarketIndexer.jobs({ statuses: ['Ruled'], limit: RULED_LIMIT, offset: 0 }),
    ];
    return jobs.map((job) => ({
      job,
      documents: documentSlots(job).map((slot) => ({
        ...slot,
        stored: MarketDocuments.get(slot.hash) !== undefined,
        opening: MarketDocuments.revealed(slot.hash),
      })),
    }));
  },
};
