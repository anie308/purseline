import { createHmac, timingSafeEqual } from 'node:crypto';
import { toMinor, type PayoutEvent } from '@agent-wallet/provider';

export const SIGNATURE_HEADER = 'nomba-signature';
export const TIMESTAMP_HEADER = 'nomba-timestamp';

type Part = Record<string, unknown> | undefined;
interface Body {
  event_type?: unknown;
  requestId?: unknown;
  data?: { merchant?: Part; transaction?: Part };
}

/**
 * Nomba signs a few named fields and the timestamp header, not the whole body. Our reference and the amount are not among
 * them, so a good signature still does not prove which payment this is about.
 */
export function sign(rawBody: string, timestamp: string, key: string): string {
  const { event_type, requestId, data } = JSON.parse(rawBody) as Body;
  const { merchant, transaction } = data ?? {};
  const code = transaction?.responseCode;
  const fields = [
    event_type, requestId, merchant?.userId, merchant?.walletId, transaction?.transactionId, transaction?.type,
    transaction?.time, code === 'null' ? '' : code, timestamp,
  ];
  return createHmac('sha256', key).update(fields.map((value) => value ?? '').join(':')).digest('base64');
}

/** With no key set, every webhook is refused. */
export function verifySignature(
  rawBody: string, signature: string | undefined, timestamp: string | undefined, key: string,
): boolean {
  if (!signature || !timestamp || !key) return false;
  let expected: Buffer;
  try {
    expected = Buffer.from(sign(rawBody, timestamp, key));
  } catch {
    return false; // not JSON
  }
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** null for events that are not finished transfers. Nomba says not to act on `payout_failed`, because it may retry. */
export function parseTransferEvent(rawBody: string): PayoutEvent | null {
  const { event_type, data } = JSON.parse(rawBody) as Body;
  const status = event_type === 'payout_success' ? 'success' : event_type === 'payout_refund' ? 'reversed' : undefined;
  const transaction = data?.transaction;
  // Bill payments send the same events.
  if (!status || transaction?.type !== 'transfer' || typeof transaction.merchantTxRef !== 'string') return null;
  // There is no currency in the event. These transfers are only ever in naira.
  return { status, reference: transaction.merchantTxRef, amount: toMinor(transaction.transactionAmount), currency: 'NGN' };
}
