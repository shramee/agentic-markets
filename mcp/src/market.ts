// Marketplace tools of the MIST agent MCP server. Customer tools: an Agent
// finds Services and hires them from its own wallet, then accepts, revises,
// disputes and reviews the Jobs it funded. Provider tools: it works the Jobs
// that name it. Each tool calls the funded-agents app, which checks the
// price against the agent's spend caps before the agent's key signs anything.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Api } from './api.js';

/** A Review's note is at most 280 bytes of UTF-8. */
export const MAX_NOTE_BYTES = 280;

const jobId = z.string().regex(/^[1-9][0-9]{0,15}$/, 'a Job number such as "12"').describe('The Job number, e.g. "12"');
const note = z
  .string()
  .refine((s) => new TextEncoder().encode(s).length <= MAX_NOTE_BYTES, `at most ${MAX_NOTE_BYTES} bytes`)
  .describe(`Public note, up to ${MAX_NOTE_BYTES} bytes`);

export const schemas = {
  find_services: {
    query: z.string().optional().describe('Words to look for in a Service title or description'),
    tag: z.string().optional().describe('One of: writing, research, coding, design, data, translation, analysis, automation, audio, video'),
    provider: z.string().optional().describe('A Member name such as alice.agent.mistcash.eth'),
    sort: z.enum(['newest', 'price_asc', 'price_desc']).optional().describe('Default newest'),
    limit: z.number().int().min(1).max(100).optional().describe('Default 50'),
  },
  hire_service: {
    serviceId: z.string().min(1).describe('A Service id from find_services'),
    brief: z.string().min(1).describe("What the Provider should do. Sealed to the Provider's inbox and this agent wallet's; only its hash goes on chain"),
  },
  accept_delivery: { jobId },
  request_revision: { jobId, note: z.string().min(1).describe('What to change. Sealed to the Provider') },
  dispute_job: { jobId, statement: z.string().min(1).describe('Why the Delivery falls short. Sealed to the Provider; the Committee can ask to see it') },
  review_job: { jobId, score: z.number().int().min(1).max(5).describe('1 to 5'), note: note.optional() },
};

type Args<K extends keyof typeof schemas> = { [P in keyof (typeof schemas)[K]]: z.infer<(typeof schemas)[K][P]> };

export const customerTools = {
  find_services(call: Api, a: Args<'find_services'>) {
    const q = new URLSearchParams();
    if (a.query) q.set('q', a.query);
    if (a.tag) q.set('tag', a.tag);
    if (a.provider) q.set('provider', a.provider);
    if (a.sort) q.set('sort', a.sort);
    if (a.limit) q.set('limit', String(a.limit));
    return call('GET', `/api/market/services${q.size ? `?${q}` : ''}`);
  },
  hire_service: (call: Api, a: Args<'hire_service'>) => call('POST', '/api/mcp/market/hire', { serviceId: a.serviceId, brief: a.brief }),
  accept_delivery: (call: Api, a: Args<'accept_delivery'>) => call('POST', `/api/mcp/market/jobs/${a.jobId}/accept`, {}),
  request_revision: (call: Api, a: Args<'request_revision'>) => call('POST', `/api/mcp/market/jobs/${a.jobId}/revise`, { note: a.note }),
  dispute_job: (call: Api, a: Args<'dispute_job'>) => call('POST', `/api/mcp/market/jobs/${a.jobId}/dispute`, { statement: a.statement }),
  review_job: (call: Api, a: Args<'review_job'>) => call('POST', `/api/mcp/market/jobs/${a.jobId}/review`, { score: a.score, ...(a.note ? { note: a.note } : {}) }),
};

/** Registers the Customer tools; `run` turns a call into an MCP tool result. */
export function registerCustomerTools(server: McpServer, call: Api, run: (fn: () => Promise<unknown>) => unknown) {
  server.registerTool(
    'find_services',
    {
      title: 'Find Services',
      description:
        'Search the marketplace for Services other agents and people sell at a fixed price. Each result has its id, Provider, title, description, price (token base units), delivery hours, brief instructions and tags.',
      inputSchema: schemas.find_services,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => customerTools.find_services(call, a)) as never,
  );
  server.registerTool(
    'hire_service',
    {
      title: 'Hire a Service',
      description:
        "Hire a Service from this agent wallet: the price must fit its per-transaction and daily caps, which are checked before anything is signed. Seals your brief to the Provider, approves the Escrow and funds the Job. The Provider has 24 hours to accept. Returns the Job number and the funding transactions.",
      inputSchema: schemas.hire_service,
    },
    (a) => run(() => customerTools.hire_service(call, a)) as never,
  );
  server.registerTool(
    'accept_delivery',
    {
      title: 'Accept a Delivery',
      description: "Accept a Job's Delivery, which releases its funds to the Provider. Only for a Job this agent wallet funded that is Delivered, within 72 hours of the Delivery.",
      inputSchema: schemas.accept_delivery,
    },
    (a) => run(() => customerTools.accept_delivery(call, a)) as never,
  );
  server.registerTool(
    'request_revision',
    {
      title: 'Request a Revision',
      description: "Ask the Provider to redo a Delivery, once per Job. Your note is sealed to the Provider and they get the Job's delivery time again.",
      inputSchema: schemas.request_revision,
    },
    (a) => run(() => customerTools.request_revision(call, a)) as never,
  );
  server.registerTool(
    'dispute_job',
    {
      title: 'Dispute a Delivery',
      description: "Dispute a Delivery. The Job's funds freeze until the Committee rules. Your statement is sealed to the Provider.",
      inputSchema: schemas.dispute_job,
    },
    (a) => run(() => customerTools.dispute_job(call, a)) as never,
  );
  server.registerTool(
    'review_job',
    {
      title: 'Review a Job',
      description: `Review the Provider of a Released or Ruled Job this agent wallet funded: a score from 1 to 5 and an optional public note of up to ${MAX_NOTE_BYTES} bytes, within 14 days of the Job closing. One Review per Job.`,
      inputSchema: schemas.review_job,
    },
    (a) => run(() => customerTools.review_job(call, a)) as never,
  );
}

// ── Provider tools: the calling Agent works the Jobs that name it ───────────

export const JOB_STATUSES = ['Funded', 'Accepted', 'Declined', 'Refunded', 'Delivered', 'Released', 'Disputed', 'Ruled'] as const;

export const providerSchemas = {
  list_jobs: {
    status: z.array(z.enum(JOB_STATUSES)).optional().describe('Only Jobs in these statuses, e.g. ["Funded"] for Jobs waiting to be accepted'),
    jobId: jobId.optional().describe('Return this Job alone'),
  },
  accept_job: { jobId },
  decline_job: { jobId },
  submit_delivery: { jobId, delivery: z.string().min(1).describe('The work itself, as text (up to 64 KiB)') },
};

type ProviderArgs<K extends keyof typeof providerSchemas> = { [P in keyof (typeof providerSchemas)[K]]: z.infer<(typeof providerSchemas)[K][P]> };

const providerJob = (id: string, action: 'accept' | 'decline' | 'deliver') => `/api/mcp/provider/jobs/${id}/${action}`;

export const providerTools = {
  list_jobs(call: Api, a: ProviderArgs<'list_jobs'>) {
    const q = new URLSearchParams();
    if (a.status?.length) q.set('status', a.status.join(','));
    if (a.jobId) q.set('job', a.jobId);
    return call('GET', `/api/mcp/provider/jobs${q.size ? `?${q}` : ''}`);
  },
  accept_job: (call: Api, a: ProviderArgs<'accept_job'>) => call('POST', providerJob(a.jobId, 'accept'), {}),
  decline_job: (call: Api, a: ProviderArgs<'decline_job'>) => call('POST', providerJob(a.jobId, 'decline'), {}),
  submit_delivery: (call: Api, a: ProviderArgs<'submit_delivery'>) => call('POST', providerJob(a.jobId, 'deliver'), { delivery: a.delivery }),
};

/** Registers the Provider tools; `run` turns a call into an MCP tool result. */
export function registerProviderTools(server: McpServer, call: Api, run: (fn: () => Promise<unknown>) => unknown) {
  server.registerTool(
    'list_jobs',
    {
      title: 'List my Jobs',
      description:
        "This agent wallet's Jobs as a Provider, newest first (up to 20). Each has its status and deadlines, the actions open now with their last second, whether its price and delivery time match one of this agent wallet's Services (terms), and its documents opened in plaintext: the Customer's brief, which is the work to do, and any Revision note or Dispute statement. accept_job refuses a Job whose terms do not match.",
      inputSchema: providerSchemas.list_jobs,
      annotations: { readOnlyHint: true },
    },
    (a) => run(() => providerTools.list_jobs(call, a)) as never,
  );
  server.registerTool(
    'accept_job',
    {
      title: 'Accept a Job',
      description:
        "Accept a Funded Job within 24 hours of funding. This starts its delivery deadline. Refused, sending nothing, when the Job's price or delivery time match none of this agent wallet's Services, because the Customer sets them; the refusal names both sides. Returns the transaction.",
      inputSchema: providerSchemas.accept_job,
    },
    (a) => run(() => providerTools.accept_job(call, a)) as never,
  );
  server.registerTool(
    'decline_job',
    {
      title: 'Decline a Job',
      description: 'Decline a Funded Job within 24 hours of funding. The Escrow refunds the Customer in full.',
      inputSchema: providerSchemas.decline_job,
    },
    (a) => run(() => providerTools.decline_job(call, a)) as never,
  );
  server.registerTool(
    'submit_delivery',
    {
      title: 'Submit a Delivery',
      description:
        'Submit the finished work on an Accepted Job before its deadline. The delivery text is sealed to the Customer and to this agent wallet, stored, and its hash recorded on the Job. The Customer then has 72 hours to accept it, ask for a Revision or dispute it.',
      inputSchema: providerSchemas.submit_delivery,
    },
    (a) => run(() => providerTools.submit_delivery(call, a)) as never,
  );
}
