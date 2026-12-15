import type { Mode, PaymentProvider } from './types';

/** The providers this wallet can use. The first is the default. */
export class Providers {
  readonly all: readonly PaymentProvider[];
  readonly default: PaymentProvider;

  constructor(...all: PaymentProvider[]) {
    const [first] = all;
    if (!first) throw new Error('Set up at least one payment provider.');
    if (new Set(all.map((p) => p.id)).size !== all.length) throw new Error('Each payment provider can be set up only once.');
    if (all.some((p) => p.mode !== first.mode)) throw new Error('Test and live payment providers cannot be mixed.');
    this.all = all;
    this.default = first;
  }

  get mode(): Mode {
    return this.default.mode;
  }

  find(id: string): PaymentProvider | undefined {
    return this.all.find((p) => p.id === id);
  }
}
