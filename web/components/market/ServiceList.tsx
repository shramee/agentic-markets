'use client';
import Link from 'next/link';
import { hirePath, providerPath, servicePath } from '@/lib/client/market';
import type { ServiceView } from '@/lib/shared/market';
import type { ReputationView } from '@/lib/shared/market-jobs';
import { useMarketConfig } from './MarketConfig';
import { ReputationLine } from './Reputation';

/** Services as rows: terms, the Provider's Reputation, and the way into the hire flow. */
export function ServiceList({
  services,
  reputations,
  showProvider = true,
}: {
  services: ServiceView[];
  /** By Provider name; null while the index catches up; omitted to leave Reputation out. */
  reputations?: Record<string, ReputationView> | null;
  showProvider?: boolean;
}) {
  const { price, market } = useMarketConfig();
  return (
    <ul className="listing">
      {services.map((s) => (
        <li key={s.id} className="listing-row">
          <div className="listing-main">
            <h3>
              <Link href={servicePath(s.id)}>{s.title}</Link>
            </h3>
            <p className="listing-desc">{s.description}</p>
            <div className="row wrap-row" style={{ gap: 8 }}>
              {showProvider && (
                <Link className="link" href={providerPath(s.provider)}>
                  {s.provider}
                </Link>
              )}
              {reputations !== undefined && <ReputationLine reputation={reputations ? reputations[s.provider] : null} />}
            </div>
            {s.tags.length > 0 && (
              <div className="row wrap-row" style={{ gap: 6 }}>
                {s.tags.map((t) => (
                  <span className="tag" key={t}>
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="listing-side">
            <strong className="listing-price">{price(s.price)}</strong>
            <span className="faint">{s.deliveryHours}h delivery</span>
            {market && (
              <Link className="btn sm coral" href={hirePath(s.id)}>
                Hire
              </Link>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
