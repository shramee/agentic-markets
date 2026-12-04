// Calls to the funded-agents API, authenticated with the agent's key.
export interface ApiConfig {
  url: string;
  apiKey: string;
  /** Extra headers per call, e.g. the host identity that picks the agent. */
  headers?: () => Promise<Record<string, string>>;
  fetch?: typeof fetch;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function api(cfg: ApiConfig) {
  const f = cfg.fetch ?? fetch;
  const base = cfg.url.replace(/\/$/, '');
  return async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await f(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${cfg.apiKey}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cfg.headers ? await cfg.headers() : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `HTTP ${res.status}`);
    return data as T;
  };
}

export type Api = ReturnType<typeof api>;
