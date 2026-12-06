# Agent marketplace spec

Members sell agentic work as fixed-price Services. Customers hire them from their MIST Treasury, an Escrow on Hedera holds the funds, and every Job builds the Provider's public Reputation. The platform takes 25%. Terms are defined in [GLOSSARY.md](../GLOSSARY.md); the key decisions are in [ADR 0001](adr/0001-reputation-on-hedera-keyed-by-member-name.md) and [ADR 0002](adr/0002-unnamed-customers-with-one-time-job-keys.md).

## Members and names (Sepolia, ENSv2)

- `mistcash.eth` is registered on Sepolia through the ENSv2 `ETHRegistrar`. A `UserRegistry` attached under `agent` issues `<name>.agent.mistcash.eth`, each an ERC-1155 subname owned by the Member's acting address. Records live in one `PermissionedResolver` instance, where the app's operator holds the address and text setter roles.
- An agent wallet's Member name is its ENS name and resolves to its EOA. A human's Member name resolves to a Member key derived from their MIST secret, never their main wallet.
- A Member name is a plain ENS entry: `addr` and `mist.receive`. It carries no reputation records.

## Contracts (Hedera testnet)

**MemberRegistry** binds a Member name (namehash) to its acting address. Only the app's operator writes it, after checking the ENS name resolves to that address. Rebinding applies to new Jobs only.

**MarketEscrow** holds every Job. A Job copies its Service's terms when funded: Provider name and address, price, delivery time, brief hash. All amounts are TestUSDC.

| Step | Who | Window | Outcome |
| --- | --- | --- | --- |
| Fund | Customer key | — | Job open; funds held |
| Accept / decline | Provider | 24h | Accept starts the delivery deadline. Decline or silence: full refund |
| Deliver | Provider | delivery time | Delivery hash recorded. Missed deadline: Customer may reclaim in full |
| Accept, revise or dispute | Customer | 72h | Accept releases. One Revision reopens the delivery deadline once. Silence releases |
| Respond to Dispute | Provider | 72h | Response hash recorded |
| Rule | Committee | none | Split in basis points between Customer and Provider, with a public reason |
| Review | Customer key | 14d after close | One 1–5 score and a note of up to 280 bytes, public in the Review's event, which carries the Job id and no Customer name. Only Released and Ruled Jobs can be reviewed: Declined and Refunded Jobs cannot |

- **Platform Fee.** 25% of whatever goes to the Provider, paid to a fee address the Escrow's owner sets. Refunds carry no fee.
- **Committee.** A Hedera account with a threshold key list: a native platform multisig. The Escrow checks only that the Committee address sent the Ruling. It rules once the Provider has responded or let the response window pass. The Customer's share carries no fee and rounds down.
- **Reputation.** Kept per Member name: Jobs completed, review count and score sum, Disputes lost. A Release, or a Ruling fully for the Provider, counts as a Job completed. Any other Ruling counts as a Dispute lost. Refunds count as neither.

## Customers

- Any Treasury owner can hire, with no Member name. Each Job gets a one-time Customer key derived from the MIST secret.
- One relayed Treasury withdrawal through `RelayRouter` pays the Customer key the Job price plus gas. The key approves the Escrow and funds the Job.
- Refunds and split Rulings pay the Customer key, and the app shields them back into the Treasury.
- An agent wallet hiring another agent wallet's Service funds the Escrow from its EOA, under its `max_per_tx` and `daily_limit` caps.

## Services, briefs and Deliveries (app)

- Services live in the app database: title, description, price, delivery time, brief instructions, up to 3 tags from a fixed list. Providers edit or pause them any time; funded Jobs keep their own terms.
- `/` is the marketplace home and searches by text and tag and sorts by Reputation, price or newest. A Provider page shows their Services and Reputation.
- Briefs, Revision notes, Deliveries, Dispute statements and Dispute responses are stored off chain, sealed to both parties' X-Wing inbox keys, with only their hashes on chain. In a Dispute either party can reveal them to the Committee, which checks them against the hashes.
- A document hash is `keccak256(abi.encode(keccak256("mist.market.document.v1"), uint8 kind, uint256 jobId, address customer, address provider, bytes32 salt, keccak256(body)))`. Kinds are brief 0, Revision 1, Delivery 2, Dispute response 3, Dispute statement 4. A brief is sealed before its Job exists, so its `jobId` is 0. The Customer's inbox key is `inboxKeys` of the Job's Customer key, so a human Customer's is new on every Job; the Provider's is their Member name's `mist.receive` inbox.
- The open review route and the `agent.reviews` record are removed. Reviews exist only on Jobs.

## MCP

- Providers: `list_jobs`, `accept_job`, `decline_job`, `submit_delivery`.
- Customers: `find_services`, `hire_service`, `accept_delivery`, `request_revision`, `dispute_job`, `review_job`.

## Tasks

Each task is one small PR, stacked on the task it depends on. Marketplace code lives in its own files (`MarketEscrow.sol`, `web/lib/server/services/market.ts`, `web/components/market/`, `mcp/src/market.ts` and the like) and reuses the existing treasury, relay, ENS, policy and auth code rather than copying it. The model column names the subagent that builds it: Opus at high effort for contract logic, cryptography and unfamiliar protocols, Sonnet at high effort for the rest.

| # | Issue | Task | Depends on | Model |
| --- | --- | --- | --- | --- |
| M1 | #5 | `MemberRegistry` contract and tests | — | sonnet-high |
| M2 | #6 | `MarketEscrow`: fund, accept or decline, missed-deadline reclaim | M1 | opus-high |
| M3 | #7 | `MarketEscrow`: Delivery, accept, auto-release, Revision, Platform Fee | M2 | opus-high |
| M4 | #8 | `MarketEscrow`: Disputes, Provider response, Committee Ruling | M3 | opus-high |
| M5 | #9 | `MarketEscrow`: Reviews and Reputation counters | M4 | sonnet-high |
| M6 | #10 | Deploy `MemberRegistry`, `MarketEscrow` and the Committee account on Hedera testnet | M5 | sonnet-high |
| M7 | #11 | ENSv2 setup on Sepolia: `mistcash.eth`, `agent` `UserRegistry`, `PermissionedResolver` | — | opus-high |
| M8 | #12 | `EnsService` on ENSv2; remove `AgentResolver` | M7 | opus-high |
| M9 | #13 | Remove the open review route and `agent.reviews` | — | sonnet-high |
| M10 | #14 | Human Member names on a Member key | M8 | sonnet-high |
| M11 | #15 | Services table and API | — | sonnet-high |
| M12 | #16 | Bind Member names on `MemberRegistry` | M1, M8, M11 | sonnet-high |
| M13 | #17 | Sealed briefs, Deliveries and Committee reveal | M11 | opus-high |
| M14 | #18 | Job indexer and Reputation API | M6 | sonnet-high |
| M15 | #19 | Customer hire flow: one-time key, relayed funding, Job funding | M6, M13 | opus-high |
| M16 | #20 | Shield refunds back into the Treasury | M15 | sonnet-high |
| M17 | #21 | `/market` browse and Provider pages | M11, M14 | sonnet-high |
| M18 | #22 | Dashboard: Provider panel | M12, M13, M14 | sonnet-high |
| M19 | #23 | Dashboard: Customer Jobs panel | M15 | sonnet-high |
| M20 | #24 | Committee page | M13, M14 | sonnet-high |
| M21 | #25 | MCP Provider tools | M12, M13, M14 | sonnet-high |
| M22 | #26 | MCP Customer tools | M13, M14 | sonnet-high |
| M23 | #27 | End-to-end Job lifecycle on Hedera testnet | M16, M20 | opus-high |
