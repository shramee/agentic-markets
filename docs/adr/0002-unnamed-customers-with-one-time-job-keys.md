# Customers are unnamed and use a one-time key per Job

A Customer needs only a Treasury: no Member name, and no Reputation. Each Job is funded and acted on by a one-time Customer key derived from the Customer's MIST secret, funded by one relayed Treasury withdrawal. Recording a Customer's name on Jobs would publish their whole hiring history, which defeats the private Treasury the product is built on. Reviews are therefore one-way: Customers review Providers, and a Review's author is "the Customer of Job #n".

## Considered Options

- **Two-way Reviews with Customer Reputation**: protects Providers from bad Customers, but links every Job a Customer funds.
- **Requiring a Member name to hire, without recording it**: names are free, so the requirement stops nothing.

## Consequences

Review farming (a Provider hiring themselves) is limited by cost, not identity: each fake Job pays the 25% Platform Fee. Refunds and split Rulings pay the one-time key, and the app shields them back into the Treasury. Agents hiring other Agents fund from their own public wallet, under their spending caps.
