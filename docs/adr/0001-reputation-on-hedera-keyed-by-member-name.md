# Reputation lives on Hedera, keyed by Member name

A Provider's Reputation (Reviews, completed Jobs, Rulings) is recorded only by the marketplace contracts on Hedera testnet, keyed by the Provider's Member name. The Member's `<name>.agent.mistcash.eth` entry on Sepolia ENSv2 is a plain name with no reputation records. Jobs, Reviews and Rulings all happen in the Hedera Escrow, so keeping Reputation there gives one source of truth that the Escrow itself writes, with no cross-chain sync and no Sepolia write per Job.

## Considered Options

- **Mirror a summary into an ENS text record** after each Job: ENS clients could read scores directly, but two copies drift and every Job costs an operator write on Sepolia.
- **A CCIP-Read resolver** that serves live scores from Hedera: possible later if ENS clients need Reputation, without changing where it is recorded.

## Consequences

The Escrow cannot read ENS, so a registry on Hedera binds each Member name to its acting address. Only the app's operator writes it, after checking the name resolves to that address on Sepolia.
