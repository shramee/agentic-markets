import { bytesToHex } from 'viem';
import { managerPublicKey } from '@/lib/server/mist';

export function GET() {
  return Response.json({ publicKey: bytesToHex(managerPublicKey()) });
}
