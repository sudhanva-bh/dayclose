import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowDownRight, ArrowLeft, ArrowRight, CalendarCheck, Check, Clock3, Copy, Flame, Link2, LogOut, Plus, Search, Target, Trophy, UserMinus, Users, Zap } from 'lucide-react'
import { api, client, message } from './api'
import { ChallengeSummary, GroupChallenges } from './challenges'
import { GroupChat } from './chat'
import { DeviceBreakdown, Heatmap, ProgressCard } from './insights'
import { periodStats, screenTimeSummary } from './metrics'
import { ProfileActivity, ProfileControls, ProfileGoals, ProfileHeader, ProfileSections, useProfileSection } from './profile-social'
import { GroupBadges, useSocial } from './social'
import { durationLabel, formatDay, postTotal, shiftDay, slotLabels, slots, streaks } from './model'
import type { Devices, Feed, Group, ProfilePost, Workspace } from './model'
import { ActionDialog, Avatar, CheckinButton, DayControl, DeviceIcon, Empty, Notice, PageHeading, PostCard, SectionTitle, WeekChart } from './ui'
import { returnDestination, useReturnLink, withReturn } from './navigation'
import { DeviceUsage, SelectedTrend, useDeviceTotals, useDeviceWeekTotals } from './sync'
import { DeviceSettings } from './device-settings'
import { clearWebPush } from './notifications'
import { InstallGuideBanner, NotificationSettings } from './notification-settings'

function useFeed(group: string | undefined, day: string, version = 0, interval = 0) {
  const [result, setResult] = useState<{ key: string; feed?: Feed; error?: string }>()
  const key = `${group}:${day}:${version}`
  useEffect(() => {
    if (!group) return
    let active = true
    let loading = false
    async function load() {
      if (!active || loading || !group) return
      loading = true
      try {
        const feed = await api.groupFeed(group, day)
        if (active) setResult({ key, feed })
      } catch (error) {
        if (active) setResult({ key, error: message(error) })
      } finally {
        loading = false
      }
    }
    void load()
    const revalidate = () => { if (!document.hidden) void load() }
    const timer = interval ? window.setInterval(revalidate, interval) : undefined
    window.addEventListener('focus', revalidate)
    document.addEventListener('visibilitychange', revalidate)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', revalidate)
      document.removeEventListener('visibilitychange', revalidate)
    }
  }, [group, day, key, interval])
  return result?.key === key ? result : { key }
}
export function Today({ workspace, today, checkinDay, hour, userId }: {
  workspace: Workspace; today: string; checkinDay: string; hour: number; userId?: string
}) {
  const group = workspace.groups[0]
  const [params, setParams] = useSearchParams()
  const day = validDay(params.get('day'), today) ?? today
  const selected = workspace.posts.find(post => post.day === day)
  const reportingDay = day === today ? checkinDay : day
  const current = workspace.posts.find(post => post.day === reportingDay)
  const { feed, error } = useFeed(group?.id, day, 0, 12_000)
  const { data: weekTotals, error: syncError } = useDeviceWeekTotals(day)
  const deviceStatus = weekTotals?.[day]
  const { minutes: total, label: totalSummary } = screenTimeSummary(selected, deviceStatus, day === today)
  const checkin = useReturnLink(`/check-in?day=${reportingDay}`)
  const streak = streaks(workspace.posts, today, hour)
  const weekly = periodStats(workspace.posts, today, 7)
  const firstName = workspace.profile!.name.trim().split(/\s+/)[0]

  return <>
    <PageHeading eyebrow={formatDay(today, { weekday: 'long', month: 'long', day: 'numeric' })} title={`Hi, ${firstName}.`} />
    <InstallGuideBanner userId={userId} />
    <section className="hero dashboard-enter usage-hero">
      <div className="usage-date"><h2>Screen time</h2><DayControl value={day} max={today} change={value => {
        const next = new URLSearchParams(params)
        if (value === today) next.delete('day')
        else next.set('day', value)
        setParams(next, { replace: true })
      }} /></div>
      <strong className="usage-total">{total == null ? '—' : durationLabel(total)}</strong>
      <p>{totalSummary}</p>
      <SelectedTrend posts={workspace.posts} weekTotals={weekTotals} day={day} today={today} origin={`/${params.size ? '?' + params : ''}`} />
      <Link className="button hero-button" to={checkin}>{current ? 'Review check-in' : 'Start check-in'} <ArrowRight size={18} /></Link>
    </section>
    <DeviceUsage devices={workspace.devices} totals={deviceStatus} post={selected} error={syncError} preferSync={day === today} />
    <div className="stat-grid dashboard-enter">
      <article className="panel metric"><span className="metric-icon mint"><Clock3 size={19} /></span><div><small>Saved check-in</small><strong>{selected?.entries.length ? durationLabel(postTotal(selected)) : '—'}</strong></div></article>
      <article className="panel metric"><span className="metric-icon peach"><Flame size={19} /></span><div><small>Current streak</small><strong>{streak.current} <span>{streak.current === 1 ? 'day' : 'days'}</span></strong></div></article>
      <article className="panel metric"><span className="metric-icon lilac"><Users size={19} /></span><div><small>Group checked in</small><strong>{feed ? `${feed.posts.filter(post => feed.members.some(member => member.id === post.owner_id)).length}/${feed.members.length}` : '—'}</strong></div></article>
    </div>
    <div className="dashboard-grid dashboard-enter">
      <ProgressCard posts={workspace.posts} longest={streak.longest} />
      <div className="dashboard-stack">
        <section className="panel challenge-panel">
          <SectionTitle title="7-day challenge"><span className="spread-icon"><Target size={18} /></span></SectionTitle>
          <p>{weekly.count >= 5 ? 'Goal reached!' : 'Log 5 check-ins in 7 days.'} <strong>{Math.min(weekly.count, 5)}/5</strong></p>
          <progress max={5} value={Math.min(weekly.count, 5)} aria-label="7-day challenge progress" />
        </section>
        <section className="panel group-card">
        <SectionTitle title={group?.name ?? 'Your group'}><Link className="icon-button" aria-label="Open groups" to={group ? `/groups?id=${group.id}` : '/groups'}><ArrowDownRight size={19} /></Link></SectionTitle>
        {!group ? <Empty href="/groups" label="Create a group">Invite a friend to check in together.</Empty>
          : error ? <Notice error>{error}</Notice> : feed ? <ul className="people-list">
            {feed.members.map(member => {
              const post = feed.posts.find(post => post.owner_id === member.id)
              return <li key={member.id}><Avatar name={member.name} /><strong>{member.name}</strong>
                <span className={post ? 'tag complete' : 'tag quiet'}>{post ? <><Check size={13} /> Checked in</> : 'Waiting'}</span></li>
            })}
          </ul> : <Notice>Loading group check-ins…</Notice>}
        </section>
      </div>
    </div>
    <div className="dashboard-grid insight-grid dashboard-enter">
      <WeekChart posts={workspace.posts} today={day} />
      <Heatmap posts={workspace.posts} today={today} autoSync={slots.some(slot => deviceStatus?.[slot]?.connected)} />
    </div>
    <div className="insight-grid"><ChallengeSummary today={today} /></div>
  </>
}

export function Groups({ workspace, today, userId, refresh }: {
  workspace: Workspace; today: string; userId: string; refresh: () => Promise<void>
}) {
  const [search, setSearch] = useSearchParams()
  const view = search.get('view') ?? (search.has('day') ? 'checkins' : 'chat')
  const day = validDay(search.get('day'), today) ?? today
  const group = workspace.groups.find(group => group.id === search.get('id')) ?? workspace.groups[0]
  const groupCheckin = useReturnLink(`/check-in?day=${day}&group=${group?.id ?? ''}`)
  const [name, setName] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const [filter, setFilter] = useState('')
  const { data: inbox, reload: refreshInbox } = useSocial(api.groupInbox, 12_000)
  const mobileOpen = group?.id === search.get('id') && search.get('list') !== '1'
  const [narrowScreen, setNarrowScreen] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)')
    const sync = () => setNarrowScreen(media.matches)
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  const { feed, error: feedError } = useFeed(group?.id, day, version, 8_000)
  const inboxByGroup = new Map(inbox?.map(item => [item.group_id, item]))
  const query = filter.trim().toLowerCase()
  const listed = workspace.groups.filter(item => item.name.toLowerCase().includes(query)).sort((a,b) =>
    (inboxByGroup.get(b.id)?.sent_at ?? '').localeCompare(inboxByGroup.get(a.id)?.sent_at ?? ''))

  async function create() {
    setBusy(true)
    setError('')
    try {
      const id = await api.createGroup(name)
      await refresh()
      setSearch({ id })
      setName('')
      setCreateOpen(false)
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }

  return <>
    {createOpen && <ActionDialog title="New group" busy={busy} onClose={() => setCreateOpen(false)}>
      <form className="dialog-form" onSubmit={event => { event.preventDefault(); void create() }}>
        <label className="field">Group name<input required maxLength={60} placeholder="e.g. The evening crew" value={name} onChange={event => setName(event.target.value)} /></label>
        {error && <Notice error>{error}</Notice>}
        <button className="button primary" disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create group'}</button>
      </form>
    </ActionDialog>}
    <div className={`panel groups-inbox ${mobileOpen ? 'conversation-open' : ''}`}>
      <aside className="conversation-list">
        <header className="conversation-list-header"><h1>Groups</h1>
          <button type="button" className="icon-button" aria-label="New group" title="New group" onClick={() => {
            setName('')
            setError('')
            setCreateOpen(true)
          }}><Plus size={20} /></button>
        </header>
        <Link className="text-link conversation-join" to="/join"><Link2 size={16} /> Join a group</Link>
        <label className="conversation-search"><Search size={16} /><input aria-label="Search groups" value={filter}
          placeholder="Search groups" onChange={event => setFilter(event.target.value)} /></label>
        <nav aria-label="Your groups">{listed.map(item =>
          <button className={item.id === group?.id ? 'selected' : ''} aria-pressed={item.id === group?.id} key={item.id}
            onClick={() => setSearch(item.id === group?.id ? { id: item.id, view, day } : { id: item.id, view: 'chat' })}>
            <Avatar name={item.name} size="large" /><span className="conversation-preview"><strong>{item.name}</strong>
              <small>{inboxByGroup.get(item.id)?.preview ?? 'Private group'}</small></span>
          </button>
        )}</nav>
        {filter && !listed.length && <Empty>No matching groups.</Empty>}
      </aside>
      <div className="conversation-view">
        {group ? <>
          <header className="conversation-header">
            <button className="icon-button conversation-back" aria-label="Back to chats"
              onClick={() => setSearch({ id: group.id, view, day, list: '1' })}><ArrowLeft size={19} /></button>
            <Avatar name={group.name} size="large" />
            <div><h2>{group.name}</h2>{feed && <small>{feed.members.length} {feed.members.length === 1 ? 'member' : 'members'}</small>}</div>
          </header>
          <nav className="conversation-tabs" aria-label="Group view">
            {[['chat','Chat'],['checkins','Check-ins'],['challenges','Challenges'],['members','Members']].map(([key,label]) =>
              <button key={key} className={view === key ? 'selected' : ''} aria-pressed={view === key}
                onClick={() => setSearch({ id: group.id, view: key, day })}>{label}</button>)}
          </nav>
          {view === 'challenges' ? <GroupChallenges key={group.id} group={group} today={today} memberCount={feed?.members.length ?? 0} />
            : view === 'members' ? <div className="conversation-content">
              <GroupMembers key={group.id} group={group} feed={feed} userId={userId} refresh={async () => {
                await refresh()
                setVersion(current => current + 1)
              }} /><GroupBadges key={`badges-${group.id}`} group={group} userId={userId} />
            </div> : view === 'checkins' ? <div className="posts conversation-content">
              <DayControl value={day} max={today} change={value => setSearch({ id: group.id, view: 'checkins', day: value })} />
              {feed && !feed.posts.some(post => post.owner_id === userId) &&
                <Link className="text-link" to={groupCheckin}><Plus size={16} /> Share your check-in</Link>}
              {feedError ? <Notice error>{feedError}</Notice> : feed ? (feed.posts.length
                ? feed.posts.map(post => <PostCard key={post.id} post={post} own={post.owner_id === userId} />)
                : <Empty>No check-ins for {formatDay(day)} yet.</Empty>)
                : <Notice>Loading check-ins…</Notice>}
            </div> : <GroupChat key={group.id} groupId={group.id} userId={userId} today={today} members={feed?.members} active={!narrowScreen || mobileOpen} onActivity={refreshInbox} />}
        </> : <Empty>Create a group to start a conversation.</Empty>}
      </div>
    </div>
  </>
}

function GroupMembers({ group, feed, userId, refresh }: { group: Group; feed?: Feed; userId: string; refresh: () => Promise<void> }) {
  const { pathname, search } = useLocation()
  const owner = group.owner_id === userId
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<string>()

  async function invitation() {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const token = await api.createInvite(group.id)
      setInvite(new URL(`/join?invite=${token}`, window.location.origin).href)
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }

  async function remove(user: string) {
    setBusy(true)
    setError('')
    try {
      await api.removeMember(group.id, user)
      setConfirm(undefined)
      await refresh()
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }

  return <aside className="panel group-card">
    <SectionTitle title="Members"><span className="spread-icon"><Users size={18} /></span></SectionTitle>
    <ul className="people-list">{feed?.members.map(member => <li key={member.id}>
      <Avatar name={member.name} /><strong><Link to={withReturn(`/profile/${member.id}`, pathname + search)}>{member.name}</Link></strong>
      {member.id === group.owner_id ? <span className="tag quiet">Owner</span> : owner &&
        <button className="icon-button" aria-label={`Remove ${member.name}`} onClick={() => setConfirm(member.id)}><UserMinus size={16} /></button>}
    </li>)}</ul>
    {owner ? <button className="button secondary full" disabled={busy} onClick={() => void invitation()}><Link2 size={17} /> Create invite link</button>
      : <button className="text-link danger-text" onClick={() => setConfirm(userId)}>Leave group</button>}
    {invite && <div className="invite-box">
      <label className="field">Single-use link · Expires in 7 days<input value={invite} readOnly onFocus={event => event.target.select()} /></label>
      <button className="button secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(invite); setNotice('Invite link copied.') }
        catch { setNotice('Select the link above to copy it.') }
      }}><Copy size={15} /> Copy link</button>
    </div>}
    {confirm && <div className="delete-zone"><p>{confirm === userId ? 'Leave this private group?' : 'Remove this person from the group?'}</p>
      <button className="button danger" disabled={busy} onClick={() => void remove(confirm)}>Confirm</button>
      <button className="text-link" onClick={() => setConfirm(undefined)}>Cancel</button>
    </div>}
    {notice && <Notice>{notice}</Notice>}
    {error && <Notice error>{error}</Notice>}
  </aside>
}

export function Join({ refresh }: { refresh: () => Promise<void> }) {
  const [query] = useSearchParams()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [input, setInput] = useState('')
  const invite = query.get('invite')
  return <><PageHeading title="Join a private group" />
    <section className="panel narrow">
      <form className="dialog-form" onSubmit={async event => {
        event.preventDefault()
        const value = input.trim()
        let token = invite ?? value
        if (!invite) {
          try { token = new URL(value, location.origin).searchParams.get('invite') ?? value }
          catch { /* A bare token is accepted as well. */ }
        }
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(token)) {
          setError('Enter a valid Dayclose invite link.')
          return
        }
        setBusy(true)
        setError('')
        try {
          const group = await api.acceptInvite(token)
          await refresh()
          navigate(`/groups?id=${group}`)
        } catch (error) { setError(message(error)) }
        finally { setBusy(false) }
      }}>
        <p>Accept your friend’s invitation to see their group’s check-ins and share yours.</p>
        {!invite && <label className="field">Invite link or token<input required value={input} onChange={event => setInput(event.target.value)} /></label>}
        <button className="button primary" disabled={busy}>{busy ? 'Joining…' : 'Accept invite'} <ArrowRight size={17} /></button>
        {error && <Notice error>{error}</Notice>}
      </form>
    </section>
  </>
}

export function validDay(value: string | null, today: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01' || value > today) return null
  const date = new Date(value + 'T12:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null
}

export function Profile({ workspace, today, hour, refresh, userId }: {
  workspace: Workspace; today: string; hour: number; refresh: () => Promise<void>; userId: string
}) {
  const streak = streaks(workspace.posts, today, hour)
  const location = useLocation()
  const back = returnDestination(location.search)
  const share = new URLSearchParams(location.search).get('share')
  const section = useProfileSection()
  const profile = workspace.profile!
  const { data: deviceStatus } = useDeviceTotals(today)
  const lastMonth = workspace.posts.filter(post => post.day >= shiftDay(today, -29) && post.day <= today).length
  return <>
    {back && <Link className="text-link back-link" to={back.to} replace><ArrowLeft size={16} /> Back to {back.label}</Link>}
    <ProfileHeader name={profile.name} appearance={profile} subtitle={profile.profile_visible ? 'Your profile' : 'Private profile'} own
      detail={`${lastMonth} check-ins in the last 30 days`}><CheckinButton day={hour === 0 ? shiftDay(today, -1) : today} /></ProfileHeader>
    {location.state?.status && <Notice>{location.state.status}</Notice>}
    <ProfileSections own />
    <div className="history-grid"><ProfileControls profile={profile} userId={userId} refresh={refresh} /></div>
    {section === 'activity' && <>
    <div className="dashboard-grid history-grid">
      <WeekChart posts={workspace.posts} today={today} />
      <section className="panel streak-panel">
        <SectionTitle title="Your streaks"><span className="metric-icon peach"><Flame size={19} /></span></SectionTitle>
        <div><strong>{streak.current} <span>days</span></strong><small>Current streak</small></div>
        <div><strong>{streak.longest} <span>days</span></strong><small>Longest streak</small></div>
      </section>
    </div>
    <div className="dashboard-grid history-grid">
      <Heatmap posts={workspace.posts} today={today} autoSync={slots.some(slot => deviceStatus?.[slot]?.connected)} />
      <DeviceBreakdown posts={workspace.posts} today={today} />
    </div>
    <ProfileActivity groups={workspace.groups} today={today} /></>}
    {section === 'badges' && <ProfileGoals userId={userId} today={today} />}
    {section === 'history' && <section className="posts">
      <SectionTitle title="Past check-ins" />
      {workspace.posts.length ? workspace.posts.map(post =>
        <ProfileCheckin key={post.id} post={post} groups={workspace.groups} refresh={refresh} openSharing={share === post.id} />)
        : <div className="panel"><Empty href={`/check-in?day=${today}`} label="Start today’s check-in">Your saved check-ins will appear here.</Empty></div>}
    </section>}
  </>
}

function ProfileCheckin({ post, groups, refresh, openSharing }: {
  post: ProfilePost; groups: Group[]; refresh: () => Promise<void>; openSharing: boolean
}) {
  const shared = post.group_ids ?? []
  const [open, setOpen] = useState(openSharing)
  const [selected, setSelected] = useState(() => groups.filter(group => shared.includes(group.id)).map(group => group.id))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const known = groups.filter(group => shared.includes(group.id))

  return <div className="profile-checkin" id={`checkin-${post.id}`}>
    <PostCard post={post} own />
    <div className="panel share-panel">
      <div className="share-panel-heading">
        <div>
          <strong>{shared.length ? 'Shared accomplishment' : 'Private check-in'}</strong>
          <p className="muted">{shared.length
            ? <>Shared with {known.length ? known.map(group => group.name).join(', ') : 'a group you previously joined'}.</>
            : 'Visible to you on your profile.'}</p>
        </div>
        <button className="button secondary" aria-expanded={open} onClick={() => {
          setSelected(known.map(group => group.id))
          setStatus('')
          setError('')
          setOpen(value => !value)
        }}><Trophy size={17} /> {shared.length ? 'Manage sharing' : 'Share as accomplishment'}</button>
      </div>
      {open && <form onSubmit={async event => {
        event.preventDefault()
        setBusy(true)
        setError('')
        try {
          await api.setCheckinGroups(post.id, selected)
          await refresh()
          setOpen(false)
          setStatus(selected.length ? 'Accomplishment shared in the selected group chats.' : 'This check-in is now private.')
        } catch (error) {
          setError(message(error))
        } finally {
          setBusy(false)
        }
      }}>
        {groups.length ? <fieldset className="group-checks">
          <legend>Share with</legend>
          {groups.map(group => <label key={group.id}><input type="checkbox" checked={selected.includes(group.id)}
            onChange={event => setSelected(current => event.target.checked
              ? [...current, group.id] : current.filter(id => id !== group.id))} /> {group.name}</label>)}
        </fieldset> : <Empty href="/groups" label="Create or join a group">You can share with groups you belong to.</Empty>}
        {selected.length > 0 && <p className="helper">Group members can see the total, device times, and screenshots.</p>}
        {(selected.length > 0 || shared.length > 0) && <button className="button primary" disabled={busy}>
          {busy ? 'Saving…' : selected.length ? 'Share to group chat' : 'Remove shares'}
        </button>}
        {error && <Notice error>{error}</Notice>}
      </form>}
      {status && <Notice>{status}</Notice>}
    </div>
  </div>
}

export function Settings({ workspace, refresh, initialName, userId }: {
  workspace: Workspace; refresh: () => Promise<void>; initialName?: string; userId?: string
}) {
  const setup = !workspace.profile
  const [name, setName] = useState(workspace.profile?.name ?? initialName ?? '')
  const [timezone, setTimezone] = useState(workspace.profile?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [devices, setDevices] = useState<Devices>({ phone: 'My phone', ...workspace.devices })
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const timezones = [...new Set([timezone, 'UTC', 'Asia/Kolkata', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])].sort()

  return <>
    {!setup && <Link className="text-link back-link" to="/profile"><ArrowLeft size={16} /> Back to profile</Link>}
    <PageHeading title={setup ? 'Set up your check-ins' : 'Settings'}>
      {setup ? 'Choose a display name, confirm your timezone, and give your phone a name.' : 'Manage your profile, devices, and groups.'}
    </PageHeading>
    <form className="settings-layout" onSubmit={async event => {
      event.preventDefault()
      setBusy(true)
      setSaved(false)
      setError('')
      try {
        await api.saveSettings(name, timezone, devices)
        await refresh()
        setSaved(true)
      } catch (error) {
        setError(message(error))
      } finally {
        setBusy(false)
      }
    }}>
      <section className="panel settings-panel">
        <SectionTitle title="Profile" />
        <label className="field">Display name<input required maxLength={60} value={name} onChange={event => setName(event.target.value)} /></label>
        <label className="field">Timezone<select value={timezone} onChange={event => setTimezone(event.target.value)}>
          {timezones.map(zone => <option key={zone}>{zone}</option>)}
        </select></label>
        <p className="helper"><CalendarCheck size={16} /> Your timezone sets the 1:00 a.m. streak deadline.</p>
      </section>
      <section className="panel settings-panel">
        <SectionTitle title="Your devices" />
        {slots.map(slot => <label key={slot} className="field settings-device">
          <span><DeviceIcon slot={slot} size={18} /> {slotLabels[slot]} <small>{slot === 'phone' ? 'Primary' : 'Optional'}</small></span>
          <input required={slot === 'phone'} maxLength={40} value={devices[slot] ?? ''} placeholder={slot === 'tab' ? 'e.g. My iPad' : slot === 'laptop' ? 'e.g. Work laptop' : 'e.g. My phone'}
            onChange={event => setDevices(current => ({ ...current, [slot]: event.target.value }))} />
        </label>)}
        <p className="helper"><Zap size={15} /> Clear an optional device name to remove the slot from future check-ins.</p>
      </section>
      <div className="settings-actions">
        <button className="button primary" disabled={busy || !name.trim() || !devices.phone?.trim()}>
          {busy ? 'Saving…' : setup ? 'Get started' : 'Save settings'} <ArrowRight size={17} />
        </button>
        {saved && <Notice>Settings saved.</Notice>}
        {error && <Notice error>{error}</Notice>}
      </div>
    </form>
    {!setup && <DeviceSettings devices={workspace.devices} timezone={workspace.profile!.timezone} />}
    {!setup && userId && <NotificationSettings userId={userId} />}
    {!setup && <section className="panel settings-panel account-panel"><SectionTitle title="Account" />
      <p className="helper">Screenshot storage used · {new Intl.NumberFormat('en', { maximumFractionDigits: 1 })
        .format((workspace.storage_bytes ?? 0) / 1_000_000)} MB</p>
      <Link className="text-link" to="/groups"><Users size={16} /> Manage groups</Link>
      <button className="text-link danger-text" onClick={async () => {
        await clearWebPush()
        const { error } = await client().auth.signOut()
        if (error) setError(message(error))
      }}><LogOut size={16} /> Sign out</button>
    </section>}
  </>
}
