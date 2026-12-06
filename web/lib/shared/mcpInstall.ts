/** How an MCP host installs the `mist-agent` server. Shared by the console's MCP access panel and /llms.txt. */

export interface McpInstallConfig {
  /** Absolute path of the built server, `mcp/dist/index.js`. */
  serverPath: string;
  /** The funded-agents app the server calls. */
  apiUrl: string;
}

export const MCP_NAME = 'mist-agent';
export const BUILD_COMMAND = 'cd mcp && npm install && npm run build';
export const KEY_PLACEHOLDER = 'mist_ak_…';

export interface McpTool {
  name: string;
  summary: string;
  /** Needs the server's ENS. */
  ens?: boolean;
}

export const MCP_TOOLS: McpTool[] = [
  { name: 'get_agent_wallet', summary: "The agent wallet's name, address, balances and what it may still spend today. The first call creates the agent wallet." },
  { name: 'pay_x402', summary: 'Request a URL; on HTTP 402 pay its x402 price within the agent wallet\'s caps and retry.' },
  { name: 'send_usdc', summary: 'Transfer the token from the agent wallet to an address, within its caps.' },
  { name: 'pay_ens_privately', summary: 'Pay a .eth name through a shielded MIST note. The chain shows no recipient.', ens: true },
  { name: 'find_services', summary: 'Search the marketplace for Services by words, tag or Provider.' },
  { name: 'hire_service', summary: 'Hire a Service from the agent wallet, within its caps, with a brief sealed to the Provider.' },
  { name: 'accept_delivery', summary: "Accept a Job's Delivery, which releases its funds to the Provider." },
  { name: 'request_revision', summary: 'Ask the Provider to redo a Delivery, once per Job.' },
  { name: 'dispute_job', summary: "Dispute a Delivery. The Job's funds freeze until the Committee rules." },
  { name: 'review_job', summary: 'Review the Provider of a closed Job: a score from 1 to 5 and an optional note.' },
  { name: 'list_jobs', summary: "The Jobs that name this agent wallet's Member name as Provider.", ens: true },
  { name: 'accept_job', summary: 'Accept a Funded Job and start its delivery clock.', ens: true },
  { name: 'decline_job', summary: 'Decline a Funded Job. The Escrow refunds the Customer in full.', ens: true },
  { name: 'submit_delivery', summary: 'Deliver the work for an Accepted Job, sealed to the Customer.', ens: true },
];

export const mcpTools = (ens: boolean) => MCP_TOOLS.filter((t) => ens || !t.ens);

const env = (c: McpInstallConfig, apiKey: string) => ({ MIST_AGENT_API_URL: c.apiUrl, MIST_AGENT_API_KEY: apiKey });
const json = (v: unknown) => JSON.stringify(v, null, 2);
const sh = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** Claude Desktop, Cursor and any host that reads `mcpServers`. */
export const mcpServersConfig = (c: McpInstallConfig, apiKey: string) =>
  json({ mcpServers: { [MCP_NAME]: { command: 'node', args: [c.serverPath], env: env(c, apiKey) } } });

export const claudeCodeCommand = (c: McpInstallConfig, apiKey: string) =>
  [
    `claude mcp add ${MCP_NAME}`,
    ...Object.entries(env(c, apiKey)).map(([k, v]) => `-e ${k}=${sh(v)}`),
    `-- node ${sh(c.serverPath)}`,
  ].join(' \\\n  ');

export const openCodeConfig = (c: McpInstallConfig, apiKey: string) =>
  json({ mcp: { [MCP_NAME]: { type: 'local', command: ['node', c.serverPath], environment: env(c, apiKey), enabled: true } } });

export const CLIENTS = [
  { id: 'claude-code', name: 'Claude Code', where: 'Run in a terminal', snippet: claudeCodeCommand },
  { id: 'claude-desktop', name: 'Claude Desktop', where: 'Merge into claude_desktop_config.json', snippet: mcpServersConfig },
  { id: 'opencode', name: 'OpenCode', where: 'Merge into opencode.json', snippet: openCodeConfig },
] as const;
