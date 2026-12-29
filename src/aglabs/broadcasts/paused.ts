// AG LABS: a queued campaign that someone paused. The status column has no
// such value: it stays "sending", out of the queue, with its last send time.
export function isPausedBroadcast(b: { status: string; aglabs_queued?: boolean; aglabs_next_send_at?: string | null }): boolean {
  return b.status === 'sending' && b.aglabs_queued === false && !!b.aglabs_next_send_at;
}
