import { expect, it } from 'vitest';
import { cleanAmount, fromKobo, isAmount, kobo, minutesLeft, money, paidByDay, percentUsed, spendable, when } from '../src/lib/format';

it.each([
  ['0.00', '₦0'], ['999.00', '₦999'], ['1000.00', '₦1,000'], ['850000.50', '₦850,000.50'],
  ['999999999999.99', '₦999,999,999,999.99'],
])('shows %s as %s', (amount, shown) => expect(money(amount, 'NGN')).toBe(shown));

it('never shows another currency as naira', () => expect(money('1500.00', 'KES')).toBe('KES 1,500'));

it.each([['₦1,000,000', '1000000'], [' 500 000.50 ', '500000.50'], [null, '']])('reads %s as %s', (typed, amount) =>
  expect(cleanAmount(typed)).toBe(amount));

it.each(['', 'lots', '-5', '1.234', '1e6', '1.000.000'])('refuses "%s" as an amount', (typed) =>
  expect(isAmount(cleanAmount(typed))).toBe(false));

it('shows Lagos time', () => expect(when('2026-12-10T23:30:00Z')).toContain('11 Dec'));

it('counts down an approval', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  expect(minutesLeft('2026-12-11T12:15:00Z', now)).toBe('15 minutes left');
  expect(minutesLeft('2026-12-11T12:00:30Z', now)).toBe('1 minute left');
  expect(minutesLeft('2026-12-11T11:59:00Z', now)).toBe('Expired');
});

it('keeps the budget meter between empty and full', () => {
  expect(percentUsed('2000.00', '500.00')).toBe(75);
  expect(percentUsed('0.00', '0.00')).toBe(100);
  expect(percentUsed('100.00', '-50.00')).toBe(100); // the owner lowered the budget below what was spent
});

it.each(['0.00', '850000.50', '-20.05', '999999999999.99'])('reads and writes %s without losing a kobo', (amount) =>
  expect(fromKobo(kobo(amount))).toBe(amount));

it.each([['500.00', '9000.00', 50_000n], ['500.00', '20.00', 2_000n], ['-5.00', '20.00', 0n]])(
  'with %s left today and %s left this month, counts the smaller one',
  (daily_budget_left, monthly_budget_left, left) => expect(spendable({ daily_budget_left, monthly_budget_left })).toBe(left));

it('adds up paid naira by Lagos day and ignores everything else', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const paid = { status: 'succeeded', currency: 'NGN', amount: '100.50', created_at: '2026-12-11T08:00:00Z' };
  const days = paidByDay([
    paid, paid,
    { ...paid, created_at: '2026-12-10T23:30:00Z' }, // already the 11th in Lagos
    { ...paid, created_at: '2026-12-05T10:00:00Z' },
    { ...paid, created_at: '2026-12-04T10:00:00Z' }, // too old
    { ...paid, status: 'denied' }, { ...paid, currency: 'KES' },
  ], now);
  expect(days).toHaveLength(7);
  expect(days[6]).toMatchObject({ name: 'Today', total: 30_150n, count: 3 });
  expect(days[0]).toMatchObject({ total: 10_050n, count: 1 });
  expect(days.reduce((n, d) => n + d.count, 0)).toBe(4);
});
