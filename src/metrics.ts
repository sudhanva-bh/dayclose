import { postTotal, shiftDay, slots } from './model.ts'
import type { Post } from './model.ts'

export function periodStats(posts: Post[], today: string, days: number) {
  const start = shiftDay(today, 1 - days)
  const previousStart = shiftDay(start, -days)
  const current = posts.filter(post => post.day >= start && post.day <= today)
  const previous = posts.filter(post => post.day >= previousStart && post.day < start)
  const byDay = new Map(current.map(post => [post.day, postTotal(post)]))
  const total = current.reduce((sum, post) => sum + postTotal(post), 0)
  const average = current.length ? Math.round(total / current.length) : null
  const previousAverage = previous.length ? Math.round(previous.reduce((sum, post) => sum + postTotal(post), 0) / previous.length) : null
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
