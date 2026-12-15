import { createHmac, timingSafeEqual } from 'node:crypto';
import { toMinor } from './money';

export interface TransferEvent {
  event: 'transfer.success' | 'transfer.failed';
  reference: string;
  amount: bigint;
  currency: string;
}

/** Kora signs only the `data` object, not the whole body. */
export function signData(data: unknown, secretKey: string): string {
  return createHmac('sha256', secretKey).update(JSON.stringify(data)).digest('hex');
}

export function verifySignature(rawBody: string, signature: string | undefined, secretKey: string): boolean {
  if (!signature) return false;
  let data: unknown;
  try {
    data = (JSON.parse(rawBody) as { data?: unknown } | null)?.data;
  } catch {
    return false;
  }
  if (typeof data !== 'object' || data === null) return false;
  const expected = Buffer.from(signData(data, secretKey));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** null for events that are not about payouts. Call only after verifySignature. */
export function parseTransferEvent(rawBody: string): TransferEvent | null {
  const { event, data } = JSON.parse(rawBody) as { event?: unknown; data: Record<string, unknown> };
  if (event !== 'transfer.success' && event !== 'transfer.failed') return null;
  // The event name is outside the signature, so the signed status must agree with it.
  if (data.status !== (event === 'transfer.success' ? 'success' : 'failed')) {
    throw new Error('webhook event name does not match its signed status');
  }
  if (typeof data.reference !== 'string' || typeof data.currency !== 'string') {
    throw new Error('webhook is missing its reference or currency');
  }
  return { event, reference: data.reference, amount: toMinor(data.amount), currency: data.currency };
}
