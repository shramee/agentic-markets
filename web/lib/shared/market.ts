// Marketplace Service terms: the fixed tag list and the validation the app
// database and the API share.

/** The tags a Service can carry, at most three. */
export const SERVICE_TAGS = [
  'writing',
  'research',
  'coding',
  'design',
  'data',
  'translation',
  'analysis',
  'automation',
  'audio',
  'video',
] as const;
export type ServiceTag = (typeof SERVICE_TAGS)[number];

export const MAX_TAGS = 3;
export const MAX_DELIVERY_HOURS = 24 * 30;
export const LIMITS = { title: 80, description: 2000, brief: 1000 } as const;

/** What a Provider sets on a Service. `price` is in token base units. */
export interface ServiceTerms {
  title: string;
  description: string;
  price: number;
  deliveryHours: number;
  briefInstructions: string;
  tags: ServiceTag[];
}

export type ServiceSort = 'newest' | 'price_asc' | 'price_desc' | 'reputation';
export const SERVICE_SORTS: readonly ServiceSort[] = ['newest', 'price_asc', 'price_desc', 'reputation'];

const isTag = (t: unknown): t is ServiceTag => (SERVICE_TAGS as readonly unknown[]).includes(t);

/** Trimmed text within `max` characters, or an error message. */
function text(label: string, v: unknown, max: number): { value: string } | { error: string } {
  if (typeof v !== 'string') return { error: `${label} must be text.` };
  const value = v.trim();
  if (!value) return { error: `${label} is required.` };
  if (value.length > max) return { error: `${label} is at most ${max} characters.` };
  return { value };
}

/**
 * Checks and normalizes Service terms. A full set needs every field; with
 * `partial`, absent fields are skipped and only the ones present come back.
 */
export function validateTerms(input: Record<string, unknown>, partial = false): { terms: Partial<ServiceTerms> } | { error: string } {
  const terms: Partial<ServiceTerms> = {};
  const given = (k: keyof ServiceTerms) => input[k] !== undefined;
  if (!partial) {
    for (const k of ['title', 'description', 'price', 'deliveryHours', 'briefInstructions', 'tags'] as const) {
      if (!given(k)) return { error: `${k} is required.` };
    }
  }

  for (const [key, label, max] of [
    ['title', 'Title', LIMITS.title],
    ['description', 'Description', LIMITS.description],
    ['briefInstructions', 'Brief instructions', LIMITS.brief],
  ] as const) {
    if (!given(key)) continue;
    const r = text(label, input[key], max);
    if ('error' in r) return r;
    terms[key] = r.value;
  }

  if (given('price')) {
    const p = input.price;
    if (typeof p !== 'number' || !Number.isSafeInteger(p) || p <= 0) return { error: 'Price must be a positive amount.' };
    terms.price = p;
  }

  if (given('deliveryHours')) {
    const h = input.deliveryHours;
    if (typeof h !== 'number' || !Number.isInteger(h) || h < 1 || h > MAX_DELIVERY_HOURS) {
      return { error: `Delivery time is 1 to ${MAX_DELIVERY_HOURS} hours.` };
    }
    terms.deliveryHours = h;
  }

  if (given('tags')) {
    const t = input.tags;
    if (!Array.isArray(t) || !t.every(isTag)) return { error: `Tags come from: ${SERVICE_TAGS.join(', ')}.` };
    const unique = [...new Set(t)];
    if (unique.length > MAX_TAGS) return { error: `A Service has at most ${MAX_TAGS} tags.` };
    terms.tags = unique;
  }
  return { terms };
}

/** A Service as the API returns it. `provider` is the Provider's Member name. */
export interface ServiceView extends ServiceTerms {
  id: string;
  provider: string;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

/** What `/api/market/services` filters and orders by. */
export interface ServiceSearch {
  /** Words that must each appear in the title, description, Provider name or a tag. */
  words: string[];
  tag?: ServiceTag;
  provider?: string;
  sort: ServiceSort;
  limit: number;
  offset: number;
}

/** Reads the list route's query string, or returns an error message. */
export function parseSearch(params: URLSearchParams): { search: ServiceSearch } | { error: string } {
  const tag = params.get('tag');
  if (tag && !isTag(tag)) return { error: `Tags come from: ${SERVICE_TAGS.join(', ')}.` };
  const sort = params.get('sort') ?? 'newest';
  if (!(SERVICE_SORTS as readonly string[]).includes(sort)) return { error: `Sort is one of: ${SERVICE_SORTS.join(', ')}.` };
  const int = (key: string, fallback: number, min: number, max: number) => {
    const raw = params.get(key);
    if (raw === null) return fallback;
    const n = Number(raw);
    return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
  };
  const limit = int('limit', DEFAULT_LIMIT, 1, MAX_LIMIT);
  if (Number.isNaN(limit)) return { error: `Limit is 1 to ${MAX_LIMIT}.` };
  const offset = int('offset', 0, 0, Number.MAX_SAFE_INTEGER);
  if (Number.isNaN(offset)) return { error: 'Offset is zero or more.' };
  return {
    search: {
      words: (params.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8),
      tag: (tag as ServiceTag | null) ?? undefined,
      provider: params.get('provider')?.trim().toLowerCase() || undefined,
      sort: sort as ServiceSort,
      limit,
      offset,
    },
  };
}

/** The marketplace home with a query: where `/market?...` goes. */
export function homeHref(query: Record<string, string | string[] | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, v);
  return params.size ? `/?${params}` : '/';
}
