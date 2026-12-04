# MIST agent MCP server

Gives agents wallets funded from a MIST treasury, with spend caps set in the console. One API key covers all of its owner's agents. Each call sends this host's device name and agent path, and the API runs it as the agent bound to them, creating one on first contact.

| Tool | What it does |
| --- | --- |
| `get_agent_wallet()` | Name, device, path, address, token and gas balances, remaining daily limit |
| `pay_x402(url, method?, body?)` | Fetches a URL. On HTTP 402 it pays the x402 price and retries |
| `send_usdc(toAddress, amountUsdc)` | Transfers the token within the caps |
| `pay_ens_privately(ensName, amountUsdc)` | Pays a `.eth` name's `mist.receive` through MIST (when the server has ENS) |
| `leave_agent_review(ensName, score, note)` | Appends a review to another agent's `agent.reviews` (when the server has ENS) |

The server holds no keys. Each call goes to the funded-agents API, which checks the agent's caps and then signs.

```bash
npm install && npm run build
```

```json
{
  "mcpServers": {
    "mist-agent": {
      "command": "node",
      "args": ["/path/to/funded-agents/mcp/dist/index.js"],
      "env": {
        "MIST_AGENT_API_URL": "http://localhost:3000",
        "MIST_AGENT_API_KEY": "mist_ak_..."
      }
    }
  }
}
```

The console's **MCP access** panel shows this block once, with the key filled in.

| Env | Default |
| --- | --- |
| `MIST_AGENT_DEVICE` | the hostname |
| `MIST_AGENT_PATH` | the client's first workspace root (MCP roots), else the working directory |
