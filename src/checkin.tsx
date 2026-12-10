import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Check, Clock3, Eye, ImagePlus, LockKeyhole, ScanLine, Trash2 } from 'lucide-react'
import { api, message } from './api'
import { dateHintMatches, durationLabel, formatDay, slotLabels, slots } from './model'
import type { Draft, EntryInput, Slot, Workspace } from './model'
import { prepareScreenshot, recognizeLocal } from './ocr'
import { DayControl, DeviceIcon, Empty, Notice, PageHeading, Screenshot, SectionTitle } from './ui'

type DeviceDraft = {
  path?: string
  minutes: string
  dateHint?: string
  uploading?: boolean
  reading?: boolean
  notice?: string
  error?: string
}

const blank: DeviceDraft = { minutes: '' }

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
  const [draft, setDraft] = useState<Draft>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    api.openCheckin(day).then(result => { if (active) setDraft(result) })
      .catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [day])

  return <>
    <Link className="text-link back-link" to="/"><ArrowLeft size={16} /> Back to Today</Link>
    <PageHeading title={draft?.published_at ? 'Edit check-in' : 'Daily check-in'}
      action={<DayControl value={day} max={today} change={value => navigate(`/check-in?day=${value}`)} />}>
      Upload each device’s daily screenshot and review the times before sharing.
    </PageHeading>
    {error ? <Notice error>{error}</Notice> : draft
      ? <Editor draft={draft} workspace={workspace} refresh={refresh} />
      : <Notice>Opening your check-in…</Notice>}
  </>
}

function Editor({ draft, workspace, refresh }: { draft: Draft; workspace: Workspace; refresh: () => Promise<void> }) {
  const navigate = useNavigate()
  const [devices, setDevices] = useState(() => initialDevices(draft))
  const [active, setActive] = useState<Slot>('phone')
  const [groups, setGroups] = useState(() => draft.published_at
    ? draft.group_ids.filter(id => workspace.groups.some(group => group.id === id))
    : workspace.groups.slice(0, 1).map(group => group.id))
  const [busy, setBusy] = useState(false)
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
  const deviceName = workspace.devices[active] ?? draft.entries.find(item => item.slot === active)?.device_name
  const attached = enabled.filter(slot => devices[slot].path)
  const total = attached.reduce((sum, slot) => sum + (deviceMinutes(devices[slot].minutes) ?? 0), 0)
  const uploading = enabled.some(slot => devices[slot].uploading)
  const ready = attached.length > 0 && attached.every(slot => deviceMinutes(devices[slot].minutes) !== null)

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
      update(slot, { minutes: '', dateHint: undefined, reading: true })
      void recognizeLocal(screenshot.blob, screenshot.width, screenshot.height).then(result => {
        if (!current()) return
        setDevices(items => ({
          ...items,
          [slot]: {
            ...items[slot],
            minutes: items[slot].minutes || (result.minutes === null ? '' : String(result.minutes)),
            dateHint: result.dateHint ?? undefined,
            notice: result.minutes === null ? 'No reliable total found. Enter the minutes from your screenshot.' : 'Review the detected total before sharing.',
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

  async function publish() {
    setBusy(true)
    setError('')
    try {
      const entries = attached.map(slot => ({
        slot, object_key: devices[slot].path!, minutes: deviceMinutes(devices[slot].minutes)!,
      })) satisfies EntryInput[]
      const unused = await api.publish(draft, entries, groups)
      await Promise.all([api.removeFiles(unused), refresh()])
      navigate('/history', { state: { status: 'Check-in shared with your selected groups.' } })
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    setError('')
    try {
      const files = await api.deleteCheckin(draft.id)
      await Promise.all([api.removeFiles(files), refresh()])
      navigate('/history', { state: { status: 'Check-in deleted.' } })
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }

  return <div className="checkin-layout">
    <section className="panel checkin-panel">
      <SectionTitle title="Device screenshots"><span className="tag quiet">{attached.length} of {enabled.length} attached</span></SectionTitle>
      <div role="group" aria-label="Choose device" className="device-tabs">{enabled.map(slot =>
        <button key={slot} className={active === slot ? 'selected' : ''} aria-pressed={active === slot} onClick={() => setActive(slot)}>
          <DeviceIcon slot={slot} size={18} /> {slotLabels[slot]} {devices[slot].path && <Check size={15} />}
        </button>
      )}</div>
      <div className="device-heading"><h3>{deviceName}</h3>{active === 'phone' && <span className="tag quiet">Primary</span>}</div>
      <div className="upload-area">
        {editing.path && <Screenshot key={editing.path} path={editing.path} label={`${deviceName} screenshot`} inline />}
        <div className="upload-copy">
          {!editing.path && <span className="upload-icon"><ImagePlus size={25} /></span>}
          {workspace.devices[active] && <label className={`button ${editing.path ? 'secondary' : 'primary'} file-button`}>
            {editing.uploading ? 'Uploading…' : editing.path ? 'Replace screenshot' : 'Choose screenshot'}
            <input type="file" aria-label={`Choose ${slotLabels[active]} screenshot`} accept="image/png,image/jpeg"
              disabled={busy || editing.uploading} onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void attach(active, file)
              }} />
          </label>}
          {editing.path ? <small className="saved"><Check size={14} /> Saved to your draft</small> : <small>PNG or JPEG · Daily screen-time view</small>}
        </div>
      </div>
      {editing.error && <Notice error>{editing.error}</Notice>}
      {editing.path && <div className="time-fields">
        <label className="field" htmlFor="screen-minutes">Screen time in minutes
          <input id="screen-minutes" type="number" min="0" max="1440" placeholder="e.g. 240" value={editing.minutes}
            disabled={busy || editing.uploading} onChange={event => update(active, { minutes: event.target.value })} />
        </label>
        <span className="time-conversion">{deviceMinutes(editing.minutes) !== null ? durationLabel(Number(editing.minutes)) : '0–1,440 min'}</span>
        <p className="helper"><ScanLine size={16} /> {editing.reading ? 'Reading on your device… You can also enter the total now.' : editing.notice ?? 'Confirm the total shown in your screenshot.'}</p>
        {editing.dateHint && <Notice error={!dateHintMatches(editing.dateHint, draft.day)}>
          Screenshot date reads “{editing.dateHint}.” {dateHintMatches(editing.dateHint, draft.day) ? 'Confirm it matches your reporting date.' : 'Double-check the selected reporting date.'}
        </Notice>}
        <button className="text-link muted-link" disabled={busy || editing.uploading} onClick={() => {
          delete uploadIds.current[active]
          const path = editing.path
          update(active, { ...blank, path: undefined, dateHint: undefined, reading: false, notice: undefined, error: undefined })
          if (path && !draft.entries.some(entry => entry.object_key === path)) void api.removeFiles([path])
        }}><Trash2 size={15} /> Remove from check-in</button>
      </div>}
    </section>
    <aside className="panel publish-panel">
      <SectionTitle title="Share check-in"><span className="spread-icon"><Eye size={18} /></span></SectionTitle>
      <p className="muted">{formatDay(draft.day, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
      <strong className="publish-total">{attached.length ? durationLabel(total) : '—'}</strong>
      <small className="muted">Summed device time</small>
      <fieldset className="group-checks">
        <legend>Share with</legend>
        {workspace.groups.length ? workspace.groups.map(group => <label key={group.id}>
          <input type="checkbox" disabled={busy} checked={groups.includes(group.id)} onChange={event =>
            setGroups(current => event.target.checked ? [...current, group.id] : current.filter(id => id !== group.id))} /> {group.name}
        </label>) : <Empty href="/groups" label="Create or join a group">You need a group to share this check-in.</Empty>}
      </fieldset>
      <p className="helper"><LockKeyhole size={15} /> Members of the selected groups can see your total, device times, and screenshots.</p>
      <button className="button primary full" disabled={!ready || uploading || busy || !groups.length} onClick={() => void publish()}>
        {busy ? 'Saving…' : draft.published_at ? 'Save changes' : 'Publish check-in'} <ArrowRight size={17} />
      </button>
      {error && <Notice error>{error}</Notice>}
      <p className="helper"><Clock3 size={15} /> For your streak, upload a screenshot before 1:00 a.m. the next day.</p>
      {(draft.published_at || attached.length > 0) && <div className="delete-zone">
        {confirmDelete ? <>
          <p>{draft.published_at ? 'Delete this check-in from history and all groups?' : 'Discard this draft and its screenshots?'}</p>
          <button className="button danger" disabled={busy || uploading} onClick={() => void remove()}>
            {draft.published_at ? 'Delete check-in' : 'Discard draft'}
          </button>
          <button className="text-link" onClick={() => setConfirmDelete(false)}>Cancel</button>
        </> : <button className="text-link danger-text" onClick={() => setConfirmDelete(true)}><Trash2 size={15} />
          {draft.published_at ? 'Delete check-in' : 'Discard draft'}
        </button>}
      </div>}
    </aside>
  </div>
}
