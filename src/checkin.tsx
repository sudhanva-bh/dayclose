import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowRight, CalendarDays, Check, Clock3, Cloud, ImagePlus, LockKeyhole, ScanLine, Trash2 } from 'lucide-react'
import { api, message } from './api'
import { dateHintMatches, detectedReportDay, durationLabel, formatDay, slotLabels, slots } from './model'
import type { DeviceTotals, Draft, EntryInput, Group, Slot, Workspace } from './model'
import { prepareScreenshot, recognizeLocal } from './ocr'
import { returnDestination, withReturn } from './navigation'
import { DayControl, DeviceIcon, Notice, PageHeading, PostCard, Screenshot, SectionTitle } from './ui'
import { syncStatusLabel, useDeviceTotals } from './sync'

type DeviceDraft = {
  path?: string
  minutes: string
  dateHint?: string
  keepDate?: boolean
  uploading?: boolean
  reading?: boolean
  notice?: string
  error?: string
}

const blank: DeviceDraft = { minutes: '' }
type MovedScreenshot = { draftId: string; slot: Slot; path: string; minutes: string; dateHint: string }
const checkinUrl = (day: string, group?: Group) => `/check-in?day=${day}${group ? `&group=${group.id}` : ''}`
const chatUrl = (group: Group) => `/groups?id=${group.id}&view=chat`

function initialDevices(draft: Draft) {
  return Object.fromEntries(slots.map(slot => {
    const entry = draft.entries.find(entry => entry.slot === slot)
    const pending = draft.uploads[slot]
    return [slot, {
      path: pending ?? entry?.object_key,
      minutes: entry && !pending ? String(entry.minutes) : '',
      notice: pending ? 'Screenshot saved. Enter this device’s screen time.' : undefined,
    }]
  })) as Record<Slot, DeviceDraft>
}

function deviceMinutes(value: string) {
  if (!/^\d{1,4}$/.test(value)) return null
  const total = Number(value)
  return total <= 1440 ? total : null
}

export function Checkin({ day, today, workspace, refresh }: {
  day: string; today: string; workspace: Workspace; refresh: () => Promise<void>
}) {
  const navigate = useNavigate()
  const { search } = useLocation()
  const groupId = new URLSearchParams(search).get('group')
  const group = workspace.groups.find(item => item.id === groupId)
  const origin = returnDestination(search)
  const back = origin ?? (group ? { to: chatUrl(group), label: group.name } : { to: '/', label: 'Today' })
  const datedUrl = (date: string) => origin ? withReturn(checkinUrl(date, group), origin.to) : checkinUrl(date, group)
  const [draft, setDraft] = useState<Draft>()
  const [error, setError] = useState('')
  const { data: totals, error: syncError } = useDeviceTotals(day)
  useEffect(() => {
    let active = true
    api.openCheckin(day).then(result => { if (active) setDraft(result) })
      .catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [day])

  return <>
    <Link className="text-link back-link" to={back.to} replace><ArrowLeft size={16} /> Back to {back.label}</Link>
    <PageHeading title={draft?.published_at ? 'Saved check-in' : 'Daily check-in'}
      action={<DayControl value={day} max={today} change={value => navigate(datedUrl(value), { replace: true })} />}>
      {draft?.published_at ? 'This check-in is locked.' : 'Upload your device screenshots and review the totals before saving.'}
    </PageHeading>
    {error ? <Notice error>{error}</Notice> : draft
      ? draft.published_at ? <LockedCheckin draft={draft} group={group} back={origin?.to} refresh={refresh} />
        : <Editor key={draft.id} draft={draft} group={group} back={origin?.to} datedUrl={datedUrl} today={today}
          totals={totals} syncError={syncError} workspace={workspace} refresh={refresh} />
      : <Notice>Opening your check-in…</Notice>}
  </>
}

function LockedCheckin({ draft, group, back, refresh }: { draft: Draft; group?: Group; back?: string; refresh: () => Promise<void> }) {
  const navigate = useNavigate()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <div className="posts">
    <PostCard post={draft} />
    <div className="panel publish-panel">
      {group && (draft.group_ids.includes(group.id)
        ? <p>Already shared with {group.name}.</p>
        : <><p>Members of {group.name} can see your screen time and screenshots when you share.</p>
          <button className="button primary" disabled={busy || confirm} onClick={async () => {
            setBusy(true)
            setError('')
            try {
              await api.shareCheckinToGroup(draft.id, group.id)
              await refresh()
              navigate(back ?? chatUrl(group), { replace: true })
            } catch (error) {
              setError(message(error))
            } finally {
              setBusy(false)
            }
          }}>{busy ? 'Sharing…' : `Share with ${group.name}`}</button></>)}
      <Link className="text-link" to={`/profile?share=${draft.id}#checkin-${draft.id}`}>Manage sharing on your profile <ArrowRight size={16} /></Link>
      <div className="delete-zone">{confirm ? <>
        <p>Delete this check-in and its screenshots? The date will stay locked, and accepted challenges keep the recorded total.</p>
        <button className="button danger" disabled={busy} onClick={async () => {
          setBusy(true)
          try {
            const paths = await api.deleteCheckin(draft.id)
            await Promise.all([api.removeFiles(paths), refresh()])
            navigate('/profile', { state: { status: 'Check-in deleted.' } })
          } catch (error) {
            setError(message(error))
          } finally {
            setBusy(false)
          }
        }}>Delete check-in</button>
        <button className="text-link" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
      </> : <button className="text-link danger-text" onClick={() => setConfirm(true)}><Trash2 size={15} /> Delete check-in</button>}</div>
      {error && <Notice error>{error}</Notice>}
    </div>
  </div>
}

function Editor({ draft, group, back, datedUrl, today, totals, syncError, workspace, refresh }: {
  draft: Draft; group?: Group; back?: string; datedUrl: (day: string) => string
  today: string; workspace: Workspace; refresh: () => Promise<void>
  totals?: DeviceTotals; syncError?: string
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const routeTransfer = location.state?.moved as MovedScreenshot | undefined
  const moved = routeTransfer?.draftId === draft.id && draft.uploads[routeTransfer.slot] === routeTransfer.path ? routeTransfer : undefined
  const [devices, setDevices] = useState(() => {
    const devices = initialDevices(draft)
    if (moved) devices[moved.slot] = {
      ...devices[moved.slot], minutes: moved.minutes, dateHint: moved.dateHint, notice: 'Screenshot moved here. Review the total before saving.',
    }
    return devices
  })
  const [active, setActive] = useState<Slot>(moved?.slot ?? 'phone')
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState('')
  const uploadIds = useRef<Partial<Record<Slot, string>>>({})
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const enabled = slots.filter(slot => workspace.devices[slot] || devices[slot].path)
  const editing = devices[active]
  const synced = totals?.[active]
  const activeSync = Boolean(synced?.connected)
  const deviceName = workspace.devices[active] ?? draft.entries.find(item => item.slot === active)?.device_name
  const attached = enabled.filter(slot => devices[slot].path && !totals?.[slot]?.connected)
  const total = attached.reduce((sum, slot) => sum + (deviceMinutes(devices[slot].minutes) ?? 0), 0)
  const uploading = enabled.some(slot => devices[slot].uploading)
  const ready = attached.length > 0 && attached.every(slot => deviceMinutes(devices[slot].minutes) !== null
    && (!devices[slot].dateHint || devices[slot].keepDate || dateHintMatches(devices[slot].dateHint!, draft.day)))
  const mismatch = Boolean(editing.dateHint && !dateHintMatches(editing.dateHint, draft.day))
  const detectedDay = mismatch && editing.dateHint ? detectedReportDay(editing.dateHint, today) : null

  function update(slot: Slot, values: Partial<DeviceDraft>) {
    setDevices(current => ({ ...current, [slot]: { ...current[slot], ...values } }))
  }

  async function attach(slot: Slot, file: File) {
    const attempt = crypto.randomUUID()
    uploadIds.current[slot] = attempt
    const current = () => alive.current && uploadIds.current[slot] === attempt
    const previous = devices[slot]
    update(slot, { uploading: true, reading: false, error: undefined, notice: undefined })
    try {
      const screenshot = await prepareScreenshot(file)
      if (!current()) return
      const path = `${draft.owner_id}/${draft.id}/${slot}/${attempt}.jpg`
      update(slot, { minutes: '', dateHint: undefined, keepDate: false, reading: true })
      void recognizeLocal(screenshot.blob, screenshot.width, screenshot.height).then(result => {
        if (!current()) return
        setDevices(items => ({
          ...items,
          [slot]: {
            ...items[slot],
            minutes: items[slot].minutes || (result.minutes === null ? '' : String(result.minutes)),
            dateHint: result.dateHint ?? undefined,
            notice: result.minutes === null ? 'No reliable total found. Enter the minutes from your screenshot.' : 'Review the detected total before saving.',
            reading: false,
          },
        }))
      }).catch(() => {
        if (current()) update(slot, { reading: false, notice: 'Enter the minutes from your screenshot.' })
      })
      await api.upload(path, screenshot.blob)
      if (current()) update(slot, { path, uploading: false })
      // An upload that finishes after navigating away can be resumed from the dated draft.
    } catch (error) {
      if (current()) {
        delete uploadIds.current[slot]
        update(slot, { ...previous, uploading: false, reading: false, error: message(error) })
      }
    }
  }

  async function save(destination?: Group) {
    setBusy(true)
    setError('')
    try {
      const entries = attached.map(slot => ({
        slot, object_key: devices[slot].path!, minutes: deviceMinutes(devices[slot].minutes)!,
      })) satisfies EntryInput[]
      const unused = await (destination ? api.publishCheckin(draft, entries, destination.id) : api.saveCheckin(draft, entries))
      await Promise.all([api.removeFiles(unused), refresh()])
      if (destination) navigate(back ?? chatUrl(destination), { replace: true })
      else navigate(back?.startsWith('/groups') ? back : `/profile#checkin-${draft.id}`, {
        replace: true, state: { status: 'Check-in saved to your profile.' },
      })
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }

  async function moveScreenshot(slot: Slot, day: string) {
    const { path, minutes, dateHint } = devices[slot]
    if (!path || !dateHint || !workspace.devices[slot] || day === draft.day) return
    setMoving(true)
    update(slot, { error: undefined })
    try {
      const target = await api.openCheckin(day)
      if (target.uploads[slot] || target.entries.some(entry => entry.slot === slot)) {
        throw new Error(`A ${slotLabels[slot].toLowerCase()} screenshot already exists on ${formatDay(day)}. Open that date to review it.`)
      }
      if (target.published_at) throw new Error(`The check-in on ${formatDay(day)} is already locked.`)
      const blob = await api.download(path)
      const nextPath = `${target.owner_id}/${target.id}/${slot}/${crypto.randomUUID()}.jpg`
      await api.upload(nextPath, blob)
      if (!alive.current) return
      if (!draft.entries.some(entry => entry.object_key === path)) await api.removeFiles([path])
      if (alive.current) navigate(datedUrl(day), {
        state: { moved: { draftId: target.id, slot, path: nextPath, minutes, dateHint } satisfies MovedScreenshot },
      })
    } catch (error) {
      if (alive.current) update(slot, { error: message(error) })
    } finally {
      if (alive.current) setMoving(false)
    }
  }

  async function remove() {
    setBusy(true)
    setError('')
    try {
      const files = await api.deleteCheckin(draft.id)
      await Promise.all([api.removeFiles(files), refresh()])
      navigate('/profile', { state: { status: 'Check-in deleted.' } })
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }

  return <div className="checkin-layout">
    <section className="panel checkin-panel">
      <SectionTitle title="Device screenshots">
        <span className="tag quiet">{attached.length} of {enabled.length} attached</span></SectionTitle>
      <div role="group" aria-label="Choose device" className="device-tabs">{enabled.map(slot =>
        <button key={slot} className={active === slot ? 'selected' : ''} aria-pressed={active === slot} disabled={moving} onClick={() => setActive(slot)}>
          <DeviceIcon slot={slot} size={18} /> {slotLabels[slot]} {attached.includes(slot) && <Check size={15} />}
        </button>
      )}</div>
      <div className="device-heading"><h3>{deviceName}</h3>{active === 'phone' && <span className="tag quiet">Primary</span>}
        {activeSync && <span className="tag quiet">Connected to Android sync</span>}</div>
      {activeSync && <div className="sync-status-card">
        <div className="sync-status-head"><span className="spread-icon"><Cloud size={19} /></span>
          <div><strong>Automatic screen time · Active</strong>
            <small className="muted">Usage Access and Sync now run in Dayclose on your Android device.</small></div></div>
        <div className="sync-status-total">
          <small>{formatDay(draft.day, { weekday: 'short', month: 'short', day: 'numeric' })}</small>
          <strong>{synced?.minutes != null ? durationLabel(synced.minutes) : '—'}</strong>
          <small className="muted">{syncStatusLabel(synced) ?? 'No synced total recorded for this date yet.'}</small>
        </div>
        <div className="sync-status-links">
          <Link className="text-link" to="/profile?tab=history">Review saved entries <ArrowRight size={15} /></Link>
          <Link className="text-link" to="/settings">Sync settings</Link>
        </div>
      </div>}
      {!activeSync && <div className="upload-area">
        {editing.path && <Screenshot key={editing.path} path={editing.path} label={`${deviceName} screenshot`} inline />}
        <div className="upload-copy">
          {!editing.path && <span className="upload-icon"><ImagePlus size={25} /></span>}
          {workspace.devices[active] && <label className={`button ${editing.path ? 'secondary' : 'primary'} file-button`}>
            {editing.uploading ? 'Uploading…' : editing.path ? 'Replace screenshot' : 'Choose screenshot'}
            <input type="file" aria-label={`Choose ${slotLabels[active]} screenshot`} accept="image/png,image/jpeg"
              disabled={busy || moving || editing.uploading} onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void attach(active, file)
              }} />
          </label>}
          {editing.path ? <small className="saved"><Check size={14} /> Saved to your draft</small>
            : <>
              <small>PNG or JPEG · Daily screen-time view</small>
              {(active === 'phone' || active === 'tab') && <small>On Android? Turn on automatic screen time sync in Dayclose on your device.</small>}
            </>}
        </div>
      </div>}
      {editing.error && <Notice error>{editing.error}</Notice>}
      {!activeSync && editing.path && <div className="time-fields">
        <label className="field" htmlFor="screen-minutes">Screen time in minutes
          <input id="screen-minutes" type="number" min="0" max="1440" placeholder="e.g. 240" value={editing.minutes}
            disabled={busy || moving || editing.uploading} onChange={event => update(active, { minutes: event.target.value })} />
        </label>
        <span className="time-conversion">{deviceMinutes(editing.minutes) !== null ? durationLabel(Number(editing.minutes)) : '0–1,440 min'}</span>
        <p className="helper"><ScanLine size={16} /> {editing.reading ? 'Reading on your device… You can also enter the total now.' : editing.notice ?? 'Confirm the total shown in your screenshot.'}</p>
        {editing.dateHint && <div className="date-suggestion">
          <Notice error={mismatch && !editing.keepDate}>Screenshot date reads “{editing.dateHint}.” {mismatch
            ? editing.keepDate ? `Reporting date kept as ${formatDay(draft.day)}.` : 'This differs from the selected date.'
            : 'Review the reporting date before saving.'}</Notice>
          {mismatch && !editing.keepDate && <div className="date-actions">
            {detectedDay && workspace.devices[active] && <button type="button" className="button secondary"
              disabled={busy || moving || uploading} onClick={() => void moveScreenshot(active, detectedDay)}>
              <CalendarDays size={16} />{moving ? 'Moving screenshot…' : `Move to ${formatDay(detectedDay, { month: 'long', day: 'numeric', year: 'numeric' })}`}
            </button>}
            <button type="button" className="text-link" disabled={busy || moving || uploading} onClick={() => update(active, { keepDate: true })}>
              Keep selected date
            </button>
          </div>}
        </div>}
        <button className="text-link muted-link" disabled={busy || moving || editing.uploading} onClick={() => {
          delete uploadIds.current[active]
          const path = editing.path
          update(active, { ...blank, path: undefined, dateHint: undefined, keepDate: false, reading: false, notice: undefined, error: undefined })
          if (path && !draft.entries.some(entry => entry.object_key === path)) void api.removeFiles([path])
        }}><Trash2 size={15} /> Remove from check-in</button>
      </div>}
    </section>
    <aside className="panel publish-panel">
      <SectionTitle title="Review check-in"><span className="spread-icon"><LockKeyhole size={18} /></span></SectionTitle>
      <p className="muted">{formatDay(draft.day, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
      <strong className="publish-total">{attached.length ? durationLabel(total) : '—'}</strong>
      <small className="muted">Summed device time</small>
      {syncError && <Notice error>{syncError}</Notice>}
      {attached.length === 0 && enabled.some(slot => totals?.[slot]?.connected) &&
        <p className="helper">Synced Android totals appear automatically on Today and in personal challenges. Attach a screenshot from an unsynced device to save a manual check-in.</p>}
      <p className="helper"><LockKeyhole size={15} /> Review the totals before saving. A saved check-in cannot be edited.</p>
      {group && <p className="helper">Sharing with {group.name} includes your screen time and screenshots.</p>}
      <button className="button primary full" disabled={!ready || uploading || busy || moving} onClick={() => void save(group)}>
        {busy ? 'Saving…' : group ? `Save and share with ${group.name}` : 'Save to profile'} <ArrowRight size={17} />
      </button>
      {group && <button className="text-link" disabled={!ready || uploading || busy || moving}
        onClick={() => void save()}>Save to profile only</button>}
      {error && <Notice error>{error}</Notice>}
      {!slots.some(slot => totals?.[slot]?.connected) && <p className="helper"><Clock3 size={15} /> For your streak, upload a screenshot before 1:00 a.m. the next day.</p>}
      {attached.length > 0 && <div className="delete-zone">
        {confirmDelete ? <>
          <p>Discard this draft and its screenshots?</p>
          <button className="button danger" disabled={busy || uploading || moving} onClick={() => void remove()}>
            Discard draft
          </button>
          <button className="text-link" onClick={() => setConfirmDelete(false)}>Cancel</button>
        </> : <button className="text-link danger-text" onClick={() => setConfirmDelete(true)}><Trash2 size={15} />
          Discard draft
        </button>}
      </div>}
    </aside>
  </div>
}
