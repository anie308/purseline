/** "850000.00" becomes "₦850,000". Works on the string, so no amount passes through a float. */
export function money(amount: string, currency: string): string {
  const [whole = '0', cents = '00'] = amount.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ',');
  return `${currency === 'NGN' ? '₦' : `${currency} `}${grouped}${cents === '00' ? '' : `.${cents}`}`;
}

/** "850000.00" as 85000000 kobo, so amounts add up exactly. */
export function kobo(amount: string): bigint {
  const [whole = '0', cents = ''] = amount.replace('-', '').split('.');
  const value = BigInt(whole) * 100n + BigInt(cents.padEnd(2, '0'));
  return amount.startsWith('-') ? -value : value;
}
export function fromKobo(value: bigint): string {
  const size = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${size / 100n}.${String(size % 100n).padStart(2, '0')}`;
}

/** What an agent can still spend today: the daily or monthly budget, whichever runs out first. */
export function spendable(limits: { daily_budget_left: string; monthly_budget_left: string }): bigint {
  const day = kobo(limits.daily_budget_left);
  const month = kobo(limits.monthly_budget_left);
  const least = day < month ? day : month;
  return least > 0n ? least : 0n;
}

/** What an owner types, such as "₦1,000,000", as the plain amount the API expects. */
export function cleanAmount(input: unknown): string {
  return String(input ?? '').replace(/[₦,\s]/g, '');
}

export const isAmount = (value: string) => /^\d{1,12}(\.\d{1,2})?$/.test(value);

const DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
export const when = (iso: string) => DATE.format(new Date(iso));

const lagos = (locale: string, options: Intl.DateTimeFormatOptions = {}) =>
  new Intl.DateTimeFormat(locale, { timeZone: 'Africa/Lagos', ...options });
const DAY_KEY = lagos('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
const DAY_NAME = lagos('en-GB', { weekday: 'short' });
const DAY_FULL = lagos('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });

/** Naira paid on each of the last seven Lagos days, oldest first. Today is last. */
export function paidByDay(
  payments: { status: string; currency: string; amount: string; created_at: string }[], now = Date.now(),
) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(now - (6 - i) * 86_400_000); // Lagos has no clock changes
    return { key: DAY_KEY.format(date), name: i === 6 ? 'Today' : DAY_NAME.format(date), full: DAY_FULL.format(date), total: 0n, count: 0 };
  });
  for (const p of payments) {
    if (p.status !== 'succeeded' || p.currency !== 'NGN') continue;
    const key = DAY_KEY.format(new Date(p.created_at));
    const day = days.find((d) => d.key === key);
    if (!day) continue;
    day.total += kobo(p.amount);
    day.count += 1;
  }
  return days;
}

export function minutesLeft(iso: string, now = Date.now()): string {
  const minutes = Math.ceil((new Date(iso).getTime() - now) / 60_000);
  if (minutes <= 0) return 'Expired';
  return minutes === 1 ? '1 minute left' : `${minutes} minutes left`;
}

/** Share of the budget already used, from 0 to 100. */
export function percentUsed(budget: string, left: string): number {
  const total = Number(budget);
  if (!(total > 0)) return 100;
  return Math.min(100, Math.max(0, ((total - Number(left)) / total) * 100));
}

type Tone = 'good' | 'wait' | 'bad' | 'plain';
const STATUS: Record<string, [label: string, tone: Tone]> = {
  held: ['Waiting for you', 'wait'],
  approved: ['Sending', 'plain'],
  processing: ['Sent', 'plain'],
  succeeded: ['Paid', 'good'],
  denied: ['Denied', 'bad'],
  failed: ['Failed', 'bad'],
  reversed: ['Money returned', 'bad'],
  cancelled: ['Cancelled by agent', 'plain'],
  active: ['Active', 'good'],
  paused: ['Paused', 'wait'],
  revoked: ['Revoked', 'bad'],
};
export const status = (value: string): [string, Tone] => STATUS[value] ?? [value, 'plain'];

const ACTIONS: Record<string, string> = {
  'agent.created': 'Agent created',
  'agent.status_changed': 'Agent status changed',
  'policy.set': 'Limits changed',
  'payee.added': 'Payee added',
  'payee.allowlist_changed': 'Payee permission changed',
  'payee.provider_changed': 'Payee moved to another provider',
  'payee.requested': 'Agent suggested a payee',
  'payee.request_accepted': 'Suggested payee accepted',
  'payee.request_refused': 'Suggested payee refused',
  'payment.cancelled': 'Agent cancelled a payment',
  'payment.requested': 'Payment requested',
  'approval.approved': 'Approval given',
  'approval.denied': 'Approval refused',
  'approval.expired': 'Approval expired',
  'approval.notify_failed': 'Could not notify the owner',
  'payout.sent': 'Payout sent',
  'payout.response': 'Payment provider replied',
  // From before there was more than one provider. The log cannot be rewritten.
  'kora.payout_sent': 'Payout sent',
  'kora.payout_response': 'Payment provider replied',
  'payment.succeeded': 'Payment confirmed',
  'payment.failed': 'Payment failed',
  'payment.late_success': 'Payment confirmed late',
  'payment.reversed': 'Money returned',
  'payment.conflict': 'Payment provider disagreed with our record',
  'balance.checked': 'Balance checked',
  'account.looked_up': 'Account name looked up',
};
export const action = (value: string) => ACTIONS[value] ?? value;

const POSTINGS: Record<string, string> = {
  reserve: 'Set aside',
  settle: 'Paid',
  release: 'Returned to budget',
  late_settle: 'Paid (confirmed late)',
  reverse: 'Money returned',
};
export const posting = (value: string) => POSTINGS[value] ?? value;
