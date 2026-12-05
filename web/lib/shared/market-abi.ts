// The slice of MarketEscrow and MemberRegistry the indexer reads: every event,
// the Reputation counters and the windows the Escrow was deployed with.
import { parseAbi } from 'viem';

export const MARKET_ABI = parseAbi([
  'event JobFunded(uint256 indexed jobId, bytes32 indexed providerName, address indexed provider, address customer, uint256 price, uint64 deliveryTime, bytes32 briefHash)',
  'event JobAccepted(uint256 indexed jobId, uint64 deliverBy)',
  'event JobDeclined(uint256 indexed jobId)',
  'event JobRefunded(uint256 indexed jobId, address indexed customer, uint256 amount)',
  'event JobDelivered(uint256 indexed jobId, bytes32 deliveryHash)',
  'event DeliveryAccepted(uint256 indexed jobId)',
  'event RevisionRequested(uint256 indexed jobId, bytes32 revisionHash, uint64 deliverBy)',
  'event JobReleased(uint256 indexed jobId, address indexed provider, uint256 amount, uint256 fee)',
  'event JobDisputed(uint256 indexed jobId, bytes32 disputeHash, uint64 respondBy)',
  'event DisputeResponded(uint256 indexed jobId, bytes32 responseHash)',
  'event JobRuled(uint256 indexed jobId, uint16 customerBps, string reason)',
  'event JobReviewed(uint256 indexed jobId, bytes32 indexed providerName, uint8 score, string note)',
  'event MemberBound(bytes32 indexed namehash, address indexed account)',
  'function reputationOf(bytes32 providerName) view returns ((uint64 jobsCompleted, uint64 reviewCount, uint64 scoreSum, uint64 disputesLost))',
  'function acceptWindow() view returns (uint64)',
  'function inspectionWindow() view returns (uint64)',
  'function responseWindow() view returns (uint64)',
  'function REVIEW_WINDOW() view returns (uint64)',
]);
