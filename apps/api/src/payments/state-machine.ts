export type IntentStatus = 'requested' | 'held' | 'approved' | 'denied' | 'processing' | 'succeeded' | 'failed'
  | 'cancelled';

const NEXT: Record<IntentStatus, readonly IntentStatus[]> = {
  requested: ['held', 'approved', 'denied'],
  held: ['approved', 'denied', 'cancelled'],
  approved: ['processing', 'failed'],
  processing: ['succeeded', 'failed'],
  // Kora may report success after we gave up on a payout. The money moved, so count it.
  failed: ['succeeded'],
  denied: [],
  succeeded: [],
  cancelled: [],
};

export function canMove(from: IntentStatus, to: IntentStatus): boolean {
  return NEXT[from].includes(to);
}
