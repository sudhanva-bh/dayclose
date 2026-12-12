import { useCallback, useEffect, useState } from 'react'
import { Bell, Download, PlusSquare, Share, Smartphone, X } from 'lucide-react'
import { message } from './api'
import {
  detectPushEnvironment,
  loadWebPushStatus,
  notificationOptions,
  updateWebPushKinds,
  type BeforeInstallPromptEvent,
  type NotificationKind,
  type WebPushStatus,
} from './notifications'
import { Notice, SectionTitle } from './ui'

const DISMISS_KEY = 'dayclose_install_dismissed'

function IosHomeScreenSteps() {
  return <div className="ios-guide" role="region" aria-label="Add Dayclose to your iPhone or iPad Home Screen">
    <div className="ios-guide-head">
      <Smartphone size={18} />
      <div>
        <strong>Add Dayclose to your Home Screen</strong>
        <p className="helper">On iPhone and iPad (iOS 16.4+), notifications are only available after installing the app.</p>
      </div>
    </div>
    <ol className="ios-guide-steps">
      <li><span className="ios-step-icon"><Share size={15} /></span><span>Tap Safari’s <strong>Share</strong> button.</span></li>
      <li><span className="ios-step-icon"><PlusSquare size={15} /></span><span>Choose <strong>Add to Home Screen</strong>.</span></li>
      <li><span className="ios-step-icon"><Bell size={15} /></span><span>Open <strong>Dayclose</strong> from your Home Screen and enable notifications in <strong>Settings</strong>.</span></li>
    </ol>
  </div>
}

export function InstallGuideBanner() {
  const [environment, setEnvironment] = useState(() => detectPushEnvironment())
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.localStorage.getItem(DISMISS_KEY) === '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    const onBeforeInstall = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(event as BeforeInstallPromptEvent)
    }
    const onInstalled = () => {
      setInstallPrompt(null)
      setEnvironment(detectPushEnvironment())
    }
    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  function dismiss() {
    setDismissed(true)
    try {
      window.localStorage.setItem(DISMISS_KEY, '1')
    } catch {
      // Ignore storage errors in private browsing.
    }
  }

  if (dismissed || environment.standalone) return null
  if (!environment.iosNeedsInstall && !installPrompt) return null

  return <aside className="panel install-banner dashboard-enter" aria-label="Install Dayclose">
    {environment.iosNeedsInstall ? <IosHomeScreenSteps /> : <div className="install-banner-row">
      <div className="ios-guide-head">
        <Download size={18} />
        <div>
          <strong>Install Dayclose</strong>
          <p className="helper">Add Dayclose to your device for quick access and background notifications.</p>
        </div>
      </div>
      <button type="button" className="button secondary" onClick={async () => {
        if (!installPrompt) return
        await installPrompt.prompt()
        const choice = await installPrompt.userChoice.catch(() => null)
        if (choice?.outcome === 'accepted') setInstallPrompt(null)
      }}>Install app</button>
    </div>}
    <button type="button" className="icon-button install-dismiss" aria-label="Dismiss install guide" onClick={dismiss}>
      <X size={16} />
    </button>
  </aside>
}

export function NotificationSettings({ userId }: { userId: string }) {
  const [status, setStatus] = useState<WebPushStatus>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    try {
      const next = await loadWebPushStatus(userId)
      setStatus(next)
      setError('')
    } catch (err) {
      setError(message(err))
    }
  }, [userId])

  useEffect(() => {
    void reload()
    const onFocus = () => { if (!saving) void reload() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [reload, saving])

  async function toggle(kind: NotificationKind, enabled: boolean) {
    if (!status || saving) return
    setSaving(true)
    setError('')
    try {
      const next = new Set(status.kinds)
      if (enabled) next.add(kind)
      else next.delete(kind)
      setStatus(await updateWebPushKinds(userId, Array.from(next)))
    } catch (err) {
      setError(message(err))
    } finally {
      setSaving(false)
    }
  }

  const env = status?.environment
  const selected = new Set(status?.kinds ?? [])
  const togglesDisabled = !status || saving || Boolean(env?.iosNeedsInstall) || Boolean(env?.iosTooOld) || env?.supported === false

  return <section className="panel settings-panel notifications-panel" id="notifications">
    <SectionTitle title="Notifications">
      <span className="spread-icon"><Bell size={18} /></span>
    </SectionTitle>
    {!status ? <p className="helper">Checking notification support…</p> : <>
      {env?.iosNeedsInstall && <IosHomeScreenSteps />}
      {!env?.iosNeedsInstall && (env?.iosTooOld || !env?.supported) && (
        <Notice>Notifications require a Web Push browser (on iPhone or iPad, iOS 16.4+ opened from the Home Screen).</Notice>
      )}
      {env?.supported && !env?.iosNeedsInstall && !env?.configured && (
        <Notice>Web push delivery needs VAPID configuration. Preferences are saved on this browser.</Notice>
      )}
      {env?.supported && env?.configured && env?.permission === 'denied' && selected.size > 0 && (
        <Notice error>
          Browser notifications are turned off for Dayclose. Enable them in your browser or device settings, then{' '}
          <button type="button" className="text-link" onClick={() => void reload()}>refresh</button>.
        </Notice>
      )}
      {error && <Notice error>{error}</Notice>}
      <div className="notification-options">
        {notificationOptions.map(option => {
          const checked = selected.has(option.key)
          return <label key={option.key} className={`notification-option ${togglesDisabled ? 'disabled' : ''}`}>
            <span>
              <strong>{option.title}</strong>
              <small>{option.description}</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch-input"
              checked={checked}
              disabled={togglesDisabled}
              onChange={event => void toggle(option.key, event.target.checked)}
            />
          </label>
        })}
      </div>
      <p className="helper">
        {env?.iosNeedsInstall
          ? 'Settings apply per installed app after adding Dayclose to your Home Screen.'
          : 'Notification settings apply to this browser installation.'}
      </p>
    </>}
  </section>
}
