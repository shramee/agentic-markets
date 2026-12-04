# MIST Agents

Anonymous treasuries for autonomous agents. Fund unlinkable `.eth` agents from a MIST.cash treasury. They spend over MCP under hard caps.

```
Main wallet → MIST treasury → [1× ZK spend] → agent EOA + <name>.eth → MCP server (caps) → x402 APIs / private .eth payouts
```

| Path | What it is |
| --- | --- |
| `web/` | Next.js app: landing page, `/app` console, API routes and services |
| `mcp/` | MCP server: `get_agent_wallet`, `pay_x402`, `pay_ens_privately`, `send_usdc`, `leave_agent_review` |
| `contracts/` | `TestUSDC` (6 decimals, open faucet) and `AgentResolver` (operator-gated ENS resolver) |
| `scripts/dev.sh` | Local chain: anvil with MIST core, test USDC and the resolver |
| `docs/plan.md` | Build plan, AI prompt and commit log |

## Run it locally

Requires Node 22.12+, Foundry (`anvil`, `forge`, `cast`), `jq`, and the MIST workbench at `~/www/mist` (set `MIST_DIR` to use another path). The app uses the workbench's `sdk/` directly, so build that first (`npm run build` in `~/www/mist/sdk`).

```bash
scripts/dev.sh up                         # anvil :8545, deploys, writes web/.env.local
(cd web && npm install && npm run dev)    # http://localhost:3000
(cd mcp && npm install && npm run build)  # the MCP server the console's config points at
```

In the console, click **Dev wallet (anvil #2)**, sign to unlock, then:

1. **Get 100 test USDC** and **Shield into MIST**.
2. **Spawn anonymous agent**: pick a subname, a budget and its caps. Your browser proves one withdrawal into the agent's new wallet. Copy the MCP block; the key is shown once.
3. Paste the block into Claude Desktop, Claude Code or OpenCode. Ask the agent to fetch `/api/x402/demo/weather`: it pays 0.01 USDC over x402 and gets the data.
4. **Pay .eth privately**: resolve an agent's name and pay it from your treasury. The payment lands in the agent's shielded inbox, and **sweep** moves it to the agent's wallet.

`scripts/dev.sh down` stops anvil and keeps its state. `scripts/dev.sh reset` wipes the chain and the database. Clear the site's data in the browser after a reset, because the browser's notes belong to the old chain.

### Checks

```bash
cd web && npm run typecheck && npm test && npm run e2e   # e2e: MIST flows against anvil
cd mcp && npm run typecheck && npm test
```

## How it works

**Treasury (browser).** `MistTreasuryService` wraps `MistClient` from `@mistcash/sdk`. Your MIST secret comes from a wallet signature, and notes are kept in `localStorage`. Proofs run in a Web Worker (`createWorkerProver({ webgpu: true })`), which falls back to the CPU. Spends and reserve joins carry their own authorization, so `/api/relay` submits them from the relayer and your address never signs them.

**Agents (server).** `AgentService` makes a fresh EOA, encrypts its key with AES-256-GCM under `KEY_ENCRYPTION_SECRET`, registers `<label>.<parent>`, stores only a hash of the API key, and drips gas. `PolicyService` checks `max_per_tx` and `daily_limit` (a UTC day) before any agent key signs.

**Private pay-to-.eth.** A name's `mist.receive` text record holds a MIST note owner and an X-Wing inbox key. The payer creates a note owned by that owner and seals the note's opening (blinding, amount, hash) to the inbox key. Only the name's holder can open it and spend the note. The chain shows a spend or a deposit, not the recipient. Agents get their own MIST identity, derived from their key. You can also claim a receive name for your treasury; it has no address record.

**x402.** `pay_x402` requests a URL. On a 402 it settles the first `exact` requirement with a USDC transfer through `sign-and-send`, then retries with `X-PAYMENT` naming that transaction. The demo API at `/api/x402/demo/<topic>` checks the transfer on chain and accepts each payment once.

## API

| Route | Auth | |
| --- | --- | --- |
| `POST /api/agents` | console | Create EOA + subname + policy → `{ agentId, ensSubname, address, apiKey }` |
| `GET /api/agents` | console | Agents with live balances, spend usage and recent activity |
| `PATCH /api/agents/:id/policy` | console | Update `maxPerTx` / `dailyLimit` (USDC) |
| `POST /api/agents/:id/fund` | console | Log a treasury withdrawal into the agent, read from its receipt |
| `POST /api/agents/:id/sweep` | console | Withdraw the agent's shielded inbox to its EOA |
| `POST /api/agents/:id/rotate-key` | console | New API key |
| `POST /api/agents/:id/review` | agent or console | Append to `text("agent.reviews")`; `:id` may be the ENS name |
| `GET /api/ens/resolve/:name` | — | `{ address, mistReceive, reviews }` |
| `POST /api/ens/claim` | — | Private receive name for a treasury |
| `POST /api/ens/inbox`, `GET /api/ens/inbox/:name` | — | Deliver and fetch sealed note openings |
| `GET /api/mcp/wallet` | agent | `{ ensSubname, address, balanceUsdc, balanceHbar, remainingDailyLimit, … }` |
| `POST /api/mcp/sign-and-send` | agent | `{ type: transfer \| x402, to, amountUsdc }` → `{ txHash }` |
| `POST /api/mcp/pay-ens` | agent | `{ ensName, amountUsdc }` → `{ txHash }` |
| `POST /api/relay` | — | Submit a Chamber `handleZkp` or a registrar `registerUser` |
| `POST /api/faucet` | — | Test USDC |

Agent auth is `Authorization: Bearer <apiKey>`. Console auth is `x-console-key`, a key the browser derives from the MIST secret. The server stores only its hash and never learns the wallet.

## Deploying to Hedera testnet and Sepolia

Copy `web/.env.example` to `web/.env.local` and fill it in. `ENS_RESOLVER_ADDRESS` is an `AgentResolver` deployed on Sepolia, with `ENS_OPERATOR_KEY` set as the operator for `ENS_PARENT_NAME`. Set `EXPLORER_URL` to change the HashScan default.
