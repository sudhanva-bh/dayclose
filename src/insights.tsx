import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { withReturn } from './navigation'
import { Award, CalendarDays, ChevronLeft, ChevronRight, Flame, LockKeyhole, Sparkles, Trophy, Zap } from 'lucide-react'
import { calendarDays, checkinProgress, periodStats, shiftMonth } from './metrics'
import { durationLabel, formatDay, postTotal, slotLabels } from './model'
import type { Post } from './model'
import { DeviceIcon, Empty, SectionTitle } from './ui'

const weekdayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const habitLegend = [['empty', 'No check-in'], ['saved', 'Saved late'], ['on-time', 'On time']]
const timeLegend = [['empty', 'No check-in'], ['low', 'Under 2h'], ['moderate', '2–4h'], ['high', '4–8h'], ['highest', '8h+']]

export function Heatmap({ posts, today, autoSync = false }: { posts: Post[]; today: string; autoSync?: boolean }) {
  const thisMonth = today.slice(0, 7) + '-01'
  const [search, setSearch] = useSearchParams()
  const location = useLocation()
  const selectedMonth = search.get('month')
  const month = selectedMonth && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(selectedMonth)
    && selectedMonth >= '0001-01-01' && selectedMonth <= thisMonth ? selectedMonth : thisMonth
  const mode = search.get('metric') === 'time' ? 'time' : 'habit'
  function updateView(key: string, value: string) {
    setSearch(current => {
      const next = new URLSearchParams(current)
      next.set(key, value)
      return next
    }, { replace: true, state: location.state })
  }
  const postByDay = new Map(posts.map(post => [post.day, post]))
  const days = calendarDays(month)
  const recorded = days.filter(day => day && postByDay.has(day)).length
  const available = days.filter(day => day && day <= today).length
  const ignoreTiming = autoSync || posts.some(post => post.checkin_timing === 'not_applicable')
  const legend = mode === 'time' ? timeLegend : ignoreTiming ? [['empty', 'No check-in'], ['on-time', 'Checked in']] : habitLegend

  return <section className="panel heatmap-panel" id="activity-heatmap">
    <SectionTitle title="Activity heatmap"><span className="spread-icon"><CalendarDays size={18} /></span></SectionTitle>
    <div className="heatmap-toolbar">
      <div className="heatmap-month">
        <button className="icon-button" aria-label="Previous month" disabled={month <= '0001-01-01'}
          onClick={() => updateView('month', shiftMonth(month, -1))}><ChevronLeft size={16} /></button>
        <strong>{formatDay(month, { month: 'long', year: 'numeric' })}</strong>
        <button className="icon-button" aria-label="Next month" disabled={month >= thisMonth}
          onClick={() => updateView('month', shiftMonth(month, 1))}><ChevronRight size={16} /></button>
      </div>
      <div className="segmented" role="group" aria-label="Heatmap metric">
        <button aria-pressed={mode === 'habit'} onClick={() => updateView('metric', 'habit')}>Check-ins</button>
        <button aria-pressed={mode === 'time'} onClick={() => updateView('metric', 'time')}>Screen time</button>
      </div>
    </div>
    <div className="heatmap-grid">
      {weekdayLabels.map(day => <span className="heatmap-weekday" key={day}>{day}</span>)}
      {days.map((day, index) => {
        if (!day) return <span key={`pad-${index}`} />
        if (day > today) return <span className="heatmap-day heatmap-future" key={day} aria-label={`${formatDay(day)}, upcoming`}>{Number(day.slice(-2))}</span>
        const post = postByDay.get(day)
        const total = post ? postTotal(post) : 0
        const label = post ? mode === 'habit' ? ignoreTiming ? 'Checked in' : post.qualifies ? 'On time' : 'Saved late'
          : post.entries.length ? durationLabel(total) : 'No visible device total' : 'No check-in'
        const shade = !post || (mode === 'time' && !post.entries.length) ? 'empty' : mode === 'habit' ? ignoreTiming || post.qualifies ? 'on-time' : 'saved'
          : total < 120 ? 'low' : total < 240 ? 'moderate' : total < 480 ? 'high' : 'highest'
        return <Link key={day} className={`heatmap-day shade-${shade} ${day === today ? 'heatmap-today' : ''}`}
          to={withReturn(`/check-in?day=${day}`, location.pathname + location.search + '#activity-heatmap')} title={`${formatDay(day)} · ${label}`}
          aria-label={`${formatDay(day)}, ${label}`} aria-current={day === today ? 'date' : undefined}>{Number(day.slice(-2))}</Link>
      })}
    </div>
    <div className="heatmap-footer">
      <strong>{recorded} / {available} days checked in</strong>
      <ul className="heatmap-legend" aria-label="Heatmap legend">{legend.map(([shade, label]) =>
        <li key={shade}><span className={`shade-${shade}`} />{label}</li>)}</ul>
    </div>
  </section>
}

export function ProgressCard({ posts, longest }: { posts: Post[]; longest: number }) {
  const { xp, level, inLevel } = checkinProgress(posts)
  const milestones = [
    { title: 'First check-in', reached: posts.length >= 1, icon: Sparkles },
    { title: '3-day streak', reached: longest >= 3, icon: Flame },
    { title: '7-day streak', reached: longest >= 7, icon: Zap },
    { title: '30 check-ins', reached: posts.length >= 30, icon: Trophy },
  ]
  return <section className="panel progress-panel">
    <SectionTitle title="Your progress"><span className="spread-icon"><Award size={18} /></span></SectionTitle>
    <div className="level-heading"><strong>Level {level}</strong><span>{xp} total XP</span></div>
    <progress className="level-progress" max={100} value={inLevel} aria-label="XP toward next level" />
    <p className="helper"><Zap size={14} /> {100 - inLevel} XP to level {level + 1}. Earn 10 per check-in and 5 extra for being on time.</p>
    <ul className="milestone-list">{milestones.map(({ title, reached, icon: Icon }) =>
      <li key={title} className={reached ? 'unlocked' : ''}>
        <span className="milestone-icon"><Icon size={17} /></span><strong>{title}</strong>
        {reached ? <small>Earned</small> : <LockKeyhole size={13} aria-label="Locked" />}
      </li>)}</ul>
  </section>
}

export function DeviceBreakdown({ posts, today }: { posts: Post[]; today: string }) {
  const stats = periodStats(posts, today, 7)
  return <section className="panel device-chart-panel">
    <SectionTitle title="Time by device"><span className="tag quiet">Last 7 days</span></SectionTitle>
    {stats.average === null ? <Empty>No screenshot-based device totals this week.</Empty> : <>
      <div className="device-chart-total"><strong>{durationLabel(stats.total)}</strong><span className="muted">Summed device time</span></div>
      {stats.total > 0 && <div className="device-chart-bar" aria-hidden="true">{stats.byDevice.filter(device => device.minutes > 0).map(device =>
        <span key={device.slot} className={`device-color-${device.slot}`} style={{ width: `${device.minutes / stats.total * 100}%` }} />)}</div>}
      <ul className="device-chart-legend">{stats.byDevice.map(device => <li key={device.slot}>
        <span className={`device-chart-dot device-color-${device.slot}`} /><DeviceIcon slot={device.slot} size={16} />
        <span>{slotLabels[device.slot]}</span><strong>{durationLabel(device.minutes)}</strong>
      </li>)}</ul>
    </>}
  </section>
}
