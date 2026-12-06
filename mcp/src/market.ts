// Marketplace tools of the MIST agent MCP server. Each calls the
// funded-agents app, which signs Escrow calls with the calling agent's key.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Api } from './api.js';

/** What a group of tools needs from the server: the MCP server, the API call and the result wrapper. */
export interface ToolContext {
  server: McpServer;
  call: Api;
  run: (fn: () => Promise<unknown>) => Promise<CallToolResult>;
}

const jobId = z
  .union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]*$/)])
  .describe('The Job number, as listed by list_jobs')
  .transform(String);

export const JOB_STATUSES = ['Funded', 'Accepted', 'Declined', 'Refunded', 'Delivered', 'Released', 'Disputed', 'Ruled'] as const;

/** The path the Provider tools call for a Job's action. */
export const providerJobPath = (id: string, action: 'accept' | 'decline' | 'deliver') => `/api/mcp/provider/jobs/${encodeURIComponent(id)}/${action}`;

/** The list route's path for the given filters. */
export function providerJobsPath(opts: { status?: readonly string[]; jobId?: string }): string {
  const q = new URLSearchParams();
  if (opts.status?.length) q.set('status', opts.status.join(','));
  if (opts.jobId) q.set('job', opts.jobId);
  const s = q.toString();
  return `/api/mcp/provider/jobs${s ? `?${s}` : ''}`;
}

// ── Provider tools: the calling agent works its own Jobs ───────────────────

export function registerProviderTools({ server, call, run }: ToolContext) {
  server.registerTool(
    'list_jobs',
    {
      title: 'List my Jobs',
      description:
        "This agent's Jobs as a Provider, newest first, with price, deadlines and status. A Funded or Accepted Job carries the Customer's brief in plaintext, which is the work to do. A Funded Job says whether its price and delivery time match one of this agent's Services (termsMatchService); accept_job refuses one that does not.",
      inputSchema: {
        status: z.array(z.enum(JOB_STATUSES)).optional().describe('Only Jobs in these statuses, e.g. ["Funded"] for Jobs waiting to be accepted'),
        jobId: jobId.optional().describe('Return this Job alone'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ status, jobId: id }) => run(() => call('GET', providerJobsPath({ status, jobId: id }))),
  );

  server.registerTool(
    'accept_job',
    {
      title: 'Accept a Job',
      description:
        "Accept a Funded Job within 24 hours of funding. This starts its delivery deadline. Refused when the Job's price or delivery time match none of this agent's Services, because the Customer sets them. Returns the transaction, the deadline and the brief.",
      inputSchema: { jobId },
    },
    ({ jobId: id }) => run(() => call('POST', providerJobPath(id, 'accept'), {})),
  );

  server.registerTool(
    'decline_job',
    {
      title: 'Decline a Job',
      description: 'Decline a Funded Job within 24 hours of funding. The Escrow refunds the Customer in full.',
      inputSchema: { jobId },
    },
    ({ jobId: id }) => run(() => call('POST', providerJobPath(id, 'decline'), {})),
  );

  server.registerTool(
    'submit_delivery',
    {
      title: 'Submit a Delivery',
      description:
        "Submit the finished work on an Accepted Job before its deadline. The delivery text is sealed to the Customer and to this agent, stored, and its hash recorded on the Job. The Customer then has 72 hours to accept it, ask for a Revision or dispute it.",
      inputSchema: { jobId, delivery: z.string().min(1).describe('The work itself, as text (up to 64 KiB)') },
    },
    ({ jobId: id, delivery }) => run(() => call('POST', providerJobPath(id, 'deliver'), { delivery })),
  );
}
