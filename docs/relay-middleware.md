# Relay middleware

A relayer submits MIST spends so the sender's address never signs them. The relay middleware (`contracts/src/RelayRouter.sol`) pays the relayer out of the withdrawal it relays, in the chain's native gas token, through a Uniswap v4 swap.

## The design

MIST does a regular withdrawal to the middleware contract. The sender encodes the relay terms into the proof itself through the `txPayload` public input:

```
txPayload = keccak256(abi.encode(swapToFeeAmount, relayerFee, finalRecipient)) >> 8
```

- `swapToFeeAmount`: how much of the withdrawn token to swap to the fee token.
- `relayerFee`: how much of the fee token the relayer gets.
- `finalRecipient`: who gets the rest.

The shift keeps the hash below the BN254 field modulus, so it is a valid public input. The proof binds `txPayload`, so no one can change the terms after proving. The contract checks them cheaply: it gets the terms as call arguments and hashes them.

The middleware wraps the whole MIST transaction. Its calldata holds the MIST proof, whose withdrawal names the middleware as the recipient. The middleware:

1. Checks `txPayload` against the terms, and that the spend withdraws the router's token to the router.
2. Calls the Chamber's `handleZkp` and receives the withdrawn tokens.
3. Swaps `swapToFeeAmount` of the received token for the fee token (native HBAR on Hedera) on Uniswap v4.
4. Sends `relayerFee` to the relayer: whoever submitted the transaction (`msg.sender`), so any relayer can carry a proof.
5. Sends the remainder to `finalRecipient`: the fee token the relayer's fee did not take, and the token that was not swapped.

If the swap returns less than `relayerFee`, the whole transaction reverts, so the relayer is never underpaid.

## Scope

The middleware is for withdrawals and public fee payments. Every relayed withdrawal goes through it: treasury withdrawals, funding an agent wallet, and an agent wallet sweeping its inbox. A private send (a MIST note to another owner) does not withdraw, so it pays its relay with a separate fee withdrawal through the middleware first, whose `finalRecipient` is the relayer.

## Fees in this app

The relayer quotes terms before the sender proves (`POST /api/relay/quote`):

- `relayerFee` = `RELAY_GAS_LIMIT` × gas price, plus `RELAYER_CUT_BPS` (10%), in native units. A fee withdrawal for a private send covers both transactions.
- `swapToFeeAmount` = what the Uniswap quoter asks for `relayerFee` plus any gas bought for the recipient, plus `SWAP_SLIPPAGE_BPS`.

The relayer submits only spends whose payload matches terms it quoted.
