import { useCallback, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import type { ReactNode } from 'react'
import { BarChart3, ChevronLeft, ChevronRight, LockKeyhole, Settings, Target, Trophy } from 'lucide-react'
import { api, message } from './api'
import { ChallengeSummary } from './challenges'
import { avatarStyles, durationLabel, formatDay, shiftDay } from './model'
import type { Appearance, AvatarStyle, GoalKind, Group, Profile } from './model'
import { prepareScreenshot } from './ocr'
import { RecapSummary, useSocial } from './social'
import { Avatar, Empty, Notice, PageHeading, SectionTitle } from './ui'

const presets = [
  { title: 'Steady start', kind: 'days', target: 3 },
  { title: 'Five-day rhythm', kind: 'days', target: 5 },
  { title: 'Full week', kind: 'days', target: 7 },
  { title: 'Three-hour day', kind: 'minutes', target: 180 },
  { title: 'Two-hour day', kind: 'minutes', target: 120 },
] as const

function BadgeGallery({ userId, version = 0 }: { userId: string; version?: number }) {
  const load = useCallback(() => api.viewProfile(userId), [userId, version])
  const { data, error } = useSocial(load)
  return <section className="panel social-panel">
    <SectionTitle title="Achievements"><span className="spread-icon"><Trophy size={17} /></span></SectionTitle>
    {error ? <Notice error>{error}</Notice> : data?.badges.length ?
      <ul className="achievement-list">{data.badges.map(badge => <li key={badge.source + '|' + badge.title}>
        <Trophy size={17} /><strong>{badge.title}</strong><small>{badge.source}</small>
      </li>)}</ul> : <Empty>Earn badges through personal goals and group streaks.</Empty>}
  </section>
}

export function ProfileControls({ profile, userId, refresh }: { profile: Profile; userId: string; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [visible, setVisible] = useState(profile.profile_visible)
  const [avatar, setAvatar] = useState<AvatarStyle>(profile.avatar_style ?? 'initials')
  const [file, setFile] = useState<File>()
  const [keepPicture, setKeepPicture] = useState(Boolean(profile.avatar_path))
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  return <section className={open ? 'panel social-panel' : 'profile-controls'}>
    <div className="profile-identity">
      <button className="button secondary" aria-expanded={open} onClick={() => {
        setVisible(profile.profile_visible)
        setAvatar(profile.avatar_style ?? 'initials')
        setKeepPicture(Boolean(profile.avatar_path))
        setFile(undefined)
        setError('')
        setStatus('')
        setOpen(value => !value)
      }}>Customize profile</button>
    </div>
    {open && <form className="social-form" onSubmit={async event => {
      event.preventDefault()
      setBusy(true)
      setError('')
      let uploaded: string | undefined
      try {
        if (file) {
          const { blob } = await prepareScreenshot(file, 384)
          uploaded = `${userId}/${crypto.randomUUID()}.jpg`
          await api.uploadAvatar(uploaded, blob)
        }
        const old = await api.updateProfile(visible, avatar, uploaded ?? (keepPicture ? profile.avatar_path ?? null : null))
        uploaded = undefined
        if (old) void api.removeAvatar(old)
        await refresh()
        setStatus('Profile updated.')
        setOpen(false)
      } catch (error) {
        if (uploaded) void api.removeAvatar(uploaded)
        setError(message(error))
      } finally { setBusy(false) }
    }}>
      <label className="field">Default avatar<select value={avatar} onChange={event => {
        setAvatar(event.target.value as AvatarStyle)
        setKeepPicture(false)
        setFile(undefined)
      }}>{avatarStyles.map(style => <option key={style} value={style}>{style}</option>)}</select></label>
      <label className="field">Upload profile picture<input type="file" accept="image/png,image/jpeg"
        onChange={event => setFile(event.target.files?.[0])} /></label>
      {keepPicture && !file && <button className="text-link social-form-wide" type="button" onClick={() => setKeepPicture(false)}>Use default avatar instead</button>}
      <label className="checkbox-row social-form-wide"><input type="checkbox" checked={visible}
        onChange={event => setVisible(event.target.checked)} /> Allow signed-in members to view my profile</label>
      <p className="helper social-form-wide"><LockKeyhole size={15} /> A visible profile shows your picture, recent daily totals, and achievements. Screenshots are shared separately.</p>
      <button className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button>
      <Link to="/settings" className="text-link">Edit display name</Link>
      {error && <Notice error>{error}</Notice>}
    </form>}
    {status && <Notice>{status}</Notice>}
  </section>
}

function PersonalGoals({ today, onChange }: { today: string; onChange: () => void }) {
  const { data, error, reload } = useSocial(api.goals)
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<GoalKind>('days')
  const [target, setTarget] = useState('3')
  const [day, setDay] = useState(today)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  return <section className="panel social-panel">
    <SectionTitle title="Personal goals"><button className="button secondary" onClick={() => setOpen(value => !value)}><Target size={16} /> New goal</button></SectionTitle>
    {open && <form className="social-form" onSubmit={async event => {
      event.preventDefault()
      setBusy(true)
      setStatus('')
      try {
        await api.createGoal(title, kind, Number(target), day)
        setTitle('')
        setOpen(false)
        reload()
        onChange()
      } catch (error) { setStatus(message(error)) }
      finally { setBusy(false) }
    }}>
      <label className="field social-form-wide">Goal preset<select defaultValue="" onChange={event => {
        if (!event.target.value) return
        const preset = presets[Number(event.target.value)]
        setTitle(preset.title)
        setKind(preset.kind)
        setTarget(String(preset.target))
      }}><option value="">Build a custom goal</option>{presets.map((preset, index) => <option value={index} key={preset.title}>
        {preset.title} · {preset.kind === 'days' ? `${preset.target} of 7 check-ins` : `at most ${durationLabel(preset.target)}`}
      </option>)}</select></label>
      <label className="field">Goal name<input required maxLength={45} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label className="field">Goal type<select value={kind} onChange={event => {
        const kind = event.target.value as GoalKind
        setKind(kind)
        setTarget(kind === 'days' ? '3' : '180')
      }}><option value="days">Check-ins in 7 days</option><option value="minutes">Minutes on one day</option></select></label>
      <label className="field">Target<input type="number" required min={1} max={kind === 'days' ? 7 : 4320} value={target}
        onChange={event => setTarget(event.target.value)} /></label>
      <label className="field">Start date<input type="date" required min={today} value={day} onChange={event => setDay(event.target.value)} /></label>
      <button className="button primary" disabled={busy || !title.trim()}>Save goal</button>
      {status && <Notice error>{status}</Notice>}
    </form>}
    {error ? <Notice error>{error}</Notice> : data?.length ? <ul className="achievement-list">{data.map(goal => {
      const achieved = goal.progress !== null && (goal.kind === 'days' ? goal.progress >= goal.target : goal.progress <= goal.target)
      const end = goal.kind === 'days' ? shiftDay(goal.start_day, 6) : goal.start_day
      const label = achieved ? 'Badge earned' : end < today ? 'Ended' : 'In progress'
      return <li key={goal.id}><Target size={17} /><div><strong>{goal.title}</strong>
        <small>{formatDay(goal.start_day)} · {goal.kind === 'days'
          ? `${goal.progress ?? 0}/${goal.target} check-ins`
          : `${goal.progress === null ? '—' : durationLabel(goal.progress)} / ${durationLabel(goal.target)}`}</small></div>
        <span className={`tag ${achieved ? 'complete' : 'quiet'}`}>{label}</span></li>
    })}</ul> : <Empty>Set a goal to start earning achievements.</Empty>}
  </section>
}

function WeeklyRecaps({ today, groups }: { today: string; groups: Group[] }) {
  const weekday = new Date(today + 'T12:00:00Z').getUTCDay()
  const lastWeek = shiftDay(today, -7 - (weekday + 6) % 7)
  const [offset, setOffset] = useState(0)
  const week = shiftDay(lastWeek, offset * 7)
  const [group, setGroup] = useState('')
  const [status, setStatus] = useState('')
  const [shareError, setShareError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => api.recap(week), [week])
  const { data, error } = useSocial(load)
  function changeWeek(direction: number) { setOffset(current => Math.min(0, current + direction)); setStatus(''); setShareError('') }
  return <section className="panel social-panel">
    <SectionTitle title="Weekly recap"><div className="action-row">
      <button className="icon-button" aria-label="Previous recap week" disabled={busy} onClick={() => changeWeek(-1)}><ChevronLeft size={16} /></button>
      <button className="icon-button" aria-label="Next recap week" disabled={busy || week >= lastWeek} onClick={() => changeWeek(1)}><ChevronRight size={16} /></button>
    </div></SectionTitle>
    {error ? <Notice error>{error}</Notice> : data ? <RecapSummary recap={data} /> : <Notice>Loading recap…</Notice>}
    {groups.length > 0 && <form className="social-form" onSubmit={async event => {
      event.preventDefault()
      setBusy(true)
      setStatus('')
      setShareError('')
      try {
        setStatus(await api.shareRecap(group, week) ? 'Recap shared in group chat.' : 'This recap is already in that group chat.')
      } catch (error) { setShareError(message(error)) }
      finally { setBusy(false) }
    }}>
      <label className="field">Share recap with<select value={group} onChange={event => setGroup(event.target.value)}>
        <option value="">Choose a group</option>{groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <button className="button secondary" disabled={busy || !group || !data?.days}>Share recap</button>
      {status && <Notice>{status}</Notice>}
      {shareError && <Notice error>{shareError}</Notice>}
    </form>}
  </section>
}

export function ProfileGoals({ userId, today }: { userId: string; today: string }) {
  const [version, setVersion] = useState(0)
  return <>
    <div className="dashboard-grid history-grid profile-social-grid">
      <PersonalGoals today={today} onChange={() => setVersion(current => current + 1)} />
      <BadgeGallery userId={userId} version={version} />
    </div>
  </>
}

export function ProfileActivity({ groups, today }: { groups: Group[]; today: string }) {
  return <div className="dashboard-grid history-grid profile-social-grid">
    <WeeklyRecaps today={today} groups={groups} />
    <ChallengeSummary today={today} />
  </div>
}

export function ProfileHeader({ name, appearance, subtitle, detail, own, children }: {
  name: string; appearance: Appearance; subtitle: string; detail: string; own?: boolean; children?: ReactNode
}) {
  return <header className="profile-header">
    <Avatar name={name} size="large" appearance={appearance} />
    <div><h1>{name}</h1><p>{subtitle}</p><small>{detail}</small></div>
    {own && <div className="profile-header-actions">{children}
      <Link to="/settings" className="icon-button" aria-label="Settings"><Settings size={20} /></Link></div>}
  </header>
}

export function useProfileSection() {
  const [params] = useSearchParams()
  const { hash } = useLocation()
  const tab = params.get('tab')
  return tab === 'badges' || tab === 'history' ? tab : !tab && (hash.startsWith('#checkin-') || params.has('share')) ? 'history' : 'activity'
}

export function ProfileSections({ own }: { own?: boolean }) {
  const active = useProfileSection()
  const { pathname, search } = useLocation()
  return <nav className="profile-tabs" aria-label="Profile sections">
    {(['activity', 'badges', 'history'] as const).map(tab => {
      const params = new URLSearchParams(search)
      params.set('tab', tab)
      params.delete('share')
      return <Link key={tab} to={`${pathname}?${params}`} aria-current={active === tab ? 'page' : undefined}
        className={`button ${active === tab ? 'secondary' : 'profile-tab'}`}>{tab === 'activity' ? 'Activity' : tab === 'history' ? 'History' : own ? 'Goals & badges' : 'Badges'}</Link>
    })}
  </nav>
}

export function PublicProfile({ profileId, today }: { profileId: string; today: string }) {
  const section = useProfileSection()
  const load = useCallback(() => api.viewProfile(profileId), [profileId])
  const { data: profile, error } = useSocial(load)
  if (error) return <Notice error>{error}</Notice>
  if (profile === undefined) return <Notice>Loading profile…</Notice>
  if (!profile) return <><PageHeading title="Private profile" /><Empty>This profile is private.</Empty></>
  const total = profile.usage.reduce((sum, day) => sum + day.minutes, 0)
  const max = Math.max(1, ...profile.usage.map(day => day.minutes))
  const byDay = new Map(profile.usage.map(day => [day.day, day]))
  const dates = Array.from({ length: 30 }, (_, index) => shiftDay(today, index - 29))
  return <>
    <ProfileHeader name={profile.name} appearance={profile} subtitle="Public profile"
      detail={`${profile.usage.length} check-ins in the last 30 days`} />
    <ProfileSections />
    {section === 'activity' && <section className="panel social-panel">
        <SectionTitle title="Check-in activity"><span className="spread-icon"><BarChart3 size={18} /></span></SectionTitle>
        <p className="muted">Last 30 days · {profile.usage.length} check-ins{profile.usage.length > 0 && ` · ${durationLabel(Math.round(total / profile.usage.length))} average`}</p>
        <ul className="public-heatmap" aria-label="Check-in dates in the last 30 days">{dates.map(date => {
          const day = byDay.get(date)
          const untimed = profile.auto_sync || day?.checkin_timing === 'not_applicable'
          const label = `${formatDay(date)} · ${day ? untimed ? 'Checked in' : day.qualifies ? 'On time' : 'Saved late' : 'No check-in'}`
          return <li key={date} title={label} className={day ? untimed || day.qualifies ? 'shade-on-time' : 'shade-saved' : 'shade-empty'}>
            <span className="sr-only">{label}</span>
          </li>
        })}</ul>
        <SectionTitle title="Last seven days" />
        <ul className="public-usage">{dates.slice(-7).map(date => {
          const day = byDay.get(date)
          return <li key={date}><span>{formatDay(date, { month: 'short', day: 'numeric' })}</span>
            <progress aria-label={`Screen time on ${formatDay(date)}`} max={max} value={day?.minutes ?? 0} />
            <strong>{day ? durationLabel(day.minutes) : '—'}</strong></li>
        })}</ul>
        {profile.usage.length === 0 && <Empty>No recent check-ins.</Empty>}
      </section>}
    {section === 'badges' && <section className="panel social-panel">
        <SectionTitle title="Achievements"><span className="spread-icon"><Trophy size={18} /></span></SectionTitle>
        {profile.badges.length ? <ul className="achievement-list">{profile.badges.map(badge =>
          <li key={badge.source + '|' + badge.title}><Trophy size={17} /><strong>{badge.title}</strong><small>{badge.source}</small></li>)}</ul>
          : <Empty>No badges earned yet.</Empty>}
      </section>}
    {section === 'history' && <section className="panel social-panel">
      <SectionTitle title="Recent check-ins" />
      {profile.usage.length ? <ul className="public-history">{profile.usage.map(day => <li key={day.day}>
        <span>{formatDay(day.day, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
        <strong>{durationLabel(day.minutes)}</strong>
      </li>)}</ul> : <Empty>No recent check-ins.</Empty>}
    </section>}
  </>
}
