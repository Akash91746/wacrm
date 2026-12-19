/** Remaining service window, measured from the customer's last WhatsApp message. */
export function replyWindowRemaining(lastInboundAt: string | null, now: number): number {
  if (!lastInboundAt) return 0
  const elapsed = now - Date.parse(lastInboundAt)
  if (!Number.isFinite(elapsed) || elapsed < 0) return 0
  return Math.max(0, 24 * 60 * 60 * 1000 - elapsed)
}
