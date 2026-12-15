/** An O in a fila: the oga, the boss the agent has to ask. */
export function Logo({ className = 'size-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <circle cx="24" cy="30" r="12" fill="none" stroke="currentColor" strokeWidth="7" />
      <path fill="#ffc61a" d="M9.5 21.5C9 12 13 5.5 20 4.5c7-1 10 2.5 15 2 6-.6 9.5 4 8.5 8.5-.8 3.6-3.5 5-6 5.5C29 15.5 18 16 9.5 21.5Z" />
      <path fill="none" stroke="#ffc61a" strokeWidth="3.5" strokeLinecap="round" d="M8 25.5C16 18.5 30 17 40 23" />
    </svg>
  );
}
