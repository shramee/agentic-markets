import { HttpError, body, handle, json } from '@/lib/server/http';
import { EnsService } from '@/lib/server/services/ens';
import { deliver } from '@/lib/server/services/payments';
import type { Envelope } from '@/lib/shared/receive';

const hex = (v: unknown, max: number) => typeof v === 'string' && /^0x[0-9a-f]*$/i.test(v) && v.length <= max;

/** Deliver a sealed note opening to a name's inbox. Only its holder can open it. */
export const POST = handle(async (req: Request) => {
  const { name, envelope } = await body<{ name: string; envelope: Envelope }>(req);
  if (!envelope || !hex(envelope.kem, 2242) || !hex(envelope.iv, 26) || !hex(envelope.ct, 4096)) {
    throw new HttpError(400, 'Malformed envelope.');
  }
  const target = await EnsService.resolve(String(name ?? ''));
  if (!target?.mistReceive) throw new HttpError(404, `${name} has no mist.receive record.`);
  deliver(target.name, envelope);
  return json({ delivered: target.name }, { status: 201 });
});
