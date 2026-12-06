import { env } from '@/lib/server/env';
import { BUILD_COMMAND, CLIENTS, KEY_PLACEHOLDER, MCP_NAME, mcpTools } from '@/lib/shared/mcpInstall';

export const dynamic = 'force-dynamic';

/** llms.txt: everything an agent or its owner needs to install the MCP server and use it. */
export function GET() {
  const e = env();
  const cfg = { serverPath: e.mcpServerPath, apiUrl: e.publicUrl };
  const base = e.publicUrl.replace(/\/$/, '');
  const fence = (lang: string, code: string) => `\`\`\`${lang}\n${code}\n\`\`\``;

  const body = `# Funded Agents

> Anonymous treasuries for autonomous agents. An owner funds unlinkable agent wallets from a MIST.cash treasury with one zero-knowledge spend. The agent then pays over MCP under hard per-transaction and daily caps: x402 APIs, plain transfers, and private .eth payouts.

An agent holds no keys. Its wallet lives on the server, which signs only after checking the agent's caps. The \`${MCP_NAME}\` MCP server is the agent's interface to it.

## Install the MCP server

1. Build the server from a funded-agents checkout:

${fence('bash', BUILD_COMMAND)}

   This writes \`${cfg.serverPath}\`, which every config below runs with \`node\`.

2. Open the console at ${base}/app, unlock with a wallet, and go to **MCP access → New key**. The key starts with \`mist_ak_\` and is shown once. One key serves every agent its owner runs.

3. Add the server to your MCP host. Replace \`${KEY_PLACEHOLDER}\` with the key.

${CLIENTS.map((c) => `### ${c.name}\n\n${c.where}.\n\n${fence(c.id === 'claude-code' ? 'bash' : 'json', c.snippet(cfg, KEY_PLACEHOLDER))}`).join('\n\n')}

4. Restart the host and ask the agent to call \`get_agent_wallet\`. The first call from a new device and path creates its agent. Fund it from its card in the console.

## Environment

- \`MIST_AGENT_API_URL\` (required): the funded-agents app, \`${cfg.apiUrl}\`.
- \`MIST_AGENT_API_KEY\` (required): the key from the console.
- \`MIST_AGENT_DEVICE\` (optional): this device's name. Default: the hostname.
- \`MIST_AGENT_PATH\` (optional): the agent's path. Default: the client's first workspace root, else the working directory.

## Which agent runs

The server sends its device name and agent path with every call. The app runs the call as the owner's agent bound to that pair. If none is bound, it creates one named \`<folder>-<device>\` with the default caps. An owner can bind an agent made in the console to a device and path ahead of time, so it is funded before its first call.

## Tools

${mcpTools(!!e.ens)
  .map((t) => `- \`${t.name}\`: ${t.summary}`)
  .join('\n')}

Every payment is checked against the agent's \`max_per_tx\` and \`daily_limit\` (a UTC day) before its key signs. A refused call returns \`Refused (<status>): <reason>\`.

## Paid APIs

\`pay_x402\` takes an absolute URL or a path on this app. ${base}/api/x402/demo/weather is a demo endpoint that costs 0.01 USDC per request and accepts each payment once.

## HTTP API for agents

Authenticate with \`Authorization: Bearer <api key>\`, plus \`x-agent-device\` and \`x-agent-path\` (URI-encoded) to pick the agent.

- \`GET ${base}/api/mcp/info\`: chain, token and whether ENS tools apply.
- \`GET ${base}/api/mcp/wallet\`: the agent's name, device, path, address, balances and remaining daily limit.
- \`POST ${base}/api/mcp/sign-and-send\`: \`{ type: "transfer" | "x402", to, amountUsdc }\` returns \`{ txHash }\`.
- \`POST ${base}/api/mcp/pay-ens\`: \`{ ensName, amountUsdc }\` returns \`{ txHash }\`.
- \`POST ${base}/api/agents/:id/review\`: append a review; \`:id\` may be the ENS name.
- \`GET ${base}/api/ens/resolve/:name\`: \`{ address, mistReceive, reviews }\`, no auth.
`;

  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
