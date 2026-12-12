import { api } from './api'

export const notificationOptions = [
  { key: 'chat', title: 'Group messages', description: 'New messages in your groups' },
  { key: 'sync', title: 'Device sync', description: 'When a device uploads private screen time' },
  { key: 'challenge', title: 'Challenge reminders', description: 'On the day a challenge starts' },
  { key: 'deadline', title: 'Challenges ending soon', description: 'One hour before the deadline' },
  { key: 'checkin', title: 'Daily screen-time reminder', description: 'At 11:30 p.m. if you still need to check in' },
  { key: 'recap', title: 'Weekly recap', description: 'On Mondays when you logged time the previous week' },
] as const

export type NotificationKind = (typeof notificationOptions)[number]['key']

const validKinds = new Set<string>(notificationOptions.map(item => item.key))
const STORAGE_KEY = 'dayclose_web_notifications'
const DB_NAME = 'dayclose_notifications'
const STORE_NAME = 'state'
const DB_KEY = 'current'
const vapidPublicKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY ?? '').trim()

type StoredNotificationState = {
  installation: string
  owner?: string
  kinds: NotificationKind[]
  activeGroup?: string | null
  endpoint?: string | null
  pendingSubscription?: PushSubscriptionJSON | null
}

export type PushEnvironment = {
  ios: boolean
  iosNeedsInstall: boolean
  iosTooOld: boolean
  standalone: boolean
  supported: boolean
  configured: boolean
  permission: NotificationPermission
}

export type WebPushStatus = {
  installation: string
  kinds: NotificationKind[]
  subscribed: boolean
  environment: PushEnvironment
}

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let swPromise: Promise<ServiceWorkerRegistration | null> | null = null
let lastSyncedSignature = ''
let currentActiveGroup: string | null = null

export function isValidNotificationKind(value: string): value is NotificationKind {
  return validKinds.has(value)
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64Url.length % 4)) % 4)
  const binary = atob(padded)
  const buffer = new ArrayBuffer(binary.length)
  const output = new Uint8Array(buffer)
  for (let i = 0; i < binary.length; i++) output[i] = binary.charCodeAt(i)
  return output
}

export function detectPushEnvironment(): PushEnvironment {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      ios: false,
      iosNeedsInstall: false,
      iosTooOld: false,
      standalone: false,
      supported: false,
      configured: Boolean(vapidPublicKey),
      permission: 'default',
    }
  }
  const ua = navigator.userAgent
  const ios = /iP(hone|ad|od)/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone = window.matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true
  const versionMatch = ua.match(/OS (\d+)_(\d+)/)
  const iosMajor = versionMatch ? Number(versionMatch[1]) : 99
  const iosMinor = versionMatch ? Number(versionMatch[2]) : 0
  const iosTooOld = ios && (iosMajor < 16 || (iosMajor === 16 && iosMinor < 4))
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  const permission: NotificationPermission = 'Notification' in window ? Notification.permission : 'default'

  return {
    ios,
    iosNeedsInstall: ios && !standalone,
    iosTooOld,
    standalone,
    supported,
    configured: Boolean(vapidPublicKey),
    permission,
  }
}

function readLocalState(): StoredNotificationState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredNotificationState>
      if (typeof parsed.installation === 'string' && /^[0-9a-f-]{36}$/i.test(parsed.installation)) {
        return {
          installation: parsed.installation,
          owner: typeof parsed.owner === 'string' ? parsed.owner : undefined,
          kinds: Array.isArray(parsed.kinds) ? parsed.kinds.filter(isValidNotificationKind) : [],
        }
      }
    }
  } catch {
    // Ignore storage read errors and generate a fresh installation ID.
  }
  const fresh: StoredNotificationState = { installation: crypto.randomUUID(), kinds: [] }
  writeLocalState(fresh)
  return fresh
}

function writeLocalState(state: StoredNotificationState) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      installation: state.installation,
      owner: state.owner,
      kinds: state.kinds,
    }))
  } catch {
    // Ignore storage quota errors in private browsing.
  }
  void writeIndexedState(state)
}

function readIndexedState(): Promise<StoredNotificationState | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise(resolve => {
    try {
      const request = indexedDB.open(DB_NAME, 1)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME)
        }
      }
      request.onsuccess = () => {
        try {
          const tx = request.result.transaction(STORE_NAME, 'readonly')
          const get = tx.objectStore(STORE_NAME).get(DB_KEY)
          get.onsuccess = () => resolve((get.result as StoredNotificationState | undefined) ?? null)
          get.onerror = () => resolve(null)
        } catch {
          resolve(null)
        }
      }
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

function writeIndexedState(state: StoredNotificationState): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve()
  return new Promise(resolve => {
    try {
      const request = indexedDB.open(DB_NAME, 1)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME)
        }
      }
      request.onsuccess = () => {
        try {
          const tx = request.result.transaction(STORE_NAME, 'readwrite')
          tx.objectStore(STORE_NAME).put(state, DB_KEY)
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
        } catch {
          resolve()
        }
      }
      request.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(null)
  }
  if (!swPromise) {
    swPromise = navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => null)
  }
  return swPromise
}

async function getReadyRegistration(): Promise<ServiceWorkerRegistration | null> {
  const registered = await registerServiceWorker()
  if (!registered) return null
  try {
    return await navigator.serviceWorker.ready
  } catch {
    return registered
  }
}

async function unsubscribeBrowserPush() {
  const registration = await getReadyRegistration()
  const existing = await registration?.pushManager?.getSubscription().catch(() => null)
  if (existing) await existing.unsubscribe().catch(() => false)
}

async function ensureBrowserSubscription(): Promise<PushSubscriptionJSON | null> {
  if (!vapidPublicKey) return null
  const registration = await getReadyRegistration()
  if (!registration?.pushManager) return null
  const existing = await registration.pushManager.getSubscription().catch(() => null)
  if (existing) return existing.toJSON()
  const created = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
  })
  return created.toJSON()
}

function normalizedSubscription(sub: PushSubscriptionJSON | null): PushSubscriptionJSON | null {
  if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) return null
  return {
    endpoint: sub.endpoint,
    keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
  }
}

export async function loadWebPushStatus(userId: string): Promise<WebPushStatus> {
  const environment = detectPushEnvironment()
  let stored = readLocalState()
  if (stored.owner && stored.owner !== userId) {
    await unsubscribeBrowserPush()
    lastSyncedSignature = ''
    currentActiveGroup = null
    stored = { installation: stored.installation, owner: userId, kinds: [], activeGroup: null, endpoint: null }
    writeLocalState(stored)
  } else {
    const existing = await readIndexedState()
    await writeIndexedState({
      ...stored,
      activeGroup: currentActiveGroup ?? existing?.activeGroup ?? null,
      endpoint: existing?.endpoint ?? null,
      pendingSubscription: existing?.pendingSubscription ?? null,
    })
  }

  let subscribed = false
  if (environment.supported) {
    const registration = await getReadyRegistration()
    const current = await registration?.pushManager?.getSubscription().catch(() => null)
    subscribed = Boolean(current)
  }
  return {
    installation: stored.installation,
    kinds: stored.kinds,
    subscribed,
    environment,
  }
}

export async function updateWebPushKinds(userId: string, nextKinds: NotificationKind[]): Promise<WebPushStatus> {
  const environment = detectPushEnvironment()
  const stored = readLocalState()
  const deduped = Array.from(new Set(nextKinds))

  if (deduped.length === 0) {
    await unsubscribeBrowserPush()
    await api.registerWebPush(stored.installation, null, [])
    lastSyncedSignature = `${userId}:none`
    writeLocalState({ installation: stored.installation, owner: userId, kinds: [] })
    return loadWebPushStatus(userId)
  }

  if (!environment.supported || !environment.configured) {
    writeLocalState({ installation: stored.installation, owner: userId, kinds: deduped })
    return loadWebPushStatus(userId)
  }

  let permission = environment.permission
  if (permission === 'default') {
    permission = await Notification.requestPermission()
  }

  if (permission !== 'granted') {
    writeLocalState({ installation: stored.installation, owner: userId, kinds: deduped })
    await api.registerWebPush(stored.installation, null, [])
    lastSyncedSignature = `${userId}:denied`
    return loadWebPushStatus(userId)
  }

  const subscription = normalizedSubscription(await ensureBrowserSubscription())
  if (!subscription) throw new Error('Could not subscribe this browser to push notifications.')
  await api.registerWebPush(stored.installation, subscription, deduped)
  lastSyncedSignature = `${userId}:${subscription.endpoint}:${deduped.join(',')}`
  writeLocalState({
    installation: stored.installation,
    owner: userId,
    kinds: deduped,
    activeGroup: currentActiveGroup,
    endpoint: subscription.endpoint,
  })
  return loadWebPushStatus(userId)
}

export async function refreshWebPush(userId: string): Promise<void> {
  const environment = detectPushEnvironment()
  if (!userId || !environment.supported || !environment.configured) return
  const stored = readLocalState()
  if (stored.owner && stored.owner !== userId) {
    await unsubscribeBrowserPush()
    lastSyncedSignature = ''
    writeLocalState({ installation: stored.installation, owner: userId, kinds: [] })
    return
  }
  if (stored.kinds.length === 0) return

  if (environment.permission !== 'granted') {
    const signature = `${userId}:revoked`
    if (signature === lastSyncedSignature) return
    await unsubscribeBrowserPush()
    await api.registerWebPush(stored.installation, null, [])
    lastSyncedSignature = signature
    return
  }

  const indexed = await readIndexedState()
  const sub = normalizedSubscription(indexed?.pendingSubscription ?? await ensureBrowserSubscription())
  if (!sub) return

  const signature = `${userId}:${sub.endpoint}:${stored.kinds.join(',')}`
  if (signature === lastSyncedSignature && !indexed?.pendingSubscription) return

  await api.registerWebPush(stored.installation, sub, stored.kinds)
  lastSyncedSignature = signature
  writeLocalState({
    installation: stored.installation,
    owner: userId,
    kinds: stored.kinds,
    activeGroup: currentActiveGroup,
    endpoint: sub.endpoint,
    pendingSubscription: null,
  })
}

export async function setActiveChatGroup(userId: string, groupId: string | null): Promise<void> {
  currentActiveGroup = groupId
  const stored = readLocalState()
  const existing = await readIndexedState()
  await writeIndexedState({
    installation: stored.installation,
    owner: stored.owner ?? existing?.owner,
    kinds: stored.kinds,
    endpoint: existing?.endpoint ?? null,
    pendingSubscription: existing?.pendingSubscription ?? null,
    activeGroup: groupId,
  })
  if (!userId || stored.owner !== userId || !stored.kinds.includes('chat')) return
  try {
    await api.setActivePushGroup(stored.installation, groupId)
  } catch {
    // Active chat suppression is best-effort and expires automatically.
  }
}

export async function clearWebPush(revokeRemote = true): Promise<void> {
  const stored = readLocalState()
  lastSyncedSignature = ''
  currentActiveGroup = null
  await unsubscribeBrowserPush()
  if (revokeRemote) {
    try {
      await api.registerWebPush(stored.installation, null, [])
    } catch {
      // Browser subscription has already been unsubscribed locally.
    }
  }
  writeLocalState({ installation: stored.installation, kinds: [], activeGroup: null, endpoint: null })
}
