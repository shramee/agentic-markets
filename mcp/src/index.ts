#!/usr/bin/env node
// MCP server for one MIST-funded agent. Every payment goes through the
// funded-agents API, which checks the agent's spend caps before signing.
//
//   MIST_AGENT_API_URL  the funded-agents app, e.g. http://localhost:3000
//   MIST_AGENT_API_KEY  the agent's API key (shown once when it is spawned)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ApiError, api } from './api.js';
import { payX402 } from './x402.js';

const url = process.env.MIST_AGENT_API_URL;
const apiKey = process.env.MIST_AGENT_API_KEY;
if (!url || !apiKey) {
  console.error('Set MIST_AGENT_API_URL and MIST_AGENT_API_KEY.');
  process.exit(1);
}
const call = api({ url, apiKey });

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: e instanceof ApiError ? `Refused (${e.status}): ${e.message}` : `Error: ${(e as Error).message}` }],
});
const run = (fn: () => Promise<unknown>) => fn().then(ok, fail);

const amount = z.string().regex(/^\d+(\.\d{1,6})?$/, 'a USDC amount such as "1.25"').describe('USDC amount, e.g. "1.25"');

const server = new McpServer({ name: 'mist-agent', version: '0.1.0' });

server.registerTool(
  'get_agent_wallet',
  {
    title: 'Agent wallet',
    description: "This agent's .eth name, address, USDC and gas balances, and how much it may still spend today.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  () => run(() => call('GET', '/api/mcp/wallet')),
);

server.registerTool(
  'pay_x402',
  {
    title: 'Fetch a paid (x402) resource',
    description:
      'Request a URL. If it answers HTTP 402 Payment Required, pay its x402 price in USDC from this agent (within its caps) and retry. Returns the response and the payment transaction.',
    inputSchema: {
      url: z.string().describe('Absolute URL, or a path on the funded-agents app such as /api/x402/demo/weather'),
      method: z.string().optional().describe('HTTP method, default GET'),
      body: z.string().optional().describe('Request body (JSON string)'),
    },
    annotations: { openWorldHint: true },
  },
  ({ url: target, method, body }) =>
    run(() => payX402(call, { url: target.startsWith('/') ? `${url.replace(/\/$/, '')}${target}` : target, method, body })),
);

server.registerTool(
  'pay_ens_privately',
  {
    title: 'Pay a .eth name privately',
    description:
      "Pay a .eth name through MIST: resolves its mist.receive record and creates a shielded note only the name's holder can open. The chain shows no recipient.",
    inputSchema: { ensName: z.string().describe('e.g. alice.mistagents.eth'), amountUsdc: amount },
  },
  ({ ensName, amountUsdc }) => run(() => call('POST', '/api/mcp/pay-ens', { ensName, amountUsdc })),
);

server.registerTool(
  'send_usdc',
  {
    title: 'Send USDC',
    description: 'Transfer USDC from this agent to an address, within its per-transaction and daily caps.',
    inputSchema: { toAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe('Recipient address'), amountUsdc: amount },
  },
  ({ toAddress, amountUsdc }) => run(() => call('POST', '/api/mcp/sign-and-send', { type: 'transfer', to: toAddress, amountUsdc })),
);

server.registerTool(
  'leave_agent_review',
  {
    title: 'Review another agent',
    description: "Append a 1–5 review to another agent's agent.reviews ENS record.",
    inputSchema: {
      ensName: z.string().describe('The reviewed agent, e.g. bob.mistagents.eth'),
      score: z.number().int().min(1).max(5),
      note: z.string().max(280).default(''),
    },
  },
  ({ ensName, score, note }) => run(() => call('POST', `/api/agents/${encodeURIComponent(ensName)}/review`, { score, note })),
);

await server.connect(new StdioServerTransport());
