import type { Mode } from '@/lib/api';

const TEXT = {
  live: ['Live', 'Real money. What you approve here is paid for real.'],
  test: ['Test', 'No real money moves here.'],
  unknown: ['Mode unknown', 'Purseline is not answering. Treat this as live until it does.'],
} as const;

/** On every page, and worded as well as coloured, so test and live can never be mistaken for each other. */
export function ModeBar({ mode }: { mode: Mode | undefined }) {
  const [label, text] = TEXT[mode ?? 'unknown'];
  return (
    <p className={`sticky top-0 z-10 px-4 py-2 text-center text-sm ${mode === 'test' ? 'bg-track text-ink' : 'bg-live text-white'}`}>
      <strong className="font-bold">{label}.</strong> {text}
    </p>
  );
}
