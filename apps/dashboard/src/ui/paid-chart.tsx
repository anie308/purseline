'use client';

import { useState } from 'react';

export interface Column {
  name: string;
  full: string;
  amount: string;
  payments: string;
  /** Percent of the tallest day. */
  height: number;
}

/** One column per day. Hover, focus or tap a day to read it. */
export function PaidChart({ columns, summary }: { columns: Column[]; summary: string }) {
  const [on, setOn] = useState<number>();
  const shown = on === undefined ? undefined : columns[on];
  return (
    <div>
      <p className="text-muted min-h-5 text-sm">{shown ? `${shown.full}: ${shown.amount}, ${shown.payments}` : summary}</p>
      <div className="border-line mt-4 grid h-36 grid-cols-7 border-b" onPointerLeave={() => setOn(undefined)}>
        {columns.map((c, i) => (
          <button
            key={c.full} type="button" aria-label={`${c.full}: ${c.amount}, ${c.payments}`}
            className="flex h-full cursor-default items-end justify-center"
            onPointerEnter={() => setOn(i)} onFocus={() => setOn(i)} onBlur={() => setOn(undefined)} onClick={() => setOn(i)}
          >
            <span
              className={`bg-goes w-6 rounded-t ${on === undefined || on === i ? '' : 'opacity-45'}`}
              style={{ height: c.height > 0 ? `max(${c.height}%, 4px)` : 0 }}
            />
          </button>
        ))}
      </div>
      <div className="text-muted mt-2 grid grid-cols-7 text-center text-xs" aria-hidden="true">
        {columns.map((c) => <span key={c.full}>{c.name}</span>)}
      </div>
    </div>
  );
}
