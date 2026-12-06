# Uniswap developer feedback

MIST Agents uses Uniswap v4 on Hedera testnet. Every relayed private spend sells part of its TestUSDC for native HBAR in a v4 pool, which pays the relayer and buys gas for new agent wallets. The integration is `contracts/src/RelayRouter.sol` (a swap inside `unlock`), `web/lib/server/relay.ts` (quotes with `V4Quoter`) and `scripts/hedera.sh` (deploys v4, opens the pool and adds liquidity). The [README](README.md#uniswap-v4-integration) has line references.

## What worked well

- **v4 deploys cleanly on a non-Ethereum EVM.** `PoolManager`, `Permit2`, `PositionManager`, `V4Quoter` and `StateView` built and deployed from the `v4-periphery` sources with Foundry. Hedera's EVM supports transient storage, so flash accounting works unchanged.
- **Native currency pools.** `currency0 = address(0)` gives a pool against HBAR itself, with no wrapped token to deploy, approve or unwrap. The router takes HBAR out with `take` and forwards it.
- **A swap inside a middleware contract is short.** `unlock`, then `swap`, `sync`, transfer, `settle` and `take` in the callback: about 20 lines for an exact-input swap that pays out in native.
- **`quoteExactOutputSingle`.** It sizes the input for an exact native output, which is how a relay fee is priced before the user proves.
- **Testing against a real `PoolManager`.** Forge tests deploy the real contracts, so the swap's sign conventions were checked against v4 itself, not a mock.

## Friction

- **No Uniswap deployment on Hedera.** We deployed the whole v4 stack ourselves and seeded our own pool. An official testnet deployment, or a one-command script for deploying v4 to a new chain, would remove that step.
- **Hedera is not among the Uniswap API's chains.** Quotes come from `V4Quoter` over RPC, and routing is a single known pool.
- **Native decimals vary by chain.** Hedera's EVM counts HBAR in tinybars (8 decimals) while its JSON-RPC takes `msg.value` in 18-decimal weibars. `sqrtPriceX96`, quoter amounts and `msg.value` use different units for the same pool. Docs and examples assume 18-decimal native everywhere; a note on chains where that does not hold would help.
- **Liquidity from amounts.** Adding full-range liquidity from a token amount needs the liquidity math done off chain (we use Python's `decimal`). A CLI or SDK helper that takes amounts and a range and returns `MINT_POSITION` parameters would remove that step.
- **`modifyLiquidities` encoding by hand.** Action bytes (`MINT_POSITION`, `SETTLE_PAIR`, `SWEEP`) and their ABI-encoded parameters are hard to build from a shell script. A documented `cast` recipe for the common actions would help.
- **Delta signs.** In `swap`, a negative `amountSpecified` means exact input, and the returned `BalanceDelta` is positive for what the pool owes the caller. Both are documented, but a worked native-currency example with `sync`, `settle` and `take` in one place would make them easier to get right first time.
- **Thin pools move fast.** Each relay buys HBAR from a small testnet pool and raises its price. A guide to keeping a test pool usable (how much depth per expected swap size) would help teams demoing on testnets.
