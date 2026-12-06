'use client';
// A Provider's Services: list, create, edit and pause them, and see the
// Reputation each Member name has earned.
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useToken } from '@/components/console/format';
import { getJson } from '@/lib/client/market';
import { useMist } from '@/lib/client/MistProvider';
import { fromUnits } from '@/lib/shared/config';
import { LIMITS, MAX_DELIVERY_HOURS, MAX_TAGS, SERVICE_TAGS, type ServiceTag, type ServiceView } from '@/lib/shared/market';
import type { ReputationView } from '@/lib/shared/market-jobs';
import { ReputationLine } from './Reputation';

export interface MineResponse {
  members: string[];
  bound: Record<string, boolean>;
  services: ServiceView[];
}

interface Form {
  provider: string;
  title: string;
  description: string;
  price: string;
  deliveryHours: string;
  briefInstructions: string;
  tags: ServiceTag[];
}

const blank = (provider: string): Form => ({ provider, title: '', description: '', price: '', deliveryHours: '24', briefInstructions: '', tags: [] });

export function ProviderServices({ mine, reload, version }: { mine: MineResponse; reload: () => Promise<void>; version: number }) {
  const t = useToken();
  const { api, runTask, task, setError } = useMist();
  // `?new=1` opens the New Service form on arrival.
  const wantsNew = useSearchParams().get('new') === '1';
  const [form, setForm] = useState<(Form & { id?: string }) | null>(wantsNew && mine.members.length ? blank(mine.members[0]) : null);
  // The form opens below every Member name's Services: bring it into view.
  const formBox = useRef<HTMLDivElement>(null);
  const opened = !!form;
  useEffect(() => {
    if (opened) formBox.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [opened]);
  const [notice, setNotice] = useState<string | null>(null);

  const price = form ? t.parse(form.price) : null;
  const hours = Number(form?.deliveryHours);
  let problem: string | null = null;
  if (form) {
    if (!form.title.trim() || !form.description.trim() || !form.briefInstructions.trim()) problem = 'Title, description and brief instructions are required.';
    else if (!price || price <= 0n) problem = 'Price is an amount above zero, like 2.5.';
    else if (!Number.isInteger(hours) || hours < 1 || hours > MAX_DELIVERY_HOURS) problem = `Delivery time is 1 to ${MAX_DELIVERY_HOURS} hours.`;
  }

  const save = async () => {
    if (!form || !price) return;
    const terms = {
      title: form.title,
      description: form.description,
      price: Number(price),
      deliveryHours: hours,
      briefInstructions: form.briefInstructions,
      tags: form.tags,
    };
    await runTask(form.id ? 'Saving the Service' : 'Listing the Service', ['Saving'], async () => {
      if (form.id) await api(`/api/market/services/${form.id}`, { method: 'PATCH', body: JSON.stringify(terms) });
      else {
        const r = await api<{ bound: boolean; bindError?: string }>('/api/market/services', { method: 'POST', body: JSON.stringify({ ...terms, provider: form.provider }) });
        setNotice(r.bound ? null : `Listed, but hidden until ${form.provider} is bound: ${r.bindError}`);
      }
      setForm(null);
      await reload();
    });
  };

  const pause = (s: ServiceView) =>
    runTask(s.paused ? `Resuming ${s.title}` : `Pausing ${s.title}`, ['Saving'], async () => {
      await api(`/api/market/services/${s.id}`, { method: 'PATCH', body: JSON.stringify({ paused: !s.paused }) });
      await reload();
    });

  const bind = (name: string) =>
    runTask(`Binding ${name}`, ['Binding on MemberRegistry'], async () => {
      await api('/api/market/members/bind', { method: 'POST', body: JSON.stringify({ name }) });
      await reload();
    });

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => form && setForm({ ...form, [k]: e.target.value });
  const toggleTag = (tag: ServiceTag) =>
    form && setForm({ ...form, tags: form.tags.includes(tag) ? form.tags.filter((x) => x !== tag) : form.tags.length < MAX_TAGS ? [...form.tags, tag] : form.tags });

  return (
    <div className="stack-sm">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>Services</h3>
        <button className="btn sm coral" disabled={!!task || !mine.members.length} onClick={() => (setError(null), setForm(blank(mine.members[0])))}>
          + New Service
        </button>
      </div>
      {notice && <div className="notice">{notice}</div>}
      {mine.members.map((m) => (
        <MemberBlock key={m} name={m} version={version} bound={mine.bound[m]} services={mine.services.filter((s) => s.provider === m)} onBind={() => bind(m)} onNew={() => (setError(null), setForm(blank(m)))} onEdit={(s) => setForm({ ...s, price: fromUnits(s.price, t.decimals), deliveryHours: String(s.deliveryHours) })} onPause={pause} busy={!!task} />
      ))}
      {form && (
        <div className="fee" aria-label={form.id ? 'Edit Service' : 'New Service'} ref={formBox}>
          <div className="stack-sm" style={{ padding: 12 }}>
            {!form.id && mine.members.length > 1 && (
              <label className="field">
                Sell as
                <select className="input" value={form.provider} onChange={set('provider')}>
                  {mine.members.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              Title
              <input className="input" value={form.title} maxLength={LIMITS.title} onChange={set('title')} placeholder="Summarize a paper" />
            </label>
            <label className="field">
              Description
              <textarea className="input" rows={3} style={{ height: 'auto', resize: 'vertical' }} value={form.description} maxLength={LIMITS.description} onChange={set('description')} />
            </label>
            <div className="grid-2">
              <label className="field">
                Price
                <div className="input-suffix">
                  <input className="input" inputMode="decimal" value={form.price} onChange={set('price')} placeholder="2.5" />
                  <span>{t.symbol}</span>
                </div>
              </label>
              <label className="field">
                Delivery time
                <div className="input-suffix">
                  <input className="input" inputMode="numeric" value={form.deliveryHours} onChange={set('deliveryHours')} />
                  <span>hours</span>
                </div>
              </label>
            </div>
            <label className="field">
              What the Customer's brief must say
              <textarea className="input" rows={2} style={{ height: 'auto', resize: 'vertical' }} value={form.briefInstructions} maxLength={LIMITS.brief} onChange={set('briefInstructions')} />
            </label>
            <div className="row wrap-row" style={{ gap: 8 }} role="group" aria-label="Tags">
              {SERVICE_TAGS.map((tag) => (
                <button key={tag} type="button" className={`tag ${form.tags.includes(tag) ? 'azure' : ''}`} aria-pressed={form.tags.includes(tag)} onClick={() => toggleTag(tag)}>
                  {tag}
                </button>
              ))}
            </div>
            <div className="blocked">
              <button className="btn sm coral" disabled={!!task || !!problem} onClick={save}>
                {form.id ? 'Save Service' : 'List Service'}
              </button>
              <button className="btn sm ghost" onClick={() => setForm(null)}>
                Cancel
              </button>
              {problem && <span className="why">{problem}</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MemberBlock({
  name,
  version,
  bound,
  services,
  onBind,
  onNew,
  onEdit,
  onPause,
  busy,
}: {
  name: string;
  version: number;
  bound: boolean;
  services: ServiceView[];
  onBind: () => void;
  onNew: () => void;
  onEdit: (s: ServiceView) => void;
  onPause: (s: ServiceView) => void;
  busy: boolean;
}) {
  const t = useToken();
  return (
    <article className="agent">
      <header className="agent-head">
        <div>
          <h3 style={{ margin: 0 }}>{name}</h3>
          <Reputation name={name} version={version} />
        </div>
        {bound ? (
          <span className="tag azure">
            <span className="dot" /> bound
          </span>
        ) : (
          <button className="btn sm" disabled={busy} onClick={onBind} title="Services stay hidden until the name is bound on MemberRegistry">
            Bind to list
          </button>
        )}
      </header>
      {services.length === 0 ? (
        <div className="empty">
          No Services yet.
          <button className="btn sm coral" disabled={busy} onClick={onNew}>
            List a Service
          </button>
        </div>
      ) : (
        <table className="log">
          <tbody>
            {services.map((s) => (
              <tr key={s.id}>
                <td>
                  <strong>{s.title}</strong>
                  <div className="faint" style={{ fontSize: 12 }}>
                    {s.tags.join(', ')}
                  </div>
                </td>
                <td>
                  {t.format(s.price)} {t.symbol}
                </td>
                <td className="faint">{s.deliveryHours}h</td>
                <td>
                  <span className={`tag ${s.paused ? '' : 'ok'}`}>{s.paused ? 'paused' : 'live'}</span>
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button className="iconbtn" disabled={busy} onClick={() => onEdit(s)}>
                    edit
                  </button>{' '}
                  <button className="iconbtn" disabled={busy} onClick={() => onPause(s)}>
                    {s.paused ? 'resume' : 'pause'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  );
}

/** A Member name's Reputation, as the Escrow keeps it; read again whenever `version` changes. */
function Reputation({ name, version }: { name: string; version: number }) {
  const [rep, setRep] = useState<ReputationView | null>(null);
  useEffect(() => {
    let live = true;
    getJson<{ reputation: ReputationView }>(`/api/market/providers/${encodeURIComponent(name)}`)
      .then((r) => live && setRep(r.reputation))
      .catch(() => live && setRep(null));
    return () => {
      live = false;
    };
  }, [name, version]);
  return (
    <div style={{ fontSize: 12 }} aria-label={`Reputation of ${name}`}>
      <ReputationLine reputation={rep} />
    </div>
  );
}
