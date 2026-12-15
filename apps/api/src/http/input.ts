import { toMinor } from '@agent-wallet/kora-client';
import { z } from 'zod';
import { UserError } from '../errors';

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value ?? {});
  if (!result.success) throw new UserError(z.prettifyError(result.error));
  return result.data;
}

/** Amounts cross the API in major units, like "320000.00", so nobody has to think in kobo. */
export const money = z.union([z.string(), z.number()]).transform((value, ctx) => {
  try {
    const minor = toMinor(value);
    if (minor <= BigInt(Number.MAX_SAFE_INTEGER)) return minor;
  } catch {
    // reported below
  }
  ctx.addIssue({ code: 'custom', message: 'must be an amount like "320000.00", with no commas or symbols' });
  return z.NEVER;
});

export const currency = z.string().regex(/^[A-Z]{3}$/, 'must be a code like NGN');
export const account = z.object({
  bank_code: z.string().regex(/^[0-9A-Za-z]{2,12}$/),
  account_number: z.string().regex(/^[0-9A-Za-z]{6,34}$/),
});

export function majorString(minor: bigint | string): string {
  const digits = BigInt(minor).toString().padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
