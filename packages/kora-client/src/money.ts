/** Kora uses major units with two decimals; we use integer minor units. */
export function toMajor(minor: bigint): number {
  if (minor < 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('amount out of range');
  return Number(minor) / 100;
}

/** Kora sends amounts as strings in some responses and numbers in others. */
export function toMinor(major: unknown): bigint {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(major));
  if ((typeof major !== 'string' && typeof major !== 'number') || !match) {
    throw new RangeError(`not a money amount: ${String(major)}`);
  }
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}
