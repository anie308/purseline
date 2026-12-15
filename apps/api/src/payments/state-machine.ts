export type IntentStatus = 'requested' | 'held' | 'approved' | 'denied' | 'processing' | 'succeeded' | 'failed'
  | 'cancelled' | 'reversed';

const NEXT: Record<IntentStatus, readonly IntentStatus[]> = {
  requested: ['held', 'approved', 'denied'],
  held: ['approved', 'denied', 'cancelled'],
  approved: ['processing', 'failed'],
  processing: ['succeeded', 'failed', 'reversed'],
  // The provider may report success after we gave up on a payout. The money moved, so count it.
  failed: ['succeeded'],
  denied: [],
  // The money can come back after it was paid.
  succeeded: ['reversed'],
  reversed: [],
  cancelled: [],
};

export function canMove(from: IntentStatus, to: IntentStatus): boolean {
  return NEXT[from].includes(to);
}
