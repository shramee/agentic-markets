// The path of a private spend, as plain CSS: the five hops, and the one link the chain never shows.
const STEPS = [
  { title: 'Your wallet', note: 'Public. It signs once to open your Treasury.' },
  { title: 'Private Treasury', note: 'MIST. Shielded notes that only your browser opens.', private: true },
  { title: 'Relayed withdrawal', note: 'One proof from your browser. A relayer submits it.', private: true },
  { title: 'Fresh agent wallet or one-time Customer key', note: 'A new address: an agent wallet, or one Customer key per Job.' },
  { title: 'Escrow or payee', note: 'The Escrow for a hire, or whoever the agent wallet pays.' },
];

export function PrivacyDiagram() {
  return (
    <figure className="flow" aria-label="Your wallet to a private Treasury, a relayed withdrawal, a fresh agent wallet or one-time Customer key, then the Escrow or a payee. The chain never shows the link from your wallet to the agent wallet or Customer key.">
      <div className="flow-gap">
        <span>The chain never shows this link</span>
      </div>
      {STEPS.map((s, i) => (
        <div key={s.title} className={`flow-step${s.private ? ' private' : ''}`}>
          <span className="flow-num">0{i + 1}</span>
          <strong>{s.title}</strong>
          <span>{s.note}</span>
        </div>
      ))}
    </figure>
  );
}
