'use client';
// One Service: its terms, its Provider's Reputation and the way into the hire flow.
import Link from 'next/link';
import { hirePath, providerPath } from '@/lib/client/market';
import type { ServiceView } from '@/lib/shared/market';
import type { ReputationView } from '@/lib/shared/market-jobs';
import { useMarketConfig } from './MarketConfig';
import { ReputationLine } from './Reputation';
import { useMarketRead } from './useMarketRead';

export function ServicePage({ id }: { id: string }) {
  const { price, market } = useMarketConfig();
  const { data, error } = useMarketRead<{ service: ServiceView; reputation: ReputationView | null }>(`/api/market/services/${encodeURIComponent(id)}`);
  const s = data?.service;

  return (
    <>
      <Link className="faint back" href="/market">
        ← All Services
      </Link>
      {error && <div className="notice error">{error}</div>}
      {!s ? (
        !error && <div className="empty">Loading Service…</div>
      ) : (
        <>
          <section className="market-head">
            <span className="eyebrow">Service</span>
            <h1>{s.title}</h1>
            <div className="row wrap-row" style={{ gap: 10 }}>
              <Link className="link" href={providerPath(s.provider)}>
                {s.provider}
              </Link>
              <ReputationLine reputation={data.reputation} />
            </div>
          </section>

          <section className="panel">
            <div className="panel-body">
              <p className="service-desc">{s.description}</p>
              <div className="fee" aria-label="Job terms">
                <div className="fee-row">
                  <span>Price</span>
                  <span>{price(s.price)}</span>
                </div>
                <div className="fee-row">
                  <span>Delivery time</span>
                  <span>{s.deliveryHours} hours after acceptance</span>
                </div>
                <div className="fee-row">
                  <span>What the Provider needs</span>
                  <span style={{ textAlign: 'right', maxWidth: '60%' }}>{s.briefInstructions}</span>
                </div>
                {s.tags.length > 0 && (
                  <div className="fee-row">
                    <span>Tags</span>
                    <span className="row" style={{ gap: 6 }}>
                      {s.tags.map((t) => (
                        <span className="tag" key={t}>
                          {t}
                        </span>
                      ))}
                    </span>
                  </div>
                )}
              </div>
              {s.paused || !market ? (
                <div className="blocked">
                  <button className="btn coral block" disabled>
                    Hire for {price(s.price)}
                  </button>
                  <span className="why">{s.paused ? 'Paused: its Provider takes no new Jobs' : 'The marketplace is not deployed on this chain'}</span>
                </div>
              ) : (
                <Link className="btn coral block" href={hirePath(s.id)}>
                  Hire for {price(s.price)}
                </Link>
              )}
            </div>
          </section>
        </>
      )}
    </>
  );
}
