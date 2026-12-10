import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Plus, Shield, Target } from 'lucide-react'
import { api, message } from './api'
import { durationLabel, formatDay, shiftDay } from './model'
import type { Challenge, ChallengeInput, Group, GroupChallenge, GroupChallengeMode } from './model'
import { useSocial } from './social'
import { Empty, Notice, PageHeading, SectionTitle } from './ui'

const presets = [
  { title: 'Five-hour week', cap: 300, days: 7 },
  { title: 'Three-hour day', cap: 180, days: 1 },
  { title: 'Two-day reset', cap: 240, days: 2 },
  { title: 'Three-day reset', cap: 240, days: 3 },
  { title: 'Four-hour week', cap: 240, days: 7 },
  { title: 'Two-week steady streak', cap: 300, days: 14 },
]

function challengeDays(start: string, end: string) {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1
}

function dateRange(start: string, end: string) {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
  return start === end ? formatDay(start, options) : `${formatDay(start, options)} – ${formatDay(end, options)}`
}

function ChallengeProgress({ item, today }: { item: Challenge | GroupChallenge; today: string }) {
  const days = challengeDays(item.start_day, item.end_day)
  const status = item.status === 'active' ? item.start_day > today ? 'Upcoming' : 'In progress'
    : { completed: 'Completed', missed: 'Cap exceeded', incomplete: 'Ended incomplete' }[item.status]
  return <article className="challenge-entry">
    <div className="challenge-entry-heading"><strong>{item.title}</strong>
      <span className={`tag ${item.status === 'completed' ? 'complete' : 'quiet'}`}>{status}</span></div>
    <p className="muted">{dateRange(item.start_day,item.end_day)} · Under {durationLabel(item.daily_cap)}
      {'mode' in item ? item.mode === 'combined' ? ' combined per day' : ' per member per day' : ' per day'}</p>
    {'participant_count' in item && <p className="helper">{item.participant_count} members · Shared check-ins count</p>}
    {item.description && <p className="challenge-instructions">{item.description}</p>}
    <div className="challenge-progress"><progress max={days} value={item.days_met} aria-label={`${item.title} days within the cap`} />
      <small>{item.days_met}/{days} days within the cap · {item.days_logged} recorded</small></div>
  </article>
}

function ChallengeBuilder({ today, initial, group, memberCount = 0, onCreated }: {
  today: string; initial?: typeof presets[number]; group?: Group; memberCount?: number; onCreated: () => void
}) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [description, setDescription] = useState('')
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState(shiftDay(today, (initial?.days ?? 1) - 1))
  const [cap, setCap] = useState(String(initial?.cap ?? 300))
  const [mode, setMode] = useState<GroupChallengeMode>('combined')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const latest = shiftDay(today, 365)
  const endLimit = [shiftDay(start, 30), latest].sort()[0]
  const capLimit = 4320 * (group && mode === 'combined' ? Math.max(1, memberCount) : 1)
  return <form className="social-form" onSubmit={async event => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const input: ChallengeInput = { title, description, start, end, cap: Number(cap) }
      if (group) await api.createGroupChallenge(group.id, mode, input)
      else await api.createPersonalChallenge(input)
      setStatus(group ? 'Group challenge created.' : 'Personal challenge created.')
      onCreated()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }}>
    <label className="field social-form-wide">Challenge title<input required maxLength={60} value={title} onChange={event => setTitle(event.target.value)} /></label>
    <label className="field social-form-wide">Instructions<textarea maxLength={400} rows={2} value={description}
      placeholder="Optional details" onChange={event => setDescription(event.target.value)} /></label>
    <label className="field">Start date<input type="date" required min={today} max={latest} value={start} onChange={event => {
      const next = event.target.value
      if (!next) return
      setStart(next)
      setEnd([shiftDay(next, Math.max(0, challengeDays(start, end) - 1)), latest].sort()[0])
    }} /></label>
    <label className="field">End date<input type="date" required min={start} max={endLimit} value={end}
      onChange={event => { if (event.target.value) setEnd(event.target.value) }} /></label>
    {group && <label className="field">Group rule<select value={mode} onChange={event => setMode(event.target.value as GroupChallengeMode)}>
      <option value="combined">Combined daily screen time</option><option value="per_member">Each member’s daily screen time</option>
    </select></label>}
    <label className="field">Daily cap (minutes)<input type="number" required min={1} max={capLimit} value={cap}
      onChange={event => setCap(event.target.value)} /></label>
    <p className="helper social-form-wide"><Shield size={15} /> {group
      ? 'Every current member is included. Each person’s check-in must be shared with this group. Stay below the cap on every day.'
      : 'This challenge is private. Save a check-in below the cap on every day.'} The cutoff is 1:00 a.m. after the last date in your timezone.</p>
    <button type="submit" className="button primary" disabled={busy || !title.trim()}>{busy ? 'Saving…' : 'Create challenge'}</button>
    {error && <Notice error>{error}</Notice>}
    {status && <Notice>{status}</Notice>}
  </form>
}

export function ChallengesPage({ today }: { today: string }) {
  const builder = useRef<HTMLElement>(null)
  const { data, error, reload } = useSocial(api.personalChallenges, 12_000)
  const [preset, setPreset] = useState<typeof presets[number]>()
  const [draftKey, setDraftKey] = useState(0)
  const [showFinished, setShowFinished] = useState(false)
  const items = data?.filter(item => (item.status !== 'active') === showFinished)

  function choose(next?: typeof presets[number]) {
    setPreset(next)
    setDraftKey(key => key + 1)
    builder.current?.scrollIntoView({ block: 'start' })
  }

  return <>
    <PageHeading title="Challenges" action={<button type="button" className="button primary" onClick={() => choose()}><Plus size={18} /> Custom challenge</button>}>
      Set a private screen-time challenge for yourself.
    </PageHeading>
    <section className="challenge-presets" aria-labelledby="preset-title">
      <h2 id="preset-title">Challenge presets</h2>
      <div className="preset-grid">{presets.map(item => <button type="button" className="panel preset-card"
        key={item.title} onClick={() => choose(item)}>
        <span className="spread-icon"><Target size={18} /></span>
        <span><strong>{item.title}</strong><small>Under {durationLabel(item.cap)}/day · {item.days} {item.days === 1 ? 'day' : 'days'}</small></span>
        <ArrowRight size={16} />
      </button>)}</div>
    </section>
    <div className="challenge-workspace">
      <section className="panel social-panel" id="builder" ref={builder}>
        <SectionTitle title="Personal challenge builder" />
        <ChallengeBuilder key={draftKey} today={today} initial={preset} onCreated={() => { setShowFinished(false); reload() }} />
      </section>
      <section className="panel social-panel">
        <SectionTitle title="Your personal challenges" />
        <div className="segmented" role="group" aria-label="Challenge status">
          <button type="button" aria-pressed={!showFinished} onClick={() => setShowFinished(false)}>Active & upcoming</button>
          <button type="button" aria-pressed={showFinished} onClick={() => setShowFinished(true)}>Finished</button>
        </div>
        {error ? <Notice error>{error}</Notice> : !items ? <Notice>Loading challenges…</Notice> :
          items.length ? <div className="challenge-list">{items.map(item => <ChallengeProgress key={item.id} item={item} today={today} />)}</div>
            : <Empty>No {showFinished ? 'finished' : 'active or upcoming'} personal challenges.</Empty>}
      </section>
    </div>
  </>
}

export function ChallengeSummary({ today }: { today: string }) {
  const { data, error } = useSocial(api.personalChallenges, 12_000)
  const active = data?.filter(item => item.status === 'active' && item.start_day <= today && Date.parse(item.deadline) > Date.now()) ?? []
  return <section className="panel social-panel">
    <SectionTitle title="Ongoing challenges"><Link className="text-link" to="/challenges">View challenges <ArrowRight size={15} /></Link></SectionTitle>
    {error ? <Notice error>{error}</Notice> : !data ? <Notice>Loading challenges…</Notice> :
      active.length ? <ul className="challenge-summary-list">{active.slice(0, 3).map(item =>
        <li key={item.id}><Link to="/challenges"><strong>{item.title}</strong>
          <small>{item.days_met}/{challengeDays(item.start_day,item.end_day)} days within the cap</small></Link></li>)}</ul>
        : <p className="muted">No ongoing personal challenges.</p>}
  </section>
}

export function GroupChallenges({ group, today, memberCount }: { group: Group; today: string; memberCount: number }) {
  const load = useCallback(() => api.groupChallenges(group.id), [group.id])
  const { data, error, reload } = useSocial(load, 12_000)
  const [open, setOpen] = useState(false)
  return <section className="panel social-panel">
    <SectionTitle title="Group challenges"><button className="button secondary" disabled={memberCount < 2}
      aria-expanded={open} onClick={() => setOpen(value => !value)}><Plus size={17} /> New group challenge</button></SectionTitle>
    {open && <ChallengeBuilder group={group} today={today} memberCount={memberCount} onCreated={reload} />}
    {error ? <Notice error>{error}</Notice> : !data ? <Notice>Loading group challenges…</Notice> :
      data.length ? <div className="challenge-list">{data.map(item => <ChallengeProgress key={item.id} item={item} today={today} />)}</div> :
        <Empty>{memberCount < 2 ? 'Invite another member to start a group challenge.' : 'Set a combined daily cap or a cap each member needs to meet.'}</Empty>}
  </section>
}
