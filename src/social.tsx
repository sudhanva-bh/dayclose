import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useReturnLink } from './navigation'
import { BarChart3, Bell, Trophy } from 'lucide-react'
import { api, message } from './api'
import { durationLabel, formatDay } from './model'
import type { BadgeRule, Group, WeeklyRecap } from './model'
import { Notice, SectionTitle } from './ui'

export function useSocial<T>(load: () => Promise<T>, interval = 0) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let active = true
    let running = false
    setData(undefined)
    setError('')
    async function fetchData() {
      if (running) return
      running = true
      try {
        const result = await load()
        if (active) { setData(result); setError('') }
      } catch (error) {
        if (active) { setData(undefined); setError(message(error)) }
      } finally {
        running = false
      }
    }
    void fetchData()
    const revalidate = () => { if (!document.hidden) void fetchData() }
    const timer = interval ? window.setInterval(revalidate, interval) : undefined
    window.addEventListener('focus', revalidate)
    document.addEventListener('visibilitychange', revalidate)
    return () => {
      active = false
      if (timer !== undefined) window.clearInterval(timer)
      window.removeEventListener('focus', revalidate)
      document.removeEventListener('visibilitychange', revalidate)
    }
  }, [load, version, interval])
  return { data, error, reload: () => setVersion(value => value + 1) }
}

export function GroupBadges({ group, userId }: { group: Group; userId: string }) {
  const load = useCallback(() => api.groupBadges(group.id), [group.id])
  const { data, error, reload } = useSocial<BadgeRule[]>(load)
  const [title, setTitle] = useState('')
  const [days, setDays] = useState('3')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  return <section className="panel social-panel">
    <SectionTitle title="Group badges"><span className="spread-icon"><Trophy size={17} /></span></SectionTitle>
    <p className="helper">Members earn these badges by sharing on-time check-ins on consecutive days in this group.</p>
    {error && <Notice error>{error}</Notice>}
    <ul className="achievement-list">{data?.map(rule => <li key={rule.id}><Trophy size={16} /><strong>{rule.title}</strong><small>{rule.streak_days} days</small></li>)}</ul>
    {group.owner_id === userId && <form className="social-form" onSubmit={async event => {
      event.preventDefault()
      setBusy(true)
      setStatus('')
      try {
        await api.createGroupBadge(group.id, title, Number(days))
        setTitle('')
        reload()
      } catch (error) { setStatus(message(error)) }
      finally { setBusy(false) }
    }}>
      <label className="field">Badge name<input required maxLength={40} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label className="field">Consecutive check-ins<input required type="number" min={2} max={90} value={days} onChange={event => setDays(event.target.value)} /></label>
      <button className="button secondary" disabled={busy || !title.trim()}>Create badge</button>
      {status && <Notice error>{status}</Notice>}
    </form>}
  </section>
}

export function RecapSummary({ recap }: { recap: WeeklyRecap }) {
  const delta = recap.average === null || recap.previous_average === null ? null : recap.average - recap.previous_average
  return <div className="recap-summary">
    <p className="tag quiet"><BarChart3 size={14} /> Week of {formatDay(recap.week_start, { month: 'short', day: 'numeric', year: 'numeric' })}</p>
    <div><strong>{recap.days}/7 check-ins</strong><small>{recap.previous_days}/7 the previous week</small></div>
    <div><strong>{recap.average === null ? '—' : durationLabel(recap.average)}</strong><small>Average per posted day</small></div>
    {delta !== null && <p>{delta === 0 ? 'Same daily average as the previous week'
      : `${durationLabel(Math.abs(delta))} ${delta < 0 ? 'less' : 'more'} per posted day than the previous week`}</p>}
  </div>
}

export function PokeNote({ day, targetId, name, viewer, groupId }: {
  day: string; targetId: string; name: string; viewer: string; groupId: string
}) {
  const forYou = targetId === viewer
  const checkin = useReturnLink(`/check-in?day=${day}&group=${groupId}`)
  return <div className="chat-event"><Bell size={16} /><div>
    <strong>{forYou ? 'Check-in requested from you' : `Check-in requested from ${name}`}</strong>
    <p className="muted">{formatDay(day)}</p>
    {forYou && <Link className="text-link" to={checkin}>Share check-in</Link>}
  </div></div>
}
