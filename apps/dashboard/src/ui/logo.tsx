/** A P drawn as one strap, looped around a coin. */
export function Logo({ className = 'size-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path d="M10 42.5V18.3a14 14 0 1 1 14 14" fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
      <circle cx="24" cy="18.3" r="5.5" fill="#ffc61a" />
    </svg>
  );
}
