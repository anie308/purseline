/** Amounts in main units, such as naira, with two decimals. Inside, we use whole minor units, such as kobo. */
export function toMajor(minor: bigint): number {
  if (minor < 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('amount out of range');
  return Number(minor) / 100;
}

/** Takes a string or a number, because providers and agents send both. */
export function toMinor(major: unknown): bigint {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(major));
  if ((typeof major !== 'string' && typeof major !== 'number') || !match) {
    throw new RangeError(`not a money amount: ${String(major)}`);
  }
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}
