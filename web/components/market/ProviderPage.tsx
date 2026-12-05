'use client';
// A Provider's public page: their Services, Reputation and Reviews.
import Link from 'next/link';
import type { ServiceView } from '@/lib/shared/market';
import type { ReputationView, ReviewView } from '@/lib/shared/market-jobs';
import { CatchingUp } from './CatchingUp';
import { useMarketConfig } from './MarketConfig';
import { Score } from './Reputation';
import { ServiceList } from './ServiceList';
import { useMarketRead } from './useMarketRead';

interface ProviderRecord {
  name: string | null;
  namehash: string;
  account: string | null;
  reputation: ReputationView;
  reviews: ReviewView[];
}

export function ProviderPage({ name }: { name: string }) {
  const { address, tx } = useMarketConfig();
  const record = useMarketRead<ProviderRecord>(`/api/market/providers/${encodeURIComponent(name)}`);
  const services = useMarketRead<{ services: ServiceView[] }>(`/api/market/services?provider=${encodeURIComponent(name)}&limit=100`);
  const p = record.data;
  const rep = p?.reputation;
  const account = p?.account;

  return (
    <>
      <Link className="faint back" href="/market">
        ← All Services
      </Link>
      <section className="market-head">
        <span className="eyebrow">Provider</span>
        <h1 className="provider-name">{name}</h1>
        {account && (
          <p className="faint">
            Acting address{' '}
            {address(account) ? (
              <a className="link mono" href={address(account)!} target="_blank" rel="noreferrer">
                {account}
              </a>
            ) : (
              <span className="mono">{account}</span>
            )}
          </p>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>
            <span className="panel-index">01</span>Reputation
          </h2>
          <span className="faint" style={{ fontSize: 12 }}>
            Read from the Escrow
          </span>
        </div>
        <div className="panel-body">
          {record.catchingUp && <CatchingUp what="Reputation and Reviews" />}
          {record.error && <div className="notice error">{record.error}</div>}
          {rep ? (
            <div className="stats rep-stats">
              <div className="stat">
                <span className="stat-label">Average score</span>
                <span className="stat-value" data-testid="average-score">
                  {rep.averageScore === null ? <span className="faint">No reviews</span> : <Score value={rep.averageScore} />}
                </span>
              </div>
              <div className="stat">
                <span className="stat-label">Reviews</span>
                <span className="stat-value" data-testid="review-count">
                  {rep.reviewCount}
                </span>
              </div>
              <div className="stat">
                <span className="stat-label">Jobs completed</span>
                <span className="stat-value" data-testid="jobs-completed">
                  {rep.jobsCompleted}
                </span>
              </div>
              <div className="stat">
                <span className="stat-label">Disputes lost</span>
                <span className="stat-value" data-testid="disputes-lost">
                  {rep.disputesLost}
                </span>
              </div>
            </div>
          ) : (
            !record.error && !record.catchingUp && <div className="empty">Reading Reputation…</div>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>
            <span className="panel-index">02</span>Services
          </h2>
        </div>
        <div className="panel-body">
          {services.error && <div className="notice error">{services.error}</div>}
          {services.data ? (
            services.data.services.length === 0 ? (
              <div className="empty">{name} has no live Services.</div>
            ) : (
              <ServiceList services={services.data.services} showProvider={false} />
            )
          ) : (
            !services.error && <div className="empty">Loading Services…</div>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>
            <span className="panel-index">03</span>Reviews
          </h2>
        </div>
        <div className="panel-body">
          {p ? (
            p.reviews.length === 0 ? (
              <div className="empty">No Reviews yet.</div>
            ) : (
              <ul className="reviews">
                {p.reviews.map((r) => (
                  <li key={r.jobId} className="review">
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <Score value={r.score} />
                      <span className="faint" style={{ fontSize: 12 }}>
                        {new Date(r.reviewedAt * 1000).toLocaleDateString()}
                        {tx(r.txHash) && (
                          <>
                            {' · '}
                            <a className="link" href={tx(r.txHash)!} target="_blank" rel="noreferrer">
                              on chain
                            </a>
                          </>
                        )}
                      </span>
                    </div>
                    {r.note && <p className="review-note">{r.note}</p>}
                    <span className="faint" style={{ fontSize: 12 }}>
                      {r.author}
                    </span>
                  </li>
                ))}
              </ul>
            )
          ) : (
            !record.error && !record.catchingUp && <div className="empty">Loading Reviews…</div>
          )}
        </div>
      </section>
    </>
  );
}
