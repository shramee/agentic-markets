'use client';
// Hire a Service from the Treasury. The dashboard shows the Job's terms, the
// one-time Customer key that will fund it and the relay fee before proving.
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { AddressLink, TxLink } from '@/components/console/Links';
import { RelayFee, useRelayQuote } from '@/components/console/RelayFee';
import { useToken } from '@/components/console/format';
import { sectionHref } from '@/components/console/sections';
import { JOIN, SPEND, useMist } from '@/lib/client/MistProvider';
import { HIRE_STAGES, hire, nextCustomerKey, providerParty, type CustomerKey, type Hired, type ProviderParty } from '@/lib/client/hire';
import { fundingNeeded } from '@/lib/shared/customer-key';
import type { ServiceView } from '@/lib/shared/market';
import type { MistReceive } from '@/lib/shared/receive';

export function HireService() {
  const t = useToken();
  const { api, task } = useMist();
  const [q, setQ] = useState('');
  const [services, setServices] = useState<ServiceView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hiring, setHiring] = useState<ServiceView | null>(null);

  const load = useCallback(
    async (query: string) => {
      try {
        const { services } = await api<{ services: ServiceView[] }>(`/api/market/services?sort=newest&q=${encodeURIComponent(query)}`);
        setServices(services);
        setLoadError(null);
      } catch (e) {
        setLoadError((e as Error).message);
      }
    },
    [api],
  );

  // The marketplace pages link here with `?hire=<Service id>` to open that Service's hire flow.
  const wanted = useSearchParams().get('hire');
  useEffect(() => {
    if (!wanted) return;
    api<{ service: ServiceView }>(`/api/market/services/${encodeURIComponent(wanted)}`)
      .then(({ service }) => (service.paused ? setLoadError(`${service.title} is paused.`) : setHiring(service)))
      .catch((e: Error) => setLoadError(e.message));
  }, [wanted, api]);
  const close = () => {
    setHiring(null);
    if (wanted) window.history.replaceState(window.history.state, '', '/app?section=hire');
  };

  useEffect(() => {
    const timer = setTimeout(() => void load(q), 250);
    return () => clearTimeout(timer);
  }, [q, load]);

  return (
    <section className="panel hire">
      <div className="panel-head">
        <h2>Hire a Service</h2>
        <input className="input" style={{ maxWidth: 260 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Services" aria-label="Search Services" />
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {services === null ? (
          <div className="empty">Loading Services…</div>
        ) : services.length === 0 ? (
          <div className="empty">
            No Services match.
            {q && (
              <button className="btn coral" onClick={() => setQ('')}>
                Clear search
              </button>
            )}
          </div>
        ) : (
          <table className="log">
            <tbody>
              {services.map((s) => (
                <tr key={s.id}>
                  <td>
                    <strong>{s.title}</strong>
                    <div className="faint" style={{ fontSize: 12 }}>
                      {s.provider}
                      {s.tags.length > 0 && ` · ${s.tags.join(', ')}`}
                    </div>
                  </td>
                  <td>
                    {t.format(s.price)} {t.symbol}
                  </td>
                  <td className="faint">{s.deliveryHours}h delivery</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="btn sm coral" disabled={!!task} onClick={() => setHiring(s)}>
                      Hire
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {hiring && <HireModal service={hiring} onClose={close} />}
    </section>
  );
}

function HireModal({ service, onClose }: { service: ServiceView; onClose: () => void }) {
  const t = useToken();
  const { config, publicClient, treasury, shielded, customerKey, keyStore, api, runTask, task, error } = useMist();
  const [brief, setBrief] = useState('');
  const [key, setKey] = useState<CustomerKey | null>(null);
  const [provider, setProvider] = useState<ProviderParty | null>(null);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [hired, setHired] = useState<Hired | null>(null);

  // The next one-time Customer key, and the Provider's bound address and inbox.
  useEffect(() => {
    if (!config.market) return setPrepError('The marketplace is not deployed on this chain.');
    let live = true;
    const resolve = (name: string) => api<{ mistReceive: MistReceive | null }>(`/api/ens/resolve/${encodeURIComponent(name)}`);
    Promise.all([nextCustomerKey(customerKey, publicClient, config.book.token, keyStore), providerParty(config.market, publicClient, service.provider, resolve)])
      .then(([k, p]) => live && (setKey(k), setProvider(p)))
      .catch((e: Error) => live && setPrepError(e.message));
    return () => {
      live = false;
    };
  }, [config, publicClient, customerKey, keyStore, api, service.provider]);

  const need = key ? fundingNeeded(service.price, key, config.customerGas) : null;
  const fee = useRelayQuote(key && need?.withdraw && !hired ? { recipient: key.account.address, gas: need.gas } : null);
  const fromTreasury = need ? need.amount + (need.withdraw && fee.quote ? BigInt(fee.quote.terms.swapToFeeAmount) : 0n) : 0n;
  const short = need?.withdraw && fromTreasury > shielded;
  const ready = !!key && !!provider && !!brief.trim() && !!need && (!need.withdraw || !!fee.quote) && !short;

  const go = async () => {
    if (!key || !provider || !treasury || !need) return;
    const stages = [HIRE_STAGES.seal, ...(need.withdraw ? [...JOIN, ...SPEND] : []), HIRE_STAGES.approve, HIRE_STAGES.fund];
    const done = await runTask(`Hiring ${service.provider}`, stages, (step) =>
      hire({
        config,
        pub: publicClient,
        treasury,
        service,
        brief,
        key,
        provider,
        quote: need.withdraw ? fee.quote : null,
        store: (request) => api('/api/market/documents', { method: 'POST', body: JSON.stringify(request) }),
        step,
      }),
    );
    if (done) setHired(done);
    else if (key) setKey(await nextCustomerKey(customerKey, publicClient, config.book.token, keyStore).catch(() => key));
  };

  const hours = service.deliveryHours;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={`Hire ${service.title}`}>
      <div className="modal">
        <div className="panel-head">
          <h2>{hired ? `Job #${hired.job.jobId} funded` : `Hire: ${service.title}`}</h2>
          {!task && (
            <button className="iconbtn" onClick={onClose}>
              close
            </button>
          )}
        </div>
        <div className="panel-body">
          {hired ? (
            <>
              <div className="notice ok">
                Job #{hired.job.jobId.toString()} is funded in the Escrow. {service.provider} has 24 hours to accept it.
              </div>
              <div className="fee">
                <Row label="Withdrawal to the Customer key">{hired.withdrawTx ? <TxLink hash={hired.withdrawTx} /> : <span className="faint">already funded</span>}</Row>
                <Row label="Approve">{hired.approveTx ? <TxLink hash={hired.approveTx} /> : <span className="faint">already approved</span>}</Row>
                <Row label="Fund">
                  <TxLink hash={hired.fundTx} />
                </Row>
                <Row label="Brief hash">
                  <span className="mono" title={hired.briefHash}>
                    {hired.briefHash.slice(0, 10)}…{hired.briefHash.slice(-6)}
                  </span>
                </Row>
              </div>
              <button className="btn block" onClick={onClose}>
                Done
              </button>
            </>
          ) : (
            <>
              <p className="muted" style={{ margin: 0 }}>
                {service.description}
              </p>
              <label className="field">
                Brief
                <textarea
                  className="input"
                  rows={5}
                  style={{ height: 'auto', resize: 'vertical' }}
                  value={brief}
                  onChange={(e) => setBrief(e.target.value)}
                  placeholder={service.briefInstructions}
                  aria-label="Brief"
                  autoFocus
                />
              </label>
              <span className="faint" style={{ fontSize: 13, marginTop: -8 }}>
                {service.briefInstructions}
              </span>

              <div className="fee" aria-label="Job terms">
                <Row label="Provider">{service.provider}</Row>
                <Row label="Provider address">{provider ? <AddressLink address={provider.address} /> : <span className="faint">reading MemberRegistry…</span>}</Row>
                <Row label="Price">
                  {t.format(service.price)} {t.symbol}
                </Row>
                <Row label="Delivery time">
                  {hours} hours ({hours * 3600} s) after acceptance
                </Row>
                <Row label="Customer key">
                  {key ? (
                    <span className="row" style={{ gap: 6 }}>
                      <span className="faint">#{key.index}</span> <AddressLink address={key.account.address} />
                    </span>
                  ) : (
                    <span className="faint">deriving…</span>
                  )}
                </Row>
                <div className="fee-note faint">
                  A one-time key derived from your MIST secret funds this Job, so it is not linked to your wallet, your Treasury or your
                  other Jobs. The brief is sealed to its inbox and the Provider&apos;s; only its hash goes on chain.
                </div>
              </div>

              {need?.withdraw && <RelayFee {...fee} recipientLabel="the Customer key" />}
              {need && (
                <div className="fee-row total">
                  <span>From your Treasury</span>
                  <span>
                    {need.withdraw ? (fee.quote ? `${t.format(fromTreasury, 4)} ${t.symbol}` : '…') : `nothing: the key already holds the price and gas`}
                  </span>
                </div>
              )}
              {prepError && <div className="notice error">{prepError}</div>}
              {error && !task && key && <div className="notice error">{error}</div>}
              <button className="btn coral block" disabled={!!task || !ready} onClick={go}>
                Prove and hire for {t.format(service.price)} {t.symbol}
              </button>
              {short && (
                <div className="notice">
                  Your Treasury holds {t.format(shielded)} {t.symbol}. <Link href={sectionHref('overview')}>Top it up on the Dashboard</Link> first.
                </div>
              )}
              {!task && !ready && !prepError && (
                <span className="why">
                  {!brief.trim() ? 'Needs a brief' : short ? `Needs ${t.format(fromTreasury)} ${t.symbol} shielded with the relay fee, holds ${t.format(shielded)}` : 'Reading the Customer key and Provider'}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="fee-row">
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}
