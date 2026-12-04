// Which agent this MCP host runs as: its device name and agent path.
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';

export interface HostIdentity {
  device: string;
  path: string;
}

/**
 * Device: MIST_AGENT_DEVICE, else the hostname. Path: MIST_AGENT_PATH, else
 * the client's first workspace root (MCP roots), else the working directory.
 */
export async function hostIdentity(listRoots?: () => Promise<{ roots: { uri: string }[] }>): Promise<HostIdentity> {
  const device = process.env.MIST_AGENT_DEVICE || hostname();
  if (process.env.MIST_AGENT_PATH) return { device, path: process.env.MIST_AGENT_PATH };
  if (listRoots) {
    try {
      const { roots } = await listRoots();
      const root = roots.find((r) => r.uri.startsWith('file://'));
      if (root) return { device, path: fileURLToPath(root.uri) };
    } catch {
      // the client does not answer roots/list: fall back to the working directory
    }
  }
  return { device, path: process.cwd() };
}

export function identityHeaders(id: HostIdentity): Record<string, string> {
  return { 'x-agent-device': encodeURIComponent(id.device), 'x-agent-path': encodeURIComponent(id.path) };
}
