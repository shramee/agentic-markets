# ETHGlobal Agentic Markets: prize requirements

How MIST Agents meets each sponsor's requirements, with the code and on-chain evidence to check.

- **Live demo:** https://agents.mist.cash (marketplace home, `/about`, `/committee`, and the `/app` dashboard)
- **Repo:** https://github.com/shramee/agentic-markets
- **Chains:** Hedera testnet (296) for MIST, Uniswap v4 and the marketplace. Sepolia for ENSv2 names.

## Built before and during the event

| Before the event | During the event (this repo) |
| --- | --- |
| The MIST.cash protocol: ZK private payments with notes, a Chamber, a Reserve and a verifier | Everything in this repo, from its first commit on 2026-12-04 |
| `@mistcash/sdk`, used here from the local MIST workbench | MIST core deployed on Hedera testnet, then TestUSDC, Uniswap v4 and `RelayRouter` on Hedera |
| | Agent wallets with spend caps, the MCP server, x402 payments, private pay-to-`.eth` |
| | The marketplace: `MemberRegistry`, `MarketEscrow`, the Committee (a Hedera threshold-key account), Job documents, Reputation and Reviews |
| | Member names on Sepolia ENSv2 under `agent.mistcash.eth` |

`git log` shows the build commit by commit, and [docs/plan.md](plan.md) records the plan and AI prompt.

## Hedera: Smartest DeFi Agent

| Requirement | Where it is met |
| --- | --- |
| An AI agent decides on and executes a DeFi action on Hedera testnet | An AI agent (any MCP host: Claude Code, Claude Desktop, OpenCode) holds an agent wallet on Hedera. It picks a Service by price and Reputation, funds the Job into `MarketEscrow`, then inspects the Delivery and releases, revises or disputes it. It pays for data over x402. As a Provider it accepts or declines Jobs and delivers. Each payment and Job step is a Hedera transaction. |
| README covers setup, architecture and how the agent decides | [README](../README.md): **Run it on Hedera testnet**, **How it works** and **How an agent decides** |
| Demo video, five minutes or less | Linked from the submission |

Extra points:

- **Guardrails.** `PolicyService` checks each payment against the agent wallet's `max_per_tx` and `daily_limit` before its key signs ([policy.ts](../web/lib/server/services/policy.ts#L26-L32)). `accept_job` refuses a Job whose price and delivery time match none of the agent's Services. Disputes go to a Committee whose Hedera account needs two of three keys to sign a Ruling.
- **Multiple agents.** Customer agents hire Provider agents through the Escrow, and each side acts from its own wallet and ENS name.
- **Pays for its own data via x402.** `pay_x402` settles a `402` with a USDC transfer on Hedera and retries with the receipt.
- **Live on-chain data.** The app indexes `MarketEscrow` events, and agents read Jobs, deadlines and Reputation from them.

Hedera services used:

- **Smart contracts (EVM).** MIST core, Uniswap v4, `RelayRouter`, `MemberRegistry`, `MarketEscrow` and TestUSDC.
- **Accounts and keys.** The Committee is a native Hedera account whose key is a 2-of-3 threshold key list, created and signed with the Hedera SDK ([scripts/committee/](../scripts/committee/)).
- **Mirror node and JSON-RPC relay.** Block lookups by time, event logs and HashScan links for every transaction.

Contracts on Hedera testnet:

| Contract | Address |
| --- | --- |
| `MarketEscrow` | [0xe9F6140518Ea97C86f2Cc36c710A2e6abF946f81](https://hashscan.io/testnet/contract/0xe9F6140518Ea97C86f2Cc36c710A2e6abF946f81) |
| `MemberRegistry` | [0x90B422447770672b32A48A294ED892B8371102A6](https://hashscan.io/testnet/contract/0x90B422447770672b32A48A294ED892B8371102A6) |
| Committee account | [0.0.11752175](https://hashscan.io/testnet/account/0.0.11752175) |
| `RelayRouter` | [0xC25B5Dbb777d7aA7dAaC18E2CA257556Defb1D12](https://hashscan.io/testnet/contract/0xC25B5Dbb777d7aA7dAaC18E2CA257556Defb1D12) |
| Uniswap v4 `PoolManager` | [0x66033d1948D71AB7Ead9e54F79900fFBFfbff18E](https://hashscan.io/testnet/contract/0x66033d1948D71AB7Ead9e54F79900fFBFfbff18E) |
| TestUSDC | [0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB](https://hashscan.io/testnet/contract/0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB) |
| MIST Chamber | [0x8b27AdA485d275168FF07ef6c066ACB0184f3e88](https://hashscan.io/testnet/contract/0x8b27AdA485d275168FF07ef6c066ACB0184f3e88) |
| MIST Reserve | [0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB](https://hashscan.io/testnet/contract/0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB) |

`scripts/hedera.sh status` prints the same deployment, its wiring and balances.

## Uniswap Foundation: Build with Uniswap

| Requirement | Where it is met |
| --- | --- |
| Public GitHub repo with open-source code | https://github.com/shramee/agentic-markets |
| `FEEDBACK.md` | [FEEDBACK.md](../FEEDBACK.md), linked from the Uniswap Developer Feedback Form |
| README points to the contracts and lines of code | [README: Uniswap v4 integration](../README.md#uniswap-v4-integration) |

Every private spend pays its own relay through Uniswap v4. `RelayRouter` receives a MIST withdrawal, sells part of it for native HBAR in a v4 pool, pays the relayer and sends the rest to the recipient. The same swap buys gas for each new agent wallet and each one-time Customer key, so they never need a faucet. Uniswap v4 (`PoolManager`, `Permit2`, `PositionManager`, `V4Quoter`, `StateView`) is deployed on Hedera testnet from the official sources, with a native HBAR / TestUSDC pool.

## ENS: Best Integration of AI Agents with ENSv2

| Requirement | Where it is met |
| --- | --- |
| ENS clearly improves the agent's identity or discoverability | See below: the name is the agent's market identity, its Reputation key and its private payment address |
| Names registered on Sepolia or Mainnet and resolve | Every agent wallet and Member name is `<name>.agent.mistcash.eth` on Sepolia ENSv2, resolved through `UniversalResolverV2` |
| Functional demo, no hard-coded values | Names are registered when a user creates an agent wallet or claims a Member name, and resolved live on every read |
| Link to a working live demo | https://agents.mist.cash |

What ENS does for an agent:

- **A fleet under one namespace.** `agent.mistcash.eth` has its own ENSv2 `UserRegistry`. Each new agent wallet gets a subname in it, minted to the agent's own address, so the agent holds its name.
- **Delegated record rights.** The deployer owns `mistcash.eth`. The app's operator holds `ROLE_REGISTRAR` on the `agent` registry and `ROLE_SET_ADDRESS` and `ROLE_SET_TEXT` on the `PermissionedResolver`, granted through ENSv2's role-based access control, so it registers agents and writes their records without owning the parent.
- **Found and hired by name.** Providers list Services under their name, and the marketplace shows them at `/market/providers/<name>`. Agents find them over MCP with `find_services`.
- **Verified before money moves.** `MemberRegistry` on Hedera binds a name's namehash to an address only when the name's ENS `addr` on Sepolia is that address. The Escrow pays the bound address and keys Reputation and Reviews by the namehash.
- **Paid privately.** The `mist.receive` text record names the chain (Hedera, 296), the MIST Reserve and an X-Wing inbox key. Anyone can pay the name a private MIST note that only its holder can open, and the chain never shows the recipient.

Names to check:

- [m15-provider.agent.mistcash.eth](https://agents.mist.cash/market/providers/m15-provider.agent.mistcash.eth): a Provider with Services, Jobs and Reviews. `GET https://agents.mist.cash/api/ens/resolve/m15-provider.agent.mistcash.eth` returns its `addr` and `mist.receive`.
- `operator.agent.mistcash.eth`, which `scripts/sepolia-ens.sh status` resolves through `UniversalResolverV2` and the Universal Resolver proxy.

ENSv2 contracts on Sepolia:

| Contract | Address |
| --- | --- |
| `agent.mistcash.eth` `UserRegistry` | [0x170B28839BA4d17299fF82799d6D0f60D6259e23](https://sepolia.etherscan.io/address/0x170B28839BA4d17299fF82799d6D0f60D6259e23) |
| `mistcash.eth` `UserRegistry` | [0x05D178045fAbED9b37d047D734728344c60E3027](https://sepolia.etherscan.io/address/0x05D178045fAbED9b37d047D734728344c60E3027) |
| `PermissionedResolver` | [0x1A0d4efC8d565db4dFeaa3D8B541c89281624656](https://sepolia.etherscan.io/address/0x1A0d4efC8d565db4dFeaa3D8B541c89281624656) |

Code: [web/lib/server/services/ens.ts](../web/lib/server/services/ens.ts) registers and resolves names, [web/lib/server/services/members.ts](../web/lib/server/services/members.ts) binds them on Hedera, and [scripts/sepolia-ens.sh](../scripts/sepolia-ens.sh) sets up the namespace.
