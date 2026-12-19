import type { WaitWindow } from '@/types'

export const LEGACY_CONDITION_TIMEZONE = 'UTC'

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

function clockFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
}

export function minutesInTimeZone(now: Date, timeZone: string): number {
  const parts = clockFormatter(timeZone).formatToParts(now)
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0)
  return hour * 60 + minute
}

function parseClock(s: string): number {
  const [h, m] = s.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

export function isWithinTimeWindow(
  window: string | undefined,
  now: Date,
  timeZone: string | undefined,
): boolean {
  const [from, to] = (window ?? '').split('-')
  if (!from || !to) return false
  const zone = timeZone ?? LEGACY_CONDITION_TIMEZONE
  if (!isValidTimeZone(zone)) return false
  const mins = minutesInTimeZone(now, zone)
  const f = parseClock(from)
  const t = parseClock(to)
  return f <= t ? mins >= f && mins < t : mins >= f || mins < t
}

const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/

export function validWaitWindow(value: unknown): value is WaitWindow {
  if (!value || typeof value !== 'object') return false
  const { start, end, timezone } = value as Partial<WaitWindow>
  return typeof start === 'string' && clockPattern.test(start) &&
    typeof end === 'string' && clockPattern.test(end) && start !== end &&
    typeof timezone === 'string' && isValidTimeZone(timezone)
}

export function nextWaitOpening(due: Date, window?: WaitWindow): Date {
  if (window === undefined) return due
  if (!validWaitWindow(window)) throw new Error('Invalid wait window')
  const { start, end, timezone } = window
  const clock = clockFormatter(timezone)
  // Walk real minutes so skipped and repeated local hours work across DST.
  // Keep the exact due time when it already falls inside the window.
  const minute = 60_000
  const firstMinute = Math.floor(due.getTime() / minute)
  for (let offset = 0; offset <= 3 * 24 * 60; offset++) {
    const candidate = offset === 0 ? due : new Date((firstMinute + offset) * minute)
    const local = clock.format(candidate)
    const open = start < end ? local >= start && local < end : local >= start || local < end
    if (open) return candidate
  }
  throw new Error('No opening found for wait window')
}

export function browserTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return isValidTimeZone(zone) ? zone : LEGACY_CONDITION_TIMEZONE
  } catch {
    return LEGACY_CONDITION_TIMEZONE
  }
}

export function listTimeZones(current?: string): string[] {
  const supported =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  const zones = new Set<string>([LEGACY_CONDITION_TIMEZONE, ...supported])
  if (current && isValidTimeZone(current)) zones.add(current)
  return [...zones]
}

export function withConditionTimezone(
  stepConfig: Record<string, unknown>,
  timeZone: string,
): Record<string, unknown> {
  if (stepConfig.subject !== 'time_of_day' || stepConfig.timezone) return stepConfig
  return { ...stepConfig, timezone: timeZone }
}

export function editConditionConfig(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  timeZone: string,
): Record<string, unknown> {
  return withConditionTimezone({ ...current, ...patch }, timeZone)
}
