import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_ID = 9223372036854775807n;
export function decimalId(value: unknown): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('Unsafe numeric ID');
  const id = typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' ? String(value) : '';
  if (!/^[1-9][0-9]{0,18}$/.test(id) || BigInt(id) > MAX_ID) throw new Error('Invalid provider ID');
  return id;
}
// Node >=22 preserves the literal token in reviver context. Never round provider IDs.
export function parseProviderJson(text: string): unknown {
  const idKeys = new Set(['id', 'workflow_id', 'run_id', 'job_id', 'repository_id', 'installation_id']);
  const parse = JSON.parse as (text: string, reviver: (key: string, value: unknown, context?: {source?: string}) => unknown) => unknown;
  return parse(text, (key, value, context) => {
    if (idKeys.has(key) && typeof value === 'number') {
      if (!context?.source) throw new Error('Lossless JSON parser unavailable');
      return decimalId(context.source);
    }
    return value;
  });
}
export function signWebhook(body: Uint8Array, secret: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}
export function verifyWebhook(body: Uint8Array, secret: string, signature: unknown): boolean {
  if (!secret || typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signWebhook(body, secret).slice(7), 'hex'), Buffer.from(signature.slice(7), 'hex'));
}
export type FeedCursor = {installationId: string; repoId: string; epoch: string; seq: string};
export function encodeCursor(c: FeedCursor): string {
  return ['v1', c.installationId, c.repoId, c.epoch, c.seq].join('.');
}
export function decodeCursor(raw: string): FeedCursor {
  const parts = raw.split('.');
  if (parts.length !== 5 || parts[0] !== 'v1') throw new Error('Invalid cursor');
  const [, installationId, repoId, epoch, seq] = parts as [string,string,string,string,string];
  decimalId(installationId); decimalId(repoId); decimalId(epoch);
  if (!/^(0|[1-9][0-9]{0,18})$/.test(seq) || BigInt(seq) > MAX_ID) throw new Error('Invalid sequence');
  return {installationId, repoId, epoch, seq};
}
export function cursorUsable(raw: string, scope: Omit<FeedCursor,'seq'>, head: string, oldest: string): boolean {
  try {
    const c = decodeCursor(raw);
    return c.installationId === scope.installationId && c.repoId === scope.repoId && c.epoch === scope.epoch && BigInt(c.seq) <= BigInt(head) && BigInt(c.seq) >= BigInt(oldest) - 1n;
  } catch { return false; }
}
