import { useCallback } from 'react'
import { Link } from 'react-router-dom'
import { BriefcaseBusiness, Cloud } from 'lucide-react'
import { api } from './api'
import { deviceReading, screenTimeSummary } from './metrics'
import { durationLabel, formatDay, shiftDay, slots } from './model'
import type { DeviceTotal, DeviceTotals, DeviceWeekTotals, Devices, Post } from './model'
import { useSocial } from './social'
import { DeviceIcon, Notice, SectionTitle } from './ui'
import { withReturn } from './navigation'

export function useDeviceTotals(day: string) {
  const load = useCallback(() => api.deviceScreenTime(day), [day])
  return useSocial(load, 20_000)
}

export function useDeviceWeekTotals(weekEnd: string) {
  const load = useCallback(() => api.deviceScreenTimeWeek(weekEnd), [weekEnd])
  return useSocial(load, 20_000)
}

export function syncStatusLabel(entry: DeviceTotal | undefined) {
  if (entry?.productivity_pending) return 'Waiting for productivity settings to sync'
  if (entry?.minutes == null) return null
  return `${entry.is_final ? 'Synced total' : 'Synced so far'}${entry.estimated ? ' · Estimated' : ''}`
}

export function DeviceUsage({ devices, totals, post, error, preferSync }: {
  devices: Devices; totals?: DeviceTotals; post?: Post; error?: string; preferSync: boolean
}) {
  const productivity = slots.reduce((sum, slot) => sum + (totals?.[slot]?.productivity_minutes ?? 0), 0)
  return <section className="panel device-usage">
    <SectionTitle title="Screen time by device" />
    {error && <Notice error>{error}</Notice>}
    <ul className="device-list">{slots.filter(slot => devices[slot] || post?.entries.some(entry => entry.slot === slot)).map(slot => {
      const saved = post?.entries.find(entry => entry.slot === slot)
      const synced = totals?.[slot]
      const connected = Boolean(synced?.connected)
      const reading = deviceReading(saved, synced, preferSync)
      const stateLabel = reading?.source === 'check-in' ? 'Saved check-in' : syncStatusLabel(synced)
      return <li key={slot}>
        <span className="spread-icon"><DeviceIcon slot={slot} size={19} /></span>
        <span><strong>{saved?.device_name ?? devices[slot]}</strong>
          {stateLabel && <small className="muted">{stateLabel}</small>}
          {connected && <small className="muted">Connected to Android sync</small>}</span>
        <strong>{reading ? durationLabel(reading.minutes) : '—'}</strong>
        {connected && <Cloud size={18} aria-hidden />}
      </li>
    })}
      {productivity > 0 && <li>
        <span className="spread-icon"><BriefcaseBusiness size={19} /></span>
        <span><strong>Productivity</strong><small className="muted">Excluded from screen time</small></span>
        <strong>{durationLabel(productivity)}</strong>
      </li>}
    </ul>
  </section>
}

export function SelectedTrend({ posts, weekTotals, day, today, origin }: {
  posts: Post[]; weekTotals?: DeviceWeekTotals; day: string; today: string; origin: string
}) {
  const series = Array.from({ length: 7 }, (_, index) => {
    const date = shiftDay(day, index - 6)
    const post = posts.find(post => post.day === date)
    return { date, ...screenTimeSummary(post, weekTotals?.[date], date === today) }
  })
  const max = Math.max(60, ...series.map(entry => entry.minutes ?? 0))
  return <div className="selected-trend">
    <h3>Seven-day trend</h3>
    <div className="week-bars">{series.map(({ date, minutes, label }) => <Link className="bar-column" key={date}
      to={withReturn(`/check-in?day=${date}`, origin)}
      aria-label={`${formatDay(date)}, ${minutes == null ? 'no total' : durationLabel(minutes)}`}
      title={`${formatDay(date)} · ${minutes == null ? 'No total' : `${durationLabel(minutes)} (${label})`}`}>
      <div className="bar-track">{minutes != null && <div className={`bar-fill ${date === day ? 'latest' : ''}`}
        style={{ height: `${Math.max(4, minutes / max * 100)}%` }} />}</div>
      <span>{formatDay(date, { weekday: 'short' })}{date === today && <span className="sr-only">, today</span>}</span>
    </Link>)}</div>
  </div>
}
