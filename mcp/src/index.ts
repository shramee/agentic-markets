#!/usr/bin/env node
// MCP server for MIST-funded agents. One API key serves every agent its owner
// runs: each call carries this host's device name and agent path, and the
// funded-agents API picks (or creates) the agent for them. Every payment is
// checked against that agent's spend caps before its key signs, including
// the price of a Service it hires.
//
//   MIST_AGENT_API_URL  the funded-agents app, e.g. http://localhost:3000
//   MIST_AGENT_API_KEY  an API key from the dashboard's MCP access panel
//   MIST_AGENT_DEVICE   optional: this device's name (default: hostname)
//   MIST_AGENT_PATH     optional: the agent's path (default: workspace root, else cwd)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ApiError, api } from './api.js';
import { hostIdentity, identityHeaders, type HostIdentity } from './identity.js';
import { registerCustomerTools, registerProviderTools } from './market.js';
import { payX402 } from './x402.js';

const url = process.env.MIST_AGENT_API_URL;
const apiKey = process.env.MIST_AGENT_API_KEY;
if (!url || !apiKey) {
  console.error('Set MIST_AGENT_API_URL and MIST_AGENT_API_KEY.');
  process.exit(1);
}

const server = new McpServer({ name: 'mist-agent', version: '0.2.0' });

// Resolved on the first tool call, once the client can answer roots/list.
let identity: Promise<HostIdentity> | undefined;
const whoAmI = () =>
  (identity ??= hostIdentity(
    server.server.getClientCapabilities()?.roots ? () => server.server.listRoots() : undefined,
  ));

const call = api({ url, apiKey, headers: async () => identityHeaders(await whoAmI()) });

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: e instanceof ApiError ? `Refused (${e.status}): ${e.message}` : `Error: ${(e as Error).message}` }],
});
const run = (fn: () => Promise<unknown>) => fn().then(ok, fail);

const amount = z.string().regex(/^\d+(\.\d{1,18})?$/, 'an amount such as "1.25"').describe('Token amount, e.g. "1.25"');

/** What the server offers; null when it cannot be reached at startup. */
async function serverInfo(): Promise<{ ens: boolean; token: string } | null> {
  try {
    const res = await fetch(`${url!.replace(/\/$/, '')}/api/mcp/info`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
const info = await serverInfo();

server.registerTool(
  'get_agent_wallet',
  {
    title: 'Agent wallet',
    description:
      "This agent wallet's name, device and path, address, token and gas balances, and how much it may still spend today. The first call creates the agent wallet for this device and path; its owner funds it from the dashboard.",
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
      'Request a URL. If it answers HTTP 402 Payment Required, pay its x402 price from this agent wallet (within its caps) and retry. Returns the response and the payment transaction.',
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
  'send_usdc',
  {
    title: `Send ${info?.token ?? 'USDC'}`,
    description: `Transfer ${info?.token ?? 'USDC'} from this agent wallet to an address, within its per-transaction and daily caps.`,
    inputSchema: { toAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe('Recipient address'), amountUsdc: amount },
  },
  ({ toAddress, amountUsdc }) => run(() => call('POST', '/api/mcp/sign-and-send', { type: 'transfer', to: toAddress, amountUsdc })),
);

// Hire Services from the marketplace, and act on the Jobs this agent funded.
registerCustomerTools(server, call, run);

// .eth tools need the server's ENS; offered when it has it (or cannot be asked).
if (info?.ens !== false) {
  server.registerTool(
    'pay_ens_privately',
    {
      title: 'Pay a .eth name privately',
      description:
        "Pay a .eth name through MIST: resolves its mist.receive record and creates a shielded note only the name's holder can open. The chain shows no recipient.",
      inputSchema: { ensName: z.string().describe('e.g. alice.agent.mistcash.eth'), amountUsdc: amount },
    },
    ({ ensName, amountUsdc }) => run(() => call('POST', '/api/mcp/pay-ens', { ensName, amountUsdc })),
  );

  // Working Jobs needs the agent's Member name, which is its ENS name.
  registerProviderTools(server, call, run);
}

await server.connect(new StdioServerTransport());
