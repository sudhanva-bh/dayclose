import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useReturnLink, withReturn } from './navigation'
import { ArrowDownRight, ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight, Flame, Image, Laptop, Leaf, Moon, Plus, Smartphone, Sparkles, Tablet, X } from 'lucide-react'
import { api, message } from './api'
import { periodStats } from './metrics'
import { durationLabel, formatDay, postTotal, shiftDay, slotLabels } from './model'
import type { Appearance, Post, Slot } from './model'

export const DeviceIcon = ({ slot, size = 21 }: { slot: Slot; size?: number }) => {
  const Icon = { phone: Smartphone, tab: Tablet, laptop: Laptop }[slot]
  return <Icon size={size} />
}

export function PageHeading({ eyebrow, title, children, action }: {
  eyebrow?: string; title: string; children?: ReactNode; action?: ReactNode
}) {
  return <header className="page-heading">
    <div>
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h1>{title}</h1>
      {children && <p className="muted page-description">{children}</p>}
    </div>
    {action}
  </header>
}

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <p className={`notice${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}>{children}</p>
}

export function Empty({ children, href, label }: { children: ReactNode; href?: string; label?: string }) {
  return <div className="empty">{children}{href && <Link className="text-link" to={href}>{label} <ArrowRight size={15} /></Link>}</div>
}

export function SectionTitle({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="section-title"><h2>{title}</h2>{children}</div>
}

export function ActionDialog({ title, onClose, busy = false, className, children }: {
  title: string; onClose: () => void; busy?: boolean; className?: string; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog className={className ? `action-dialog ${className}` : 'action-dialog'} ref={dialog} aria-labelledby={titleId} onClose={onClose}
    onCancel={event => { if (busy) event.preventDefault() }}>
    <header><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" disabled={busy}
      aria-label="Close dialog" onClick={() => dialog.current?.close()}><X size={18} /></button></header>
    {children}
  </dialog>
}

export function Avatar({ name, size = 'normal', appearance }: { name: string; size?: 'normal' | 'large'; appearance?: Appearance }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase()).join('')
  const path = appearance?.avatar_path
  const [loaded, setLoaded] = useState<{ path: string; url: string }>()
  useEffect(() => {
    if (!path) return
    let active = true
    let url: string | undefined
    api.downloadAvatar(path).then(blob => {
      if (!active) return
      url = URL.createObjectURL(blob)
      setLoaded({ path, url })
    }).catch(() => { if (active) setLoaded(undefined) })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [path])
  const icons = { leaf: Leaf, moon: Moon, spark: Sparkles, flame: Flame }
  const style = appearance?.avatar_style ?? 'initials'
  const Icon = style === 'initials' ? undefined : icons[style]
  return <span className={`avatar ${size} avatar-${style}`} aria-hidden="true">
    {path && loaded?.path === path ? <img src={loaded.url} alt="" /> : Icon ? <Icon size={size === 'large' ? 22 : 17} /> : initials}
  </span>
}

export function DayControl({ value, max, change }: { value: string; max: string; change: (next: string) => void }) {
  return <div className="day-control">
    <button type="button" className="icon-button" aria-label="Previous day" disabled={value <= '0001-01-01'}
      onClick={() => change(shiftDay(value, -1))}><ChevronLeft size={17} /></button>
    <label className="day-input"><CalendarDays size={16} /><input aria-label="Reporting date" type="date" required value={value} min="0001-01-01" max={max}
      onChange={event => { if (event.target.validity.valid) change(event.target.value) }} /></label>
    <button type="button" className="icon-button" aria-label="Next day" disabled={value >= max}
      onClick={() => change(shiftDay(value, 1))}><ChevronRight size={17} /></button>
  </div>
}

export function WeekChart({ posts, today }: { posts: Post[]; today: string }) {
  const [params, setParams] = useSearchParams()
  const { pathname, search, state } = useLocation()
  const range = params.get('range') === '30' ? 30 : 7
  function setRange(days: number) {
    const next = new URLSearchParams(params)
    next.set('range', String(days))
    setParams(next, { replace: true, state })
  }
  const { series, average, change, count } = periodStats(posts, today, range)
  const values = series.flatMap(day => day.minutes === null ? [] : [day.minutes])
  const max = Math.max(60, ...values)
  return <section className="panel week-panel" id="screen-time-trend">
    <SectionTitle title="Screen time trend"><div className="segmented" role="group" aria-label="Screen time range">
      <button aria-pressed={range === 7} onClick={() => setRange(7)}>7 days</button>
      <button aria-pressed={range === 30} onClick={() => setRange(30)}>30 days</button>
    </div></SectionTitle>
    <div className="week-summary">
      <span className="spread-icon"><ArrowDownRight size={19} /></span>
      <div><strong>{average === null ? '—' : durationLabel(average)}</strong><small>Average per posted day</small></div>
      {change !== null && <span className="tag quiet trend-change">{change > 0 ? '+' : ''}{change}% vs previous {range} days</span>}
    </div>
    <div className={`week-bars ${range === 30 ? 'month-bars' : ''}`} aria-label={`Screen time over the last ${range} days`}>
      {series.map(({ day, minutes }, index) => <Link className="bar-column" key={day}
        to={withReturn(`/check-in?day=${day}`, pathname + search + '#screen-time-trend')}
        title={`${formatDay(day)} · ${minutes === null ? 'No check-in' : durationLabel(minutes)}`}
        aria-label={`${formatDay(day)}, ${minutes === null ? 'no check-in' : durationLabel(minutes)}`}>
        <div className="bar-track">{minutes !== null && <div className={`bar-fill ${day === today ? 'latest' : ''}`}
          style={{ height: `${Math.max(5, minutes / max * 100)}%` }} />}</div>
        {range === 7 && <span>{formatDay(day, { weekday: 'short' })}</span>}
        {range === 30 && index % 5 === 0 && <span className="month-axis-label">{Number(day.slice(-2))}</span>}
      </Link>)}
    </div>
    <p className="chart-caption">{count} of {range} days recorded · Summed device time</p>
  </section>
}

export function Screenshot({ path, label, inline = false }: { path: string; label: string; inline?: boolean }) {
  const [open, setOpen] = useState(false)
  const [src, setSrc] = useState<string>()
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open && !inline) return
    let active = true
    let url: string | undefined
    api.download(path).then(blob => {
      if (!active) return
      url = URL.createObjectURL(blob)
      setSrc(url)
    }).catch(error => { if (active) setError(message(error)) })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [path, open, inline])

  useEffect(() => {
    if (!open) return
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [open])

  if (inline) return src ? <img className="inline-image" src={src} alt={label} /> : <span className="muted">{error || 'Loading preview…'}</span>
  return <>
    <button className="text-link" onClick={() => { setSrc(undefined); setError(''); setOpen(true) }}><Image size={16} /> Screenshot</button>
    {open && <div className="modal-backdrop" onClick={() => setOpen(false)}>
      <section className="modal" role="dialog" aria-modal="true" aria-label={label} onClick={event => event.stopPropagation()}>
        <header><h2>{label}</h2><button className="icon-button" autoFocus aria-label="Close screenshot" onClick={() => setOpen(false)}><X size={22} /></button></header>
        {error ? <Notice error>{error}</Notice> : src ? <img src={src} alt={label} /> : <Notice>Loading screenshot…</Notice>}
      </section>
    </div>}
  </>
}

export function PostCard({ post, own = false }: { post: Post; own?: boolean }) {
  const { pathname, search } = useLocation()
  const origin = pathname + search + (pathname === '/profile' ? `#checkin-${post.id}` : '')
  return <article className="panel post-card">
    <header className="post-head">
      <div className="person"><Avatar name={post.author} /><div><strong>{post.author}</strong><small>{formatDay(post.day, { month: 'short', day: 'numeric', year: 'numeric' })}</small></div></div>
      <div className="post-total"><strong>{post.entries.length ? durationLabel(postTotal(post)) : '—'}</strong><small>Summed device time</small></div>
    </header>
    <CheckinDevices entries={post.entries} />
    {own && <footer className="post-footer">
      <span className="tag quiet">{post.qualifies && post.checkin_timing !== 'not_applicable' ? <><Flame size={14} /> Streak counted</> : <><Check size={14} /> Saved in history</>}</span>
      <Link className="text-link" to={withReturn(`/check-in?day=${post.day}`, origin)}>View check-in <ArrowRight size={15} /></Link>
    </footer>}
  </article>
}

export function CheckinDevices({ entries }: { entries: Post['entries'] }) {
  if (!entries.length) return <p className="muted">No device details to display.</p>
  return <ul className="device-list">{entries.map(entry => <li key={entry.slot}>
      <span className="device-symbol"><DeviceIcon slot={entry.slot} size={17} /></span>
      <div className="device-description"><strong>{entry.device_name}</strong><small>{slotLabels[entry.slot]}</small></div>
      <strong>{durationLabel(entry.minutes)}</strong>
      <Screenshot key={entry.object_key} path={entry.object_key} label={`${entry.device_name} screen time`} />
  </li>)}</ul>
}

export function CheckinButton({ day, children = 'Check in' }: { day: string; children?: ReactNode }) {
  const checkin = useReturnLink(`/check-in?day=${day}`)
  return <Link className="button primary" to={checkin}><Plus size={18} />{children}</Link>
}
