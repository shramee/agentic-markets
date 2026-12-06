// Reads of the public marketplace API from the browser.

/** A failed marketplace read; `status` is the HTTP status, 503 while the index catches up. */
export class MarketApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { signal });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new MarketApiError(res.status, data.error ?? `Request failed (${res.status}).`);
  return data;
}

export const providerPath = (name: string) => `/market/providers/${encodeURIComponent(name)}`;
export const servicePath = (id: string) => `/market/services/${encodeURIComponent(id)}`;
/** The console opens the hire flow for this Service. */
export const hirePath = (id: string) => `/app?hire=${encodeURIComponent(id)}`;
