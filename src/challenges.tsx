import { useCallback, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, Flame, Hourglass, Plus, Shield, Sprout, Sunrise, Target } from 'lucide-react'
import { api, message } from './api'
import { durationLabel, formatDay, shiftDay } from './model'
import type { Challenge, ChallengeDetails, ChallengeInput, Group, GroupChallenge, GroupChallengeMode } from './model'
import { useSocial } from './social'
import { ActionDialog, Empty, Notice, PageHeading, SectionTitle } from './ui'
import { returnDestination, withReturn } from './navigation'

const presets = [
  { slug: 'five-hour-week', title: 'Five-hour week', description: 'Spend a week with a five-hour daily cap. Check your usage in the afternoon so you can adjust before the day ends.', cap: 300, days: 7, grace: 0, icon: CalendarDays, tone: 'sage' },
  { slug: 'three-hour-day', title: 'Three-hour day', description: 'Try a three-hour cap for one day. Choose a part of your usual routine to spend away from screens.', cap: 180, days: 1, grace: 0, icon: Hourglass, tone: 'ochre' },
  { slug: 'two-day-reset', title: 'Two-day reset', description: 'Spend two days with a four-hour daily cap. Pick one screen-free activity to do on both days.', cap: 240, days: 2, grace: 0, icon: Sunrise, tone: 'peach' },
  { slug: 'three-day-reset', title: 'Three-day reset', description: 'Keep a four-hour cap for three days. Notice which apps take up most of your time and pick one to check less often.', cap: 240, days: 3, grace: 0, icon: Sprout, tone: 'sage' },
  { slug: 'four-hour-week', title: 'Four-hour week', description: 'Keep your daily total to four hours for a full week. Plan for the days when you normally spend the most time on screens.', cap: 240, days: 7, grace: 0, icon: CalendarCheck, tone: 'blue' },
  { slug: 'two-week-steady-streak', title: 'Two-week steady streak', description: 'Practice a five-hour daily cap for two weeks. Use the calendar to spot patterns, then adjust your routine for the second week.', cap: 300, days: 14, grace: 3, icon: Flame, tone: 'peach' },
  { slug: 'four-week-reset', title: 'Four-week reset', description: 'Try a four-hour daily cap for four weeks. Review each week and choose one change to make the next week easier.', cap: 240, days: 28, grace: 3, icon: CalendarDays, tone: 'sage' },
  { slug: '60-day-screen-balance', title: '60-day screen balance', description: 'Build a routine you can keep for two months. Aim for four hours or less each day and review your calendar after busy weeks.', cap: 240, days: 60, grace: 10, icon: Sprout, tone: 'blue' },
  { slug: '90-day-focus', title: '90-day focus', description: 'Aim for three hours or less each day for 90 days. Choose a regular time to check in and review what helped at the end of each month.', cap: 180, days: 90, grace: 10, icon: Target, tone: 'ochre' },
]

function challengePath(id: string, group?: string) {
  return group ? `/groups/${group}/challenges/${id}` : `/challenges/${id}`
}

function useChallengeLink() {
  const location = useLocation()
  return (id: string, group?: string) => withReturn(challengePath(id, group), location.pathname + location.search + location.hash)
}

function challengeDays(start: string, end: string) {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1
}

function dateRange(start: string, end: string) {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
  return start === end ? formatDay(start, options) : `${formatDay(start, options)} – ${formatDay(end, options)}`
}

function ChallengeProgress({ item, today, detail }: { item: Challenge | GroupChallenge; today: string; detail?: string }) {
  const days = challengeDays(item.start_day, item.end_day)
  const status = item.status === 'active' ? item.start_day > (item.report_today ?? today) ? 'Upcoming' : 'In progress'
    : { completed: 'Completed', missed: 'Cap exceeded', incomplete: 'Ended incomplete' }[item.status]
  return <article className="challenge-entry">
    <div className="challenge-entry-heading"><strong>{detail ? <Link to={detail}>{item.title}</Link> : item.title}</strong>
      <span className={`tag ${item.status === 'completed' ? 'complete' : 'quiet'}`}>{status}</span></div>
    <p className="muted">{dateRange(item.start_day,item.end_day)} · {item.flexible_rules ? 'At most' : 'Under'} {durationLabel(item.daily_cap)}
      {'mode' in item ? item.mode === 'combined' ? ' combined per day' : ' per member per day' : ' per day'}</p>
    {'participant_count' in item && <p className="helper">{item.participant_count} members · Shared check-ins count</p>}
    {item.description && <p className="challenge-instructions">{item.description}</p>}
    <div className="challenge-progress"><progress max={days} value={item.days_met} aria-label={`${item.title} days within the cap`} />
      <small>{item.days_met}/{days} days within the cap · {item.days_logged} recorded
        {item.days_over !== undefined && ` · ${item.days_over} over cap · ${Math.max(0, item.grace_days - item.days_over)} grace left`}</small></div>
  </article>
}

function ChallengeBuilder({ today, group, memberCount = 0, onCreated, onClose }: {
  today: string; group?: Group; memberCount?: number; onCreated: (id: string) => void; onClose?: () => void
}) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState(today)
  const [cap, setCap] = useState('300')
  const [grace, setGrace] = useState('0')
  const [mode, setMode] = useState<GroupChallengeMode>('combined')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ key: string; id: string }>(null)
  const latest = shiftDay(today, 365)
  const endLimit = shiftDay(start, 179)
  const days = start && end && end >= start ? challengeDays(start, end) : 1
  const graceLimit = days >= 7 ? Math.min(30, days - 1) : 0
  const capLimit = 4320 * (group && mode === 'combined' ? Math.max(1, memberCount) : 1)
  const form = <form className="social-form" onSubmit={async event => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const graceValue = graceLimit === 0 ? 0 : Math.min(Math.max(0, Number(grace) || 0), graceLimit)
      const input: ChallengeInput = { title: title.trim(), description, start, end, cap: Number(cap), grace: graceValue }
      const key = JSON.stringify([input, mode, group?.id])
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() }
      const id = group ? await api.startGroupChallenge(attempt.current.id, group.id, mode, input)
        : await api.startPersonalChallenge(attempt.current.id, input)
      onCreated(id)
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
      setEnd(shiftDay(next, Math.min(179, Math.max(0, days - 1))))
    }} /></label>
    <label className="field">End date<input type="date" required min={start} max={endLimit} value={end}
      onChange={event => { if (event.target.value) setEnd(event.target.value) }} /></label>
    {group && <label className="field">Group rule<select value={mode} onChange={event => setMode(event.target.value as GroupChallengeMode)}>
      <option value="combined">Combined daily screen time</option><option value="per_member">Each member’s daily screen time</option>
    </select></label>}
    <label className="field">Daily cap (minutes)<input type="number" required min={1} max={capLimit} value={cap}
      onChange={event => setCap(event.target.value)} /></label>
    <label className="field">Grace days<input type="number" required min={0} max={graceLimit} disabled={graceLimit === 0}
      value={graceLimit === 0 ? '0' : grace} onChange={event => setGrace(event.target.value)} /></label>
    <p className="helper social-form-wide"><Shield size={15} /> {group
      ? 'Every current member is included. Each person’s check-in must be shared with this group.'
      : 'Saved check-ins count first, followed by finalized device totals.'} Each day needs a total. A day over the cap uses one grace day.</p>
    <button type="submit" className="button primary" disabled={busy || !title.trim()}>{busy ? 'Saving…' : 'Create challenge'}</button>
    {error && <Notice error>{error}</Notice>}
  </form>
  return onClose ? <ActionDialog title={group ? 'New group challenge' : 'New personal challenge'} busy={busy} onClose={onClose} className="challenge-dialog">
    {form}
  </ActionDialog> : form
}

export function ChallengesPage({ today }: { today: string }) {
  const { data, error } = useSocial(api.personalChallenges, 12_000)
  const [draft, setDraft] = useState(false)
  const navigate = useNavigate()
  const detail = useChallengeLink()
  const [showFinished, setShowFinished] = useState(false)
  const items = data?.filter(item => (item.status !== 'active') === showFinished)

  return <>
    <PageHeading title="Challenges" action={<button type="button" className="button primary" aria-haspopup="dialog"
      onClick={() => setDraft(true)}><Plus size={18} /> Custom challenge</button>}>
      Set a private screen-time challenge for yourself.
    </PageHeading>
    <PresetGrid />
    <section className="personal-challenges">
      <SectionTitle title="Your challenges">
        <div className="segmented" role="group" aria-label="Challenge status">
          <button type="button" aria-pressed={!showFinished} onClick={() => setShowFinished(false)}>Active & upcoming</button>
          <button type="button" aria-pressed={showFinished} onClick={() => setShowFinished(true)}>Finished</button>
        </div>
      </SectionTitle>
      {error ? <Notice error>{error}</Notice> : !items ? <Notice>Loading challenges…</Notice> :
        items.length ? <div className="challenge-list">{items.map(item => <ChallengeProgress key={item.id} item={item} today={today} detail={detail(item.id)} />)}</div>
          : <Empty>No {showFinished ? 'finished' : 'active or upcoming'} challenges.</Empty>}
    </section>
    {draft && <ChallengeBuilder today={today} onClose={() => setDraft(false)}
      onCreated={id => navigate(detail(id), { state: { created: true } })} />}
  </>
}

export function ChallengeSummary({ today }: { today: string }) {
  const detail = useChallengeLink()
  const { data, error } = useSocial(api.personalChallenges, 12_000)
  const active = data?.filter(item => item.status === 'active' && item.start_day <= (item.report_today ?? today) && Date.parse(item.deadline) > Date.now()) ?? []
  return <section className="panel social-panel">
    <SectionTitle title="Ongoing challenges"><Link className="text-link" to="/challenges">View challenges <ArrowRight size={15} /></Link></SectionTitle>
    {error ? <Notice error>{error}</Notice> : !data ? <Notice>Loading challenges…</Notice> :
      active.length ? <ul className="challenge-summary-list">{active.slice(0, 3).map(item =>
        <li key={item.id}><Link to={detail(item.id)}><strong>{item.title}</strong>
          <small>{item.days_met}/{challengeDays(item.start_day,item.end_day)} days within the cap</small></Link></li>)}</ul>
        : <p className="muted">No ongoing personal challenges.</p>}
  </section>
}

export function GroupChallenges({ group, today, memberCount }: { group: Group; today: string; memberCount: number }) {
  const load = useCallback(() => api.groupChallenges(group.id), [group.id])
  const { data, error } = useSocial(load, 12_000)
  const navigate = useNavigate()
  const detail = useChallengeLink()
  const [open, setOpen] = useState(false)
  const [finished, setFinished] = useState(false)
  const items = data?.filter(item => (item.status !== 'active') === finished)
  return <section className="panel social-panel">
    <SectionTitle title="Group challenges"><button className="button secondary" disabled={memberCount < 2}
      aria-expanded={open} onClick={() => setOpen(value => !value)}><Plus size={17} /> New group challenge</button></SectionTitle>
    {open && <ChallengeBuilder group={group} today={today} memberCount={memberCount}
      onClose={() => setOpen(false)} onCreated={id => navigate(detail(id, group.id), { state: { created: true } })} />}
    {memberCount >= 2 && <PresetGrid group={group.id} />}
    <div className="segmented" role="group" aria-label="Group challenge status">
      <button type="button" aria-pressed={!finished} onClick={() => setFinished(false)}>Active & upcoming</button>
      <button type="button" aria-pressed={finished} onClick={() => setFinished(true)}>Finished</button>
    </div>
    {error ? <Notice error>{error}</Notice> : !items ? <Notice>Loading group challenges…</Notice> :
      items.length ? <div className="challenge-list">{items.map(item => <ChallengeProgress key={item.id} item={item} today={today} detail={detail(item.id, group.id)} />)}</div> :
        <Empty>{memberCount < 2 ? 'Invite another member to start a group challenge.' : 'Set a combined daily cap or a cap each member needs to meet.'}</Empty>}
  </section>
}

function PresetGrid({ group }: { group?: string }) {
  const { pathname, search } = useLocation()
  const prefix = group ? `/groups/${group}/challenges/presets` : '/challenges/presets'
  return <section className="challenge-presets" aria-label="Challenge presets">
    <h2>Challenge presets</h2>
    <div className="preset-grid">{presets.map(item => <Link className="panel preset-card" key={item.slug}
      to={withReturn(`${prefix}/${item.slug}`, pathname + search)}>
      <span className="preset-card-top" aria-hidden="true">
        <span className={`preset-icon preset-icon-${item.tone}`}><item.icon size={27} strokeWidth={1.65} /></span>
        <ArrowRight className="preset-arrow" size={18} />
      </span>
      <span><strong>{item.title}</strong><small>{durationLabel(item.cap)}/day · {item.days} {item.days === 1 ? 'day' : 'days'}</small></span>
    </Link>)}</div>
  </section>
}

export function ChallengePresetPage({ today }: { today: string }) {
  const { slug, groupId } = useParams()
  const { search } = useLocation()
  const preset = presets.find(item => item.slug === slug)
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ id: string; start: string }>(null)
  const back = returnDestination(search) ?? challengeBack(groupId)
  if (!preset) return <Notice error>Preset not found.</Notice>
  const start = attempt.current?.start ?? today
  const end = shiftDay(start, preset.days - 1)
  return <>
    <Link className="text-link back-link" to={back.to}><ArrowLeft size={16} /> Back to {back.label}</Link>
    <PageHeading title={preset.title}>{preset.description}</PageHeading>
    <section className="panel challenge-detail">
      <SectionTitle title="Challenge rules" />
      <dl className="challenge-facts">
        <div><dt>Daily cap</dt><dd>{durationLabel(preset.cap)}{groupId ? ' per member' : ''}</dd></div>
        <div><dt>Duration</dt><dd>{preset.days} {preset.days === 1 ? 'day' : 'days'}</dd></div>
        <div><dt>Grace days</dt><dd>{preset.grace}</dd></div>
        <div><dt>Dates</dt><dd>{dateRange(start, end)}</dd></div>
      </dl>
      <button className="button primary" disabled={busy} onClick={async () => {
        setBusy(true)
        setError('')
        attempt.current ??= { id: crypto.randomUUID(), start }
        const input = { title: preset.title, description: preset.description, cap: preset.cap, start, end, grace: preset.grace }
        try {
          const id = groupId ? await api.startGroupChallenge(attempt.current.id, groupId, 'per_member', input)
            : await api.startPersonalChallenge(attempt.current.id, input)
          navigate(withReturn(challengePath(id, groupId), back.to), { replace: true, state: { created: true } })
        } catch (error) { setError(message(error)) }
        finally { setBusy(false) }
      }}>{busy ? 'Starting…' : 'Start today'} <ArrowRight size={17} /></button>
      {error && <Notice error>{error}</Notice>}
    </section>
  </>
}

function challengeBack(group?: string) {
  return group ? { to: `/groups?id=${encodeURIComponent(group)}&view=challenges`, label: 'group challenges' }
    : { to: '/challenges', label: 'Challenges' }
}

export function ChallengeDetailPage({ today, timezone }: { today: string; timezone: string }) {
  const { challengeId, groupId } = useParams()
  const { search, state } = useLocation()
  const load = useCallback(() => api.challengeDetails(challengeId!, groupId), [challengeId, groupId])
  const { data, error, reload } = useSocial(load, 12_000)
  const back = returnDestination(search) ?? challengeBack(groupId)
  return <>
    <Link className="text-link back-link" to={back.to}><ArrowLeft size={16} /> Back to {back.label}</Link>
    {error ? <Notice error>{error} <button className="text-link" onClick={reload}>Try again</button></Notice>
      : !data ? <Notice>Loading challenge…</Notice> : <>
        <PageHeading title={data.title} />
        {state?.created && <Notice>{groupId ? 'Group' : 'Personal'} challenge created.</Notice>}
        <ChallengeProgress item={data} today={today} />
        <ChallengeCalendar key={data.id} challenge={data} />
        <section className="panel challenge-detail">
          <SectionTitle title="Challenge rules" />
          <p>{data.flexible_rules
            ? data.grace_days > 0
              ? `A total equal to the cap counts as within it. You can go over the cap on up to ${data.grace_days} days. Every day still needs a total.`
              : 'A total equal to the cap counts as within it. Every day needs a total within the cap.'
            : 'Daily totals must be below the cap.'}</p>
          <p>{groupId ? 'Counts check-ins shared with this group by all starting participants.' : data.flexible_rules
            ? 'Counts saved check-ins first, then finalized private device totals.' : 'Counts saved check-ins.'}</p>
          <p>Check-in cutoff · <time dateTime={data.deadline}>{new Intl.DateTimeFormat(undefined, {
            timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
          }).format(new Date(data.deadline))}</time></p>
        </section>
      </>}
  </>
}

function ChallengeCalendar({ challenge }: { challenge: ChallengeDetails }) {
  const min = challenge.start_day.slice(0, 7) + '-01'
  const max = challenge.end_day.slice(0, 7) + '-01'
  const [month, setMonth] = useState(() => [min, challenge.report_today.slice(0, 7) + '-01', max].sort()[1])
  const [selected, setSelected] = useState('')
  const nextMonth = (offset: number) => {
    const date = new Date(month + 'T12:00:00Z')
    date.setUTCMonth(date.getUTCMonth() + offset)
    setMonth(date.toISOString().slice(0, 10))
    setSelected('')
  }
  const date = new Date(month + 'T12:00:00Z')
  const offset = (date.getUTCDay() + 6) % 7
  date.setUTCMonth(date.getUTCMonth() + 1, 0)
  const totals = new Map(challenge.days.map(day => [day.day, day]))
  function status(day: string) {
    const total = totals.get(day)
    return total ? { label: `${total.met ? 'Within cap' : 'Over cap'} · ${durationLabel(total.minutes)}`, shade: total.met ? 'on-time' : 'high' }
      : day > challenge.report_today ? { label: 'Upcoming', shade: 'future' }
        : { label: 'No total', shade: 'empty' }
  }
  return <section className="panel heatmap-panel challenge-detail">
    <SectionTitle title="Progress calendar" />
    <div className="heatmap-month">
      <button className="icon-button" aria-label="Previous month" disabled={month <= min} onClick={() => nextMonth(-1)}><ChevronLeft size={17} /></button>
      <strong>{formatDay(month, { month: 'long', year: 'numeric' })}</strong>
      <button className="icon-button" aria-label="Next month" disabled={month >= max} onClick={() => nextMonth(1)}><ChevronRight size={17} /></button>
    </div>
    <div className="heatmap-grid">
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => <span className="heatmap-weekday" key={day}>{day}</span>)}
      {Array.from({ length: offset + date.getUTCDate() }, (_, index) => {
        const number = index - offset + 1
        const day = shiftDay(month, number - 1)
        if (number < 1 || day < challenge.start_day || day > challenge.end_day) return <span key={index} />
        const { label, shade } = status(day)
        return <button className={`heatmap-day shade-${shade}${day === challenge.report_today ? ' heatmap-today' : ''}`} aria-pressed={selected === day}
          key={day} type="button" aria-label={`${formatDay(day)}, ${label}`} onClick={() => setSelected(day)}>{number}</button>
      })}
    </div>
    <ul className="heatmap-legend" aria-label="Challenge calendar legend">
      {[['on-time', 'Within cap'], ['high', 'Over cap'], ['empty', 'No total'], ['future', 'Upcoming']].map(([shade, label]) =>
        <li key={shade}><span className={`shade-${shade}`} />{label}</li>)}
    </ul>
    <p aria-live="polite">{selected ? `${formatDay(selected)} · ${status(selected).label}` : 'Select a date to see its result.'}</p>
  </section>
}
