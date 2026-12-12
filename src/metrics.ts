import { postTotal, shiftDay, slots } from './model.ts'
import type { DeviceTotal, DeviceTotals, Entry, Post } from './model.ts'

export function periodStats(posts: Post[], today: string, days: number) {
  const start = shiftDay(today, 1 - days)
  const previousStart = shiftDay(start, -days)
  const current = posts.filter(post => post.day >= start && post.day <= today)
  const previous = posts.filter(post => post.day >= previousStart && post.day < start)
  const byDay = new Map(current.filter(post => post.entries.length).map(post => [post.day, postTotal(post)]))
  const previousTotals = previous.filter(post => post.entries.length).map(postTotal)
  const total = [...byDay.values()].reduce((sum, minutes) => sum + minutes, 0)
  const average = byDay.size ? Math.round(total / byDay.size) : null
  const previousAverage = previousTotals.length
    ? Math.round(previousTotals.reduce((sum, minutes) => sum + minutes, 0) / previousTotals.length) : null
  const change = average !== null && previousAverage ? Math.round((average - previousAverage) / previousAverage * 100) : null
  const series = Array.from({ length: days }, (_, index) => {
    const day = shiftDay(start, index)
    return { day, minutes: byDay.get(day) ?? null }
  })
  const byDevice = slots.map(slot => ({
    slot, minutes: current.reduce((sum, post) => sum + (post.entries.find(entry => entry.slot === slot)?.minutes ?? 0), 0),
  }))
  return { series, average, change, count: current.length, total, byDevice }
}

export function checkinProgress(posts: Pick<Post, 'qualifies'>[]) {
  const xp = posts.reduce((sum, post) => sum + (post.qualifies ? 15 : 10), 0)
  return { xp, level: Math.floor(xp / 100) + 1, inLevel: xp % 100 }
}

export function shiftMonth(month: string, offset: number) {
  const date = new Date(month + 'T12:00:00Z')
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 10)
}

export function calendarDays(month: string) {
  const weekday = new Date(month + 'T12:00:00Z').getUTCDay()
  const trailing = (weekday + 6) % 7
  const days = Number(shiftDay(shiftMonth(month, 1), -1).slice(-2))
  return Array.from({ length: Math.ceil((trailing + days) / 7) * 7 }, (_, index) => {
    const offset = index - trailing
    return offset >= 0 && offset < days ? shiftDay(month, offset) : null
  })
}

export function deviceReading(saved: Entry | undefined, synced: DeviceTotal | undefined, preferSync: boolean) {
  if (synced?.minutes != null && (preferSync || !saved)) {
    return { minutes: synced.minutes, source: 'sync' as const, final: synced.is_final === true, estimated: synced.estimated === true }
  }
  if (saved) return { minutes: saved.minutes, source: 'check-in' as const, final: true, estimated: false }
  return null
}

export function screenTimeSummary(post: Post | undefined, totals: DeviceTotals | undefined, preferSync: boolean) {
  const readings = slots.flatMap(slot => {
    const entry = deviceReading(post?.entries.find(item => item.slot === slot), totals?.[slot], preferSync)
    return entry ? [entry] : []
  })
  const hasSync = readings.some(entry => entry.source === 'sync')
  const hasCheckIn = readings.some(entry => entry.source === 'check-in')
  const minutes = readings.length ? readings.reduce((sum, entry) => sum + entry.minutes, 0) : null
  const source = hasSync && hasCheckIn ? 'Android sync and saved check-in'
    : hasSync ? 'Synced from Android' : hasCheckIn ? 'Saved check-in' : 'No screen time recorded'
  const status = [source, readings.some(entry => !entry.final) && 'So far', readings.some(entry => entry.estimated) && 'Estimated']
  return { minutes, label: status.filter(Boolean).join(' · ') }
}
