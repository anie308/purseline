import { describe, expect, it } from 'vitest';
import { Providers, toMajor, toMinor, type Mode, type PaymentProvider } from '../src/index';

describe('money', () => {
  it.each([[0, 0n], [150.99, 15_099n], ['100.00', 10_000n], [0.1, 10n], ['1.5', 150n]])('%s', (major, minor) => {
    expect(toMinor(major)).toBe(minor);
  });
  it.each(['1.234', '-1', 'abc', '', null, undefined, NaN])('rejects %s', (bad) => {
    expect(() => toMinor(bad)).toThrow(RangeError);
  });
  it('round-trips', () => expect(toMinor(toMajor(123_456_789n))).toBe(123_456_789n));
});

describe('the list of providers', () => {
  const fake = (id: string, mode: Mode = 'test') => ({ id, mode }) as PaymentProvider;

  it('uses the first as the default', () => {
    const providers = new Providers(fake('a'), fake('b'));
    expect(providers.default.id).toBe('a');
    expect(providers.find('b')?.id).toBe('b');
    expect(providers.find('c')).toBeUndefined();
  });
  it.each([
    ['none', [], 'at least one'],
    ['the same one twice', [fake('a'), fake('a')], 'only once'],
    ['test and live together', [fake('a'), fake('b', 'live')], 'cannot be mixed'],
  ])('refuses %s', (_name, all, message) => expect(() => new Providers(...all)).toThrow(message));
});
