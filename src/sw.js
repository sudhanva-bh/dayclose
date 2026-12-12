const SUPABASE_URL = '__DAYCLOSE_SUPABASE_URL__'
const SUPABASE_KEY = '__DAYCLOSE_SUPABASE_KEY__'
const DB_NAME = 'dayclose_notifications'
const STORE_NAME = 'state'
const STATE_KEY = 'current'
const ASSET_CACHE = 'dayclose-static-v1'

const NOTICES = {
  chat: { title: 'New group message', body: 'Open Dayclose to read the conversation.' },
  sync: { title: 'Screen time synced', body: 'Your private device total is available in Dayclose.' },
  challenge: { title: 'Challenge reminder', body: 'A Dayclose challenge starts today.' },
  deadline: { title: 'Challenge ending soon', body: 'Check your progress before time runs out.' },
  checkin: { title: 'Log today’s screen time', body: 'Add your daily check-in in Dayclose.' },
  recap: { title: 'Your weekly recap is ready', body: 'See how last week went in Dayclose.' },
}

function readState() {
  return new Promise((resolve) => {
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
          const get = tx.objectStore(STORE_NAME).get(STATE_KEY)
          get.onsuccess = () => resolve(get.result ?? null)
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

function writeState(next) {
  return new Promise((resolve) => {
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
          tx.objectStore(STORE_NAME).put(next, STATE_KEY)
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

function screenTimeLabel(minutes) {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return ''
  if (minutes < 60) return `${minutes}m`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

async function fetchChatPreview(pushId, chatAccess) {
  if (!SUPABASE_URL || !SUPABASE_KEY || !pushId || !chatAccess) return null
  if (!/^[0-9a-f]{64}$/.test(chatAccess)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    const response = await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/get_mobile_chat_preview`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        target_push: Number(pushId),
        chat_access: chatAccess,
      }),
      signal: controller.signal,
    })
    if (!response.ok) return null
    const preview = await response.json().catch(() => null)
    if (!preview || typeof preview !== 'object' || !preview.message) return null
    const total = screenTimeLabel(preview.accomplishment_minutes)
    return {
      title: preview.sender && preview.group ? `${preview.sender} · ${preview.group}` : (preview.group || 'New group message'),
      body: total ? `${preview.message} · ${total}` : preview.message,
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function destinationUrl(data) {
  const kind = data?.kind
  const group = typeof data?.group === 'string' && data.group ? data.group : ''
  const event = typeof data?.event === 'string' ? data.event : ''
  if (kind === 'chat') {
    if (!group) return '/groups'
    const messageId = event.startsWith('message:') ? event.slice('message:'.length) : ''
    const params = new URLSearchParams({ id: group, view: 'chat' })
    if (/^\d+$/.test(messageId)) params.set('message', messageId)
    return `/groups?${params.toString()}`
  }
  if (kind === 'challenge' || kind === 'deadline') {
    return group ? `/groups?id=${encodeURIComponent(group)}&view=challenges` : '/challenges'
  }
  if (kind === 'checkin') return '/check-in'
  if (kind === 'recap') return '/profile?tab=activity'
  return '/'
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith((async () => {
      const cache = await caches.open(ASSET_CACHE)
      const cached = await cache.match(request)
      if (cached) return cached
      const fresh = await fetch(request)
      if (fresh.ok) cache.put(request, fresh.clone()).catch(() => {})
      return fresh
    })())
  }
})

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let data = {}
    try {
      data = event.data ? event.data.json() : {}
    } catch {
      data = {}
    }
    const kind = typeof data?.kind === 'string' ? data.kind : ''
    const fallback = NOTICES[kind] ?? { title: 'Dayclose', body: 'Open Dayclose to see your update.' }
    let title = fallback.title
    let body = fallback.body
    const eventKey = typeof data?.event === 'string' && data.event ? data.event : `dayclose-${kind || 'notice'}`

    const saved = await readState()
    const ownerMatches = !saved?.owner || !data?.owner || saved.owner === data.owner
    const kindAllowed = !Array.isArray(saved?.kinds) || !kind || saved.kinds.includes(kind)

    if (ownerMatches && kind === 'chat' && data?.group) {
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const visibleClients = list.filter((client) => client.url.startsWith(self.location.origin) && client.visibilityState === 'visible')
      const viewingSameGroup = visibleClients.some((client) => {
        if (saved?.activeGroup === data.group) return true
        try {
          const url = new URL(client.url)
          if (url.pathname !== '/groups' || url.searchParams.get('list') === '1') return false
          const view = url.searchParams.get('view') ?? (url.searchParams.has('day') ? 'checkins' : 'chat')
          return view === 'chat' && url.searchParams.get('id') === data.group
        } catch {
          return false
        }
      })
      if (viewingSameGroup) {
        for (const client of visibleClients) {
          client.postMessage({ type: 'dayclose:chat-message', groupId: data.group })
        }
        const isApplePush = typeof saved?.endpoint === 'string' && saved.endpoint.includes('web.push.apple.com')
        if (!isApplePush) return
      }
    }

    // iOS 16.4+ Safari revokes subscriptions after silent push events, so always display a visible notification.
    if (ownerMatches && kindAllowed && kind === 'chat' && data?.push_id && data?.chat_access) {
      const preview = await fetchChatPreview(data.push_id, data.chat_access)
      if (preview) {
        title = preview.title
        body = preview.body
      }
    }

    await self.registration.showNotification(title, {
      body,
      icon: '/icons/dayclose-192.png',
      badge: '/icons/dayclose-192.png',
      tag: eventKey,
      renotify: false,
      data: {
        kind,
        event: eventKey,
        group: data?.group ?? null,
        owner: data?.owner ?? null,
        url: ownerMatches ? destinationUrl(data) : '/',
      },
    })
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const targetPath = typeof event.notification.data?.url === 'string'
    ? event.notification.data.url
    : destinationUrl(event.notification.data)
  const targetUrl = new URL(targetPath, self.location.origin).href

  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = list.find((client) => client.url.startsWith(self.location.origin))
    if (existing) {
      await existing.focus()
      existing.postMessage({ type: 'dayclose:navigate', url: targetPath })
      return
    }
    await self.clients.openWindow(targetUrl)
  })())
})

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const key = event.oldSubscription?.options?.applicationServerKey
      const nextSub = event.newSubscription ?? (key
        ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
        : null)
      const current = (await readState()) ?? {}
      await writeState({
        ...current,
        pendingSubscription: nextSub ? nextSub.toJSON() : null,
      })
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of list) {
        client.postMessage({ type: 'dayclose:subscription-changed' })
      }
    } catch {
      // Client refresh on next open reconciles subscription state.
    }
  })())
})
