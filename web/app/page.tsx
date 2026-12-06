import Link from 'next/link';
import { Brand } from '@/components/Brand';
import { CodeBlock } from '@/components/CodeBlock';
import { Architecture } from '@/components/landing/Architecture';

const SNIPPET = `{
  "mcpServers": {
    "mist-agent": {
      "command": "node",
      "args": ["./funded-agents/mcp/dist/index.js"],
      "env": {
        "MIST_AGENT_API_URL": "http://localhost:3000",
        "MIST_AGENT_API_KEY": "mist_ak_…"
      }
    }
  }
}`;

const FEATURES = [
  {
    title: 'Private treasury → agent wallets',
    body: 'One ZK withdrawal funds a fresh agent wallet. A relayer submits it, so nothing on chain links the agent wallet to your treasury or your address.',
    tags: ['@mistcash/sdk', 'Groth16', 'WebGPU'],
  },
  {
    title: 'Pay any .eth privately',
    body: 'ENSv2 subnames publish a mist.receive record. Payments land as shielded notes that only the name’s holder can open and spend.',
    tags: ['ENSv2', 'mist.receive', 'X-Wing'],
  },
  {
    title: 'Plug-and-play MCP guardrails',
    body: 'Give Claude, OpenCode or any MCP agent one API key. It pays x402 APIs, and every payment is checked against hard per-transaction and daily caps.',
    tags: ['MCP', 'x402', 'Spend caps'],
  },
];

export default function Landing() {
  return (
    <>
      <header className="topbar">
        <div className="wrap">
          <Brand />
          <nav className="nav">
            <a href="#features">Features</a>
            <a href="#architecture">Architecture</a>
            <a href="#quick-start">Quick start</a>
            <Link href="/market">Market</Link>
            <Link href="/app" className="btn sm">
              Dashboard
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="wrap">
            <span className="eyebrow">MIST.cash × ENS × MCP</span>
            <h1>
              Anonymous treasuries for <em>autonomous agents</em>
            </h1>
            <p className="lede">
              Fund unlinkable agent wallets with <code>.eth</code> names from a MIST.cash treasury. Your AI agents spend from them over MCP under hard caps you set.
            </p>
            <div className="row wrap-row">
              <Link href="/app" className="btn">
                Launch the dashboard →
              </Link>
              <a href="#architecture" className="btn ghost">
                See how it works
              </a>
            </div>
            <div className="hero-meta">
              <div className="stat">
                <span className="stat-label">Proofs</span>
                <span>In your browser, off the main thread</span>
              </div>
              <div className="stat">
                <span className="stat-label">Settlement</span>
                <span>Hedera testnet · 296</span>
              </div>
              <div className="stat">
                <span className="stat-label">Identity</span>
                <span>ENSv2 subnames on Sepolia</span>
              </div>
              <div className="stat">
                <span className="stat-label">Agents</span>
                <span>Any MCP client</span>
              </div>
            </div>
          </div>
        </section>

        <section className="section" id="features">
          <div className="wrap">
            <span className="eyebrow">What you can do</span>
            <h2 style={{ fontSize: 40, maxWidth: 720 }}>Give AI agents money without giving away who you are.</h2>
            <div className="cards">
              {FEATURES.map((f, i) => (
                <article className="card" key={f.title}>
                  <span className="num">0{i + 1}</span>
                  <h3>{f.title}</h3>
                  <p>{f.body}</p>
                  <div className="foot">
                    {f.tags.map((t) => (
                      <span className="tag" key={t}>
                        {t}
                      </span>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="section" id="architecture">
          <div className="wrap">
            <span className="eyebrow">Architecture</span>
            <h2 style={{ fontSize: 40, maxWidth: 760 }}>Three hops. One proof. No link.</h2>
            <p className="lede" style={{ marginTop: 16 }}>
              Click a step to see what happens there and what the chain can see.
            </p>
            <Architecture />
          </div>
        </section>

        <section className="section" id="quick-start">
          <div className="wrap quick">
            <div>
              <span className="eyebrow">Quick start</span>
              <h2 style={{ fontSize: 40 }}>Connect an AI agent in one block.</h2>
              <ol>
                <li>
                  <strong>Add to treasury.</strong> Connect a wallet and shield test USDC into MIST.
                </li>
                <li>
                  <strong>Create an agent wallet.</strong> Pick a name, a budget and its caps. One proof funds it.
                </li>
                <li>
                  <strong>Paste the config.</strong> One key for all your agent wallets. Each device and folder runs as its own agent wallet.
                </li>
              </ol>
              <div style={{ marginTop: 28 }}>
                <Link href="/app" className="btn coral">
                  Create your first agent wallet
                </Link>
              </div>
            </div>
            <CodeBlock code={SNIPPET} label="claude_desktop_config.json" />
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="wrap row" style={{ justifyContent: 'space-between' }}>
          <span>MIST Agents · built on MIST.cash</span>
          <a className="link" href="https://docs.mist.cash" target="_blank" rel="noreferrer">
            MIST docs
          </a>
        </div>
      </footer>
    </>
  );
}
