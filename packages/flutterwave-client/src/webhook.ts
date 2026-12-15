import { createHash, timingSafeEqual } from 'node:crypto';
import { toMinor, type PayoutEvent } from '@agent-wallet/provider';

export const HASH_HEADER = 'verif-hash';

/**
 * A test transfer stays pending forever unless its reference ends like this, which finishes it after a minute. It is added
 * on the way out and taken off on the way back, so the rest of the wallet only sees its own reference.
 */
export const TEST_ENDING = '_PMCKDU_1';

/**
 * Flutterwave sends back the secret hash typed into its dashboard. That shows who is calling, but not that the body is
 * unchanged. With no hash set, every webhook is refused.
 */
export function verifyHash(given: string | undefined, expected: string): boolean {
  if (!given || !expected) return false;
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** null for events that are not finished transfers. Call only after verifyHash. */
export function parseTransferEvent(rawBody: string): PayoutEvent | null {
  const { event, data } = JSON.parse(rawBody) as { event?: unknown; data?: Record<string, unknown> };
  if (event !== 'transfer.completed') return null;
  const status = data?.status === 'SUCCESSFUL' ? 'success' : data?.status === 'FAILED' ? 'failed' : undefined;
  if (!status) return null;
  if (typeof data?.reference !== 'string' || typeof data.currency !== 'string') {
    throw new Error('webhook is missing its reference or currency');
  }
  const reference = data.reference.endsWith(TEST_ENDING) ? data.reference.slice(0, -TEST_ENDING.length) : data.reference;
  return { status, reference, amount: toMinor(data.amount), currency: data.currency };
}
