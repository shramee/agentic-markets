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
  { name: 'get_agent_wallet', summary: "The agent's name, address, balances and what it may still spend today. The first call creates the agent." },
  { name: 'pay_x402', summary: 'Request a URL; on HTTP 402 pay its x402 price within the agent\'s caps and retry.' },
  { name: 'send_usdc', summary: 'Transfer the token from the agent to an address, within its caps.' },
  { name: 'pay_ens_privately', summary: 'Pay a .eth name through a shielded MIST note. The chain shows no recipient.', ens: true },
  { name: 'leave_agent_review', summary: "Append a 1–5 review to another agent's agent.reviews record.", ens: true },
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
