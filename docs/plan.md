# Build plan and AI log

This project was built with Claude Code (Claude Opus 5.5) working from the plan below. The log records the prompt, the decisions made while building, and every commit.

## Prompt

The author gave Claude the plan in the next section and this instruction:

> For dev, deploy /www/mist/ core contracts with anvil. and have a fully functional app there.
> Use local /www/mist/sdk instead of using npm, it's not released yet.

## Plan

1. **On-chain and SDK.** MIST core (`chamber`, `registrar`, `reserve`, test USDC) on Hedera testnet (296). `@mistcash/sdk` with a viem `ChainAdapter`, proving in a WebGPU Web Worker, a MIST secret from a wallet signature, a `localStorage` `StorageAdapter`, and `restoreKeyIndices()` on startup. One `.eth` parent on Sepolia with an operator-written resolver. Each agent gets `addr`, `text("mist.receive")` and `text("agent.reviews")`.
2. **Services.** `MistTreasuryService` (browser): `addToTreasury`, `getShieldedBalance`, `fundAgentWallet`. `EnsService`, `AgentService` and `PolicyService` (server).
3. **Backend.** `agents` and `tx_logs` tables. Routes for agents, policy, reviews and ENS resolution, plus MCP routes (`wallet`, `sign-and-send`, `pay-ens`) behind `Bearer <apiKey>`.
4. **Frontend.** Landing page (hero, three feature cards, an interactive architecture diagram, a quick-start snippet). The `/app` console has Treasury, Agent Fleet and Pay `.eth` panels. Midnight `#010511`, Azure `#0046DE`, Coral `#FE8192`. Josefin Sans and Sen. Sharp 1px gridlines.
5. **MCP server.** `get_agent_wallet`, `pay_x402`, `pay_ens_privately`, `send_usdc` and `leave_agent_review`, configured by `MIST_AGENT_API_URL` and `MIST_AGENT_API_KEY`.

## Decisions

- **Dev chain.** One anvil (31337) hosts MIST core (deployed by the workbench's `core-deploy/scripts/deploy.sh`), a 6-decimal `TestUSDC` and `AgentResolver`. It stands in for both Hedera and Sepolia. `scripts/dev.sh` writes `web/.env.local`.
- **USDC with 6 decimals.** MIST note amounts are `uint64`, so an 18-decimal token caps a note at about 18 tokens. Six decimals lift that cap well past any agent budget.
- **Relayed spends.** Spends and joins carry their own authorization, so the relayer submits them. This keeps the treasury owner's address out of the funding transaction, which is the point of the product.
- **Private pay-to-.eth.** `mist.receive` holds a MIST note owner and an X-Wing inbox key. The payer creates a note for that owner and seals its opening to the inbox. Agents have MIST identities derived from their keys, and the console can sweep their inbox. Treasuries can claim a receive name with no address record.
- **Console auth.** The browser derives a console key from the MIST secret, and the server stores its hash. Agents are tied to an identity, not to a wallet address.
- **x402 settlement.** The agent settles with a USDC transfer, and `X-PAYMENT` names the transaction. The demo API checks it on chain and accepts each payment once.
- **Dev wallet.** wagmi's mock connector on anvil account #2. Anvil signs for its unlocked accounts deterministically, so the MIST identity is stable across sessions.

## Verification

- `web/scripts/e2e.ts`: join, deposit, relayed withdraw (the relayer is the sender), private pay to another MIST owner, and the recipient's withdrawal, all on anvil.
- API smoke test with curl: agent creation and ENS records, per-tx and daily caps, transfers, the x402 challenge, pay-ens into a second agent's shielded inbox, a server-side sweep proof, and reviews.
- MCP over stdio with an MCP client: all five tools listed, wallet read, a paid x402 fetch, and a cap refusal.
- Browser (Playwright, headless Chrome): dev wallet, unlock, faucet, shield, spawn with an in-browser WebGPU proof, receive-name claim, private pay and inbox check, pay an agent plus review, and the agent card's shielded inbox. No console errors.
- Unit tests: `PolicyService` (web) and the x402 handler (mcp).

## Commits

- `f45314d` feat(dev): local anvil chain with MIST core, test USDC and agent resolver
- `90f22a1` chore(web): scaffold Next.js app on the local MIST SDK
- `05008fb` feat(web): server foundation for agents, keys and MIST identities
- `5daa290` feat(web): agent, ENS, policy and payment services
- `8059fef` feat(web): API routes for agents, ENS, MCP, relay and x402 demo
- `3605da0` chore(web): turn off Next's generated agent upgrade notes
- `1b81d28` feat(mcp): MCP server with wallet, x402, private .eth pay, send and review tools
- `55deb1f` feat(web): design system: Midnight, Azure and Coral on 1px gridlines
- `f894d44` feat(web): landing page with hero, feature cards, architecture flow and quick start
- `15def99` feat(web): browser MIST client: wallet identity, worker prover and treasury service
- `c39550f` feat(web): console with treasury, agent fleet and private .eth payments
- docs: README, env example and this plan
