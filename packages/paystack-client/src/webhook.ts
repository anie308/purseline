import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PayoutEvent } from '@agent-wallet/provider';

export const SIGNATURE_HEADER = 'x-paystack-signature';

const EVENTS: Record<string, PayoutEvent['status']> = {
  'transfer.success': 'success',
  'transfer.failed': 'failed',
  'transfer.reversed': 'reversed',
};

/** Paystack signs the whole body, so the event name is covered too. */
export function signBody(rawBody: string, secretKey: string): string {
  return createHmac('sha512', secretKey).update(rawBody).digest('hex');
}

export function verifySignature(rawBody: string, signature: string | undefined, secretKey: string): boolean {
  if (!signature) return false;
  const expected = Buffer.from(signBody(rawBody, secretKey));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** null for events that are not about transfers. Call only after verifySignature. */
export function parseTransferEvent(rawBody: string): PayoutEvent | null {
  const { event, data } = JSON.parse(rawBody) as { event?: unknown; data?: Record<string, unknown> };
  const status = typeof event === 'string' && Object.hasOwn(EVENTS, event) ? EVENTS[event] : undefined;
  if (!status) return null;
  if (typeof data?.reference !== 'string' || typeof data.currency !== 'string') {
    throw new Error('webhook is missing its reference or currency');
  }
  return { status, reference: data.reference, amount: toKobo(data.amount), currency: data.currency };
}

/** Paystack sends whole minor units, unlike providers that send naira. A fraction here means something is wrong. */
export function toKobo(value: unknown): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`not an amount in kobo: ${String(value)}`);
  }
  return BigInt(value);
}
