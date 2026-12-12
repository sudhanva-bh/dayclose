import { useState } from 'react'
import { api, message } from './api'
import { slots, slotLabels } from './model'
import type { DevicePreference, Devices, Slot } from './model'
import { useSocial } from './social'
import { DeviceIcon, Notice, SectionTitle } from './ui'

export function DeviceSettings({ devices, timezone }: { devices: Devices; timezone: string }) {
  const { data, error, reload } = useSocial(api.devicePreferences, 20_000)
  const connected = slots.filter(slot => data?.[slot]?.connected)
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone })
  return <section className="panel settings-panel device-settings">
    <SectionTitle title="Connected devices" />
    {error ? <Notice error>{error} <button className="text-link" onClick={reload}>Try again</button></Notice>
      : !data ? <p>Checking device connections…</p>
      : connected.length ? <ul className="settings-sync-list">{connected.map(slot => {
        const lastSync = data[slot]?.last_synced_at
        return <li key={slot}><DeviceIcon slot={slot} size={17} /><strong>{devices[slot] ?? slotLabels[slot]}</strong>
          <small>{lastSync ? `Last synced ${dateFormat.format(new Date(lastSync))}` : 'Connected · Waiting for first sync'}</small>
        </li>
      })}</ul> : <p>No Android devices connected.</p>}
    <p className="muted">Manage Usage Access and device connections on Android.</p>
    {data && <>
      <SectionTitle title="Device privacy and productivity" />
      <p className="muted">Choose which devices contribute to your public profile and shared check-ins.</p>
      {slots.map(slot => {
        const preference = data[slot]
        return preference && <DevicePreferenceForm key={slot} slot={slot} name={devices[slot] ?? slotLabels[slot]}
          preference={preference} reload={reload} />
      })}
    </>}
  </section>
}

function DevicePreferenceForm({ slot, name, preference, reload }: {
  slot: Slot; name: string; preference: DevicePreference; reload: () => void
}) {
  const [visible, setVisible] = useState(preference.visible)
  const [selected, setSelected] = useState<string[]>(() => [...preference.productivity_apps].sort())
  const [query, setQuery] = useState('')
  const [revision] = useState(preference.productivity_revision)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const isAndroid = slot !== 'laptop'
  const canPickProductivity = isAndroid && preference.connected
  const available = preference.available_apps
  const availableMap = new Map((available ?? []).map(app => [app.package, app]))
  const savedOutsideRecent = selected.filter(pkg => !availableMap.has(pkg))
  const search = query.trim().toLowerCase()
  const filteredRecent = (available ?? []).filter(app =>
    !search || app.name.toLowerCase().includes(search) || app.package.toLowerCase().includes(search),
  )
  const filteredSaved = savedOutsideRecent.filter(pkg => !search || pkg.toLowerCase().includes(search))
  const disabled = busy || saved

  function togglePackage(pkg: string) {
    setSelected(current => current.includes(pkg)
      ? current.filter(item => item !== pkg)
      : current.length < 100 ? [...current, pkg].sort() : current)
  }

  return <form className="device-preference" aria-label={`${name} preferences`} onSubmit={async event => {
    event.preventDefault()
    setBusy(true)
    setSaved(false)
    setError('')
    try {
      const nextPackages = !isAndroid ? [] : canPickProductivity ? selected : preference.productivity_apps
      await api.setDevicePreferences(slot, visible, nextPackages, revision)
      setSaved(true)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }}>
    <h3>{name}</h3>
    <label className="checkbox-row"><input type="checkbox" checked={visible} disabled={disabled}
      onChange={event => setVisible(event.target.checked)} /> Show this device to others</label>
    {canPickProductivity && <div className="productivity-picker">
      <div className="productivity-picker-head">
        <strong>Productivity apps</strong>
        <small className="muted">{selected.length} selected</small>
      </div>
      {available == null && <p className="helper">Waiting for app list from Android.</p>}
      {(available != null || savedOutsideRecent.length > 0) && <>
        <label className="field">Search productivity apps
          <input type="search" value={query} disabled={disabled} onChange={event => setQuery(event.target.value)}
            placeholder="Search recent apps" />
        </label>
        <div className="productivity-app-list" role="group" aria-label={`${name} productivity apps`}>
          {filteredSaved.map(pkg => <div key={pkg} className="saved-app-row">
            <label className="checkbox-row productivity-app-option">
              <input type="checkbox" checked={selected.includes(pkg)} disabled={disabled}
                onChange={() => togglePackage(pkg)} />
              <span><strong>{pkg}</strong><small className="muted">Saved · not in recent apps</small></span>
            </label>
            <button type="button" className="text-link" disabled={disabled} onClick={() => togglePackage(pkg)}>Remove</button>
          </div>)}
          {filteredRecent.map(app => {
            const checked = selected.includes(app.package)
            return <label key={app.package} className="checkbox-row productivity-app-option">
              <input type="checkbox" checked={checked}
                disabled={disabled || (!checked && selected.length >= 100)}
                onChange={() => togglePackage(app.package)} />
              <span><strong>{app.name}</strong><small className="muted">{app.package}</small></span>
            </label>
          })}
          {available != null && available.length === 0 && savedOutsideRecent.length === 0 &&
            <p className="helper">No recently used apps reported by Android yet.</p>}
          {((available != null && available.length > 0) || savedOutsideRecent.length > 0) &&
            filteredRecent.length === 0 && filteredSaved.length === 0 &&
            <p className="helper">No matching apps.</p>}
        </div>
      </>}
      <p className="helper">Select recently used apps from this device. Their time is reported under Productivity.</p>
    </div>}
    {preference.productivity_revision !== revision && !saved && <Notice error>Device settings changed. <button type="button" className="text-link" onClick={reload}>Reload</button></Notice>}
    {saved ? <Notice>Saved. <button type="button" className="text-link" onClick={reload}>Edit again</button></Notice>
      : <button className="button secondary" disabled={busy || preference.productivity_revision !== revision}>{busy ? 'Saving…' : 'Save device settings'}</button>}
    {error && <Notice error>{error}</Notice>}
  </form>
}
