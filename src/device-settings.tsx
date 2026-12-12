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
  const [packages, setPackages] = useState(preference.productivity_apps.join('\n'))
  const [revision] = useState(preference.productivity_revision)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const isAndroid = slot !== 'laptop'
  return <form className="device-preference" aria-label={`${name} preferences`} onSubmit={async event => {
    event.preventDefault()
    setBusy(true)
    setSaved(false)
    setError('')
    try {
      await api.setDevicePreferences(slot, visible, isAndroid ? packages.split(/[\s,]+/).filter(Boolean) : [], revision)
      setSaved(true)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }}>
    <h3>{name}</h3>
    <label className="checkbox-row"><input type="checkbox" checked={visible} disabled={busy || saved}
      onChange={event => setVisible(event.target.checked)} /> Show this device to others</label>
    {isAndroid && <>
      <label className="field">Productivity apps
        <textarea rows={3} value={packages} disabled={busy || saved} onChange={event => setPackages(event.target.value)}
          placeholder="com.google.android.apps.docs" />
      </label>
      <p className="helper">Enter Android package IDs, one per line. Supported Android sync reports their usage under Productivity.</p>
    </>}
    {preference.productivity_revision !== revision && !saved && <Notice error>Device settings changed. <button type="button" className="text-link" onClick={reload}>Reload</button></Notice>}
    {saved ? <Notice>Saved. <button type="button" className="text-link" onClick={reload}>Edit again</button></Notice>
      : <button className="button secondary" disabled={busy || preference.productivity_revision !== revision}>{busy ? 'Saving…' : 'Save device settings'}</button>}
    {error && <Notice error>{error}</Notice>}
  </form>
}
