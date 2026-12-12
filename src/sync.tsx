import { useCallback } from 'react'
import { Link } from 'react-router-dom'
import { Cloud } from 'lucide-react'
import { api } from './api'
import { durationLabel, formatDay, postTotal, shiftDay, slots } from './model'
import type { DeviceTotals, Devices, Post } from './model'
import { useSocial } from './social'
import { DeviceIcon, Notice, SectionTitle } from './ui'
import { withReturn } from './navigation'

export function useDeviceTotals(day: string) {
  const load = useCallback(() => api.deviceScreenTime(day), [day])
  return useSocial(load, 20_000)
}

export function DeviceUsage({ devices, totals, post, error }: { devices: Devices; totals?: DeviceTotals; post?: Post; error?: string }) {
  return <section className="panel device-usage">
    <SectionTitle title="Screen time by device" />
    {error && <Notice error>{error}</Notice>}
    <ul className="device-list">{slots.filter(slot => devices[slot] || post?.entries.some(entry => entry.slot === slot)).map(slot => {
      const saved = post?.entries.find(entry => entry.slot === slot)
      const connected = totals?.[slot]?.connected
      return <li key={slot}>
        <span className="spread-icon"><DeviceIcon slot={slot} size={19} /></span>
        <span><strong>{saved?.device_name ?? devices[slot]}</strong>
          {connected && <small className="muted">Connected to Android sync</small>}</span>
        <strong>{saved ? durationLabel(saved.minutes) : '—'}</strong>
        {connected && <Cloud size={18} aria-hidden />}
      </li>
    })}</ul>
  </section>
}

export function SelectedTrend({ posts, day, today, origin }: {
  posts: Post[]; day: string; today: string; origin: string
}) {
  const series = Array.from({ length: 7 }, (_, index) => {
    const date = shiftDay(day, index - 6)
    const post = posts.find(post => post.day === date)
    return { date, minutes: post ? postTotal(post) : null }
  })
  const max = Math.max(60, ...series.map(entry => entry.minutes ?? 0))
  return <div className="selected-trend">
    <h3>Seven-day trend</h3>
    <div className="week-bars">{series.map(({ date, minutes }) => <Link className="bar-column" key={date}
      to={withReturn(`/check-in?day=${date}`, origin)}
      aria-label={`${formatDay(date)}, ${minutes == null ? 'no total' : durationLabel(minutes)}`}
      title={`${formatDay(date)} · ${minutes == null ? 'No total' : durationLabel(minutes)}`}>
      <div className="bar-track">{minutes != null && <div className={`bar-fill ${date === day ? 'latest' : ''}`}
        style={{ height: `${Math.max(4, minutes / max * 100)}%` }} />}</div>
      <span>{formatDay(date, { weekday: 'short' })}{date === today && <span className="sr-only">, today</span>}</span>
    </Link>)}</div>
  </div>
}
