import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Bell, ChevronDown, Plus, Reply, Send, Swords, Trophy, X } from 'lucide-react'
import { api, message, supabase } from './api'
import { setActiveChatGroup } from './notifications'
import { durationLabel, formatDay, postTotal, shiftDay } from './model'
import type { ChatMessage, Duel, Member, Post } from './model'
import { PokeNote, RecapSummary } from './social'
import { ActionDialog, Avatar, CheckinDevices, Empty, Notice } from './ui'
import { useReturnLink, withReturn } from './navigation'

const pageSize = 50
const refreshMs = 4_000
const groupGapMs = 5 * 60_000
const typingThrottleMs = 2_000
const typingIdleMs = 3_200
const typingExpireMs = 4_500
const messageTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const dayDividerFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
type ChatAction = 'poke' | 'duel'

function localDayKey(iso: string) {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatDayDivider(iso: string) {
  const date = new Date(iso)
  const key = localDayKey(iso)
  const now = new Date()
  const todayKey = localDayKey(now.toISOString())
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (key === todayKey) return 'Today'
  if (key === localDayKey(yesterday.toISOString())) return 'Yesterday'
  return dayDividerFormat.format(date)
}

export function GroupChat({ groupId, userId, today, members = [], active = true, onActivity }: {
  groupId: string; userId: string; today: string; members?: Member[]; active?: boolean; onActivity: () => void
}) {
  const [cursors, setCursors] = useState<number[]>([])
  const before = cursors.at(-1)
  const [messages, setMessages] = useState<ChatMessage[]>()
  const [loadError, setLoadError] = useState('')
  const [sendError, setSendError] = useState('')
  const [newMessages, setNewMessages] = useState(false)
  const [body, setBody] = useState('')
  const [reply, setReply] = useState<NonNullable<ChatMessage['reply']>>()
  const [sending, setSending] = useState(false)
  const [version, setVersion] = useState(0)
  const [action, setAction] = useState<ChatAction>()
  const [typingUsers, setTypingUsers] = useState<Record<string, number>>({})
  const { pathname, search } = useLocation()
  const others = members.filter(member => member.id !== userId)
  const othersRef = useRef(others)
  othersRef.current = others
  const list = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const menu = useRef<HTMLDetailsElement>(null)
  const menuTrigger = useRef<HTMLElement>(null)
  const follow = useRef(true)
  const latestSeen = useRef<number>(null)
  const sendingRef = useRef(false)
  const pending = useRef<{ text: string; id: string; replyTo?: number }>(null)
  const channelRef = useRef<ReturnType<NonNullable<typeof supabase>['channel']> | null>(null)
  const channelJoinedRef = useRef(false)
  const bodyRef = useRef(body)
  bodyRef.current = body
  const typingSentAtRef = useRef(0)
  const typingTimerRef = useRef<number>(undefined)
  const focusMessage = new URLSearchParams(search).get('message')
  const focusedMessage = useRef<string>(null)

  useEffect(() => {
    let active = true
    let requesting = false
    async function load() {
      if (requesting || document.visibilityState === 'hidden') return
      requesting = true
      try {
        const result = await api.groupChat(groupId, before)
        if (active) {
          const latest = result.at(-1)
          if (before === undefined && latest !== undefined) {
            if (!follow.current && latestSeen.current !== null && latest.id > latestSeen.current) setNewMessages(true)
            if (latestSeen.current !== null && latest.id > latestSeen.current) {
              setTypingUsers(current => {
                if (!(latest.sender_id in current)) return current
                const next = { ...current }
                delete next[latest.sender_id]
                return next
              })
            }
            latestSeen.current = latest.id
          }
          setMessages(result)
          setLoadError('')
        }
      } catch (error) {
        if (active) {
          setMessages(undefined)
          setLoadError(message(error))
        }
      } finally {
        requesting = false
      }
    }
    void load()
    const interval = window.setInterval(() => void load(), refreshMs)
    const visibility = () => void load()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('focus', visibility)
    return () => {
      active = false
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('focus', visibility)
    }
  }, [groupId, before, version])

  const emitTyping = (active: boolean) => {
    window.clearTimeout(typingTimerRef.current)
    typingTimerRef.current = undefined
    const channel = channelRef.current
    if (!channel || !channelJoinedRef.current) return

    if (!active) {
      if (typingSentAtRef.current === 0) return
      typingSentAtRef.current = 0
      void channel.send({ type: 'broadcast', event: 'typing', payload: { userId, typing: false } })
      return
    }

    const now = Date.now()
    if (now - typingSentAtRef.current >= typingThrottleMs) {
      typingSentAtRef.current = now
      void channel.send({ type: 'broadcast', event: 'typing', payload: { userId, typing: true } })
    }
    typingTimerRef.current = window.setTimeout(() => {
      typingSentAtRef.current = 0
      if (channelJoinedRef.current) {
        void channelRef.current?.send({ type: 'broadcast', event: 'typing', payload: { userId, typing: false } })
      }
    }, typingIdleMs)
  }

  useEffect(() => {
    setTypingUsers({})
    typingSentAtRef.current = 0
    channelJoinedRef.current = false
    if (!supabase) return

    const channel = supabase
      .channel(`group-chat:${groupId}`, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        const senderId = typeof payload?.userId === 'string' ? payload.userId : ''
        if (!senderId || senderId === userId) return
        if (!othersRef.current.some(member => member.id === senderId)) return
        if (payload?.typing === true) {
          setTypingUsers(current => ({ ...current, [senderId]: Date.now() + typingExpireMs }))
        } else {
          setTypingUsers(current => {
            if (!(senderId in current)) return current
            const next = { ...current }
            delete next[senderId]
            return next
          })
        }
      })
      .subscribe(status => {
        channelJoinedRef.current = status === 'SUBSCRIBED'
        if (status === 'SUBSCRIBED' && bodyRef.current.trim().length > 0) {
          emitTyping(true)
        }
      })

    channelRef.current = channel
    const onHidden = () => {
      if (document.visibilityState === 'hidden') emitTyping(false)
    }
    document.addEventListener('visibilitychange', onHidden)

    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      emitTyping(false)
      channelJoinedRef.current = false
      channelRef.current = null
      void supabase?.removeChannel(channel)
    }
  }, [groupId, userId])

  useEffect(() => {
    if (!active) {
      void setActiveChatGroup(userId, null)
      return
    }
    const syncActive = () => {
      void setActiveChatGroup(userId, document.visibilityState === 'visible' ? groupId : null)
    }
    const clearActive = () => {
      void setActiveChatGroup(userId, null)
    }
    syncActive()
    const heartbeat = window.setInterval(syncActive, 40_000)
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'dayclose:chat-message' && event.data?.groupId === groupId) {
        setVersion(value => value + 1)
      }
    }
    document.addEventListener('visibilitychange', syncActive)
    window.addEventListener('pagehide', clearActive)
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage)
    }
    return () => {
      window.clearInterval(heartbeat)
      document.removeEventListener('visibilitychange', syncActive)
      window.removeEventListener('pagehide', clearActive)
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage)
      }
      clearActive()
    }
  }, [groupId, userId, active])

  const hasTyping = Object.keys(typingUsers).length > 0
  useEffect(() => {
    if (!hasTyping) return
    const timer = window.setInterval(() => {
      const now = Date.now()
      setTypingUsers(current => {
        let changed = false
        const next: Record<string, number> = {}
        for (const [id, until] of Object.entries(current)) {
          if (until > now) next[id] = until
          else changed = true
        }
        return changed ? next : current
      })
    }, 500)
    return () => window.clearInterval(timer)
  }, [hasTyping])

  const typingNames = others
    .filter(member => (typingUsers[member.id] ?? 0) > Date.now())
    .map(member => member.name)

  useLayoutEffect(() => {
    if ((messages || typingNames.length > 0) && list.current && follow.current) {
      list.current.scrollTop = list.current.scrollHeight
    }
  }, [messages, typingNames.length])

  useEffect(() => {
    if (focusMessage && focusedMessage.current !== focusMessage && messages?.some(item => String(item.id) === focusMessage)) {
      const target = document.getElementById(`message-${focusMessage}`)
      if (target) {
        focusedMessage.current = focusMessage
        follow.current = false
        target.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [focusMessage, messages])

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [])

  function showLatest() {
    follow.current = true
    setNewMessages(false)
    setCursors([])
    setVersion(value => value + 1)
    onActivity()
  }

  async function send() {
    const text = body.trim()
    if (!text || sendingRef.current) return
    const previousBody = body
    const previousReply = reply
    const replyTo = previousReply?.id
    const id = pending.current?.text === text && pending.current.replyTo === replyTo ? pending.current.id : crypto.randomUUID()
    pending.current = { text, id, replyTo }
    sendingRef.current = true
    setSending(true)
    setSendError('')
    setBody('')
    setReply(undefined)
    emitTyping(false)
    composer.current?.focus({ preventScroll: true })
    try {
      if (replyTo !== undefined) await api.sendReply(groupId, text, id, replyTo)
      else await api.sendMessage(groupId, text, id)
      pending.current = null
      showLatest()
    } catch (error) {
      setSendError(message(error))
      setBody(current => current || previousBody)
      if (previousReply) setReply(current => current ?? previousReply)
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  function closeAction() {
    setAction(undefined)
    window.requestAnimationFrame(() => menuTrigger.current?.focus())
  }

  function openAction(next: ChatAction) {
    if (menu.current) menu.current.open = false
    setAction(next)
  }

  return <section className="chat-panel" aria-label="Group chat">
    <div className="chat-transcript" role="log" aria-label="Group messages" ref={list} onScroll={event => {
      const element = event.currentTarget
      follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 72
      if (follow.current) setNewMessages(false)
    }}>
    <div className="chat-navigation">
      {messages?.length === pageSize && <button className="text-link" onClick={() => {
        follow.current = true
        setMessages(undefined)
        setCursors(current => [...current, messages[0].id])
      }}>Older messages</button>}
      {before && <button className="text-link" onClick={() => {
        follow.current = true
        setMessages(undefined)
        setCursors(current => current.slice(0, -1))
      }}>Newer messages</button>}
    </div>
    {loadError ? <Notice error>{loadError}</Notice> : !messages ? <Notice>Loading messages…</Notice> :
      messages.length === 0 ? <Empty>{before ? 'No earlier messages.' : 'No messages yet. Say hello or share a check-in from your profile.'}</Empty> :
        <div className="chat-messages">
          {messages.map((item, index) => {
            const prev = index > 0 ? messages[index - 1] : undefined
            const next = index < messages.length - 1 ? messages[index + 1] : undefined
            const dayKey = localDayKey(item.created_at)
            const prevDayKey = prev ? localDayKey(prev.created_at) : ''
            const nextDayKey = next ? localDayKey(next.created_at) : ''
            const newDay = dayKey !== prevDayKey

            const own = item.sender_id === userId && !item.accomplishment
            const isCard = Boolean(item.accomplishment || item.activity)
            const prevOwn = prev ? (prev.sender_id === userId && !prev.accomplishment) : false
            const nextOwn = next ? (next.sender_id === userId && !next.accomplishment) : false
            const samePrev = Boolean(
              prev
              && !newDay
              && prev.sender_id === item.sender_id
              && prevOwn === own
              && !prev.activity
              && !item.activity
              && (Date.parse(item.created_at) - Date.parse(prev.created_at)) <= groupGapMs,
            )
            const sameNext = Boolean(
              next
              && nextDayKey === dayKey
              && next.sender_id === item.sender_id
              && nextOwn === own
              && !next.activity
              && !item.activity
              && (Date.parse(next.created_at) - Date.parse(item.created_at)) <= groupGapMs,
            )

            const startsGroup = !samePrev
            const endsGroup = !sameNext
            const canReply = Boolean((!item.activity && item.body) || item.accomplishment)
            const replyButton = canReply && <button
              type="button"
              className="icon-button chat-reply-action"
              aria-label={`Reply to ${item.author}’s message`}
              title="Reply"
              onClick={() => {
                setReply({ id: item.id, author: item.author, preview: item.accomplishment ? 'Shared an accomplishment' : item.body!.slice(0, 160) })
                composer.current?.focus()
              }}
            ><Reply size={14} /></button>

            const timeStamp = <time className="chat-time" dateTime={item.created_at} title={new Date(item.created_at).toLocaleString()}>
              {messageTime.format(new Date(item.created_at))}
            </time>

            return <div key={item.id} className="chat-entry-wrap">
              {newDay && <div className="chat-day-divider"><span>{formatDayDivider(item.created_at)}</span></div>}
              <div
                className={`chat-message ${item.accomplishment ? 'accomplishment-message' : ''} ${own ? 'own-message' : ''} ${startsGroup ? 'group-start' : 'group-continued'} ${endsGroup ? 'group-end' : ''}`}
                id={`message-${item.id}`}
                tabIndex={-1}
              >
                {!own && (startsGroup ? (
                  <Link className="chat-avatar-link" to={withReturn(`/profile/${item.sender_id}`, pathname + search)} aria-label={`View ${item.author}’s profile`}>
                    <Avatar name={item.author} appearance={item} />
                  </Link>
                ) : <span className="chat-avatar-spacer" aria-hidden="true" />)}
                <div className="chat-content">
                  <div className="chat-bubble-row">
                    {own && replyButton}
                    {isCard ? <div className="chat-card-box">
                      {!own && startsGroup && <div className="chat-sender-row">
                        <Link className="chat-sender-name" to={withReturn(`/profile/${item.sender_id}`, pathname + search)}>{item.author}</Link>
                      </div>}
                      {item.reply && <blockquote className="chat-quote"><strong>{item.reply.author}</strong><p>{item.reply.preview}</p></blockquote>}
                      {item.accomplishment ? <SharedCheckin post={item.accomplishment} />
                        : item.activity?.kind === 'poke' ? <PokeNote day={item.activity.day} targetId={item.activity.target_id} name={item.activity.target_name} viewer={userId} groupId={groupId} />
                        : item.activity?.kind === 'group_challenge' ? <div className="chat-event"><Trophy size={16} /><div>
                          <strong>{item.activity.title}</strong>
                          <Link className="text-link" to={`/groups?id=${groupId}&view=challenges`}>View group challenge</Link>
                        </div></div>
                        : item.activity?.kind === 'recap' ? <details className="chat-checkin chat-recap">
                          <summary><span className="chat-checkin-icon"><Trophy size={16} /></span><span><strong>Weekly recap</strong></span>
                            <ChevronDown className="checkin-chevron" size={15} /></summary>
                          <RecapSummary recap={item.activity} />
                        </details>
                          : item.activity?.kind === 'duel' ? <DuelNote duel={item.activity} userId={userId} today={today} onRespond={showLatest} /> : null}
                      <div className="chat-card-meta">{timeStamp}</div>
                    </div> : <div className="chat-bubble">
                      {!own && startsGroup && <div className="chat-sender-row">
                        <Link className="chat-sender-name" to={withReturn(`/profile/${item.sender_id}`, pathname + search)}>{item.author}</Link>
                      </div>}
                      {item.reply && <blockquote className="chat-quote"><strong>{item.reply.author}</strong><p>{item.reply.preview}</p></blockquote>}
                      <div className="chat-bubble-body">
                        <span className="chat-bubble-text">{item.body}</span>
                        {timeStamp}
                      </div>
                    </div>}
                    {!own && replyButton}
                  </div>
                </div>
              </div>
            </div>
          })}
        </div>}
    {typingNames.length > 0 && <div className="chat-typing" role="status" aria-live="polite">
      <span className="chat-typing-dots" aria-hidden="true"><i /><i /><i /></span>
      <span>{typingNames.length === 1
        ? `${typingNames[0]} is typing`
        : typingNames.length === 2
          ? `${typingNames[0]} and ${typingNames[1]} are typing`
          : `${typingNames.length} people are typing`}</span>
    </div>}
    </div>
    <div className="chat-dock">
      {newMessages && !before && <button className="text-link" onClick={() => {
        if (list.current) list.current.scrollTop = list.current.scrollHeight
        showLatest()
      }}>Jump to new messages <ChevronDown size={15} /></button>}
      {sendError && <Notice error>{sendError}</Notice>}
      {reply && <div className="chat-reply-draft">
        <blockquote className="chat-quote"><strong>Replying to {reply.author}</strong><p>{reply.preview}</p></blockquote>
        <button type="button" className="icon-button" aria-label="Cancel reply" disabled={sending} onClick={() => setReply(undefined)}><X size={17} /></button>
      </div>}
      <form className="chat-composer" onSubmit={event => { event.preventDefault(); void send() }}>
        {others.length > 0 && <details className="chat-actions" ref={menu} onKeyDown={event => {
          if (event.key === 'Escape' && menu.current?.open) {
            menu.current.open = false
            menuTrigger.current?.focus()
          }
        }}>
          <summary className="icon-button" aria-label="Chat actions" title="Chat actions" ref={menuTrigger}><Plus size={20} /></summary>
          <div className="chat-action-list">
            <button type="button" onClick={() => openAction('poke')}><Bell size={16} /> Poke someone</button>
            <button type="button" onClick={() => openAction('duel')}><Swords size={16} /> Start duel</button>
          </div>
        </details>}
        <textarea ref={composer} rows={1} maxLength={1000} aria-label="Message" placeholder="Write a message…" value={body}
          onChange={event => {
            const next = event.target.value
            setBody(next)
            emitTyping(next.trim().length > 0)
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void send()
            }
          }} />
        <button
          type="submit"
          className="button primary chat-send"
          aria-label="Send"
          title="Send"
          disabled={sending || !body.trim()}
          onPointerDown={event => event.preventDefault()}
          onMouseDown={event => event.preventDefault()}
        ><Send size={17} /></button>
      </form>
    </div>
    {action && <ChatActionDialog action={action} groupId={groupId} today={today} members={others} onClose={closeAction}
      onSent={() => { closeAction(); showLatest() }} />}
  </section>
}

function SharedCheckin({ post }: { post: Post }) {
  return <details className="chat-checkin">
    <summary><span className="chat-checkin-icon"><Trophy size={16} /></span>
      <span><strong>Accomplishment</strong><small>{formatDay(post.day, { month: 'short', day: 'numeric', year: 'numeric' })}</small></span>
      <strong>{post.entries.length ? durationLabel(postTotal(post)) : '—'}</strong><ChevronDown className="checkin-chevron" size={15} />
    </summary>
    <CheckinDevices entries={post.entries} />
  </details>
}

function ChatActionDialog({ action, groupId, today, members, onClose, onSent }: {
  action: ChatAction; groupId: string; today: string; members: Member[]; onClose: () => void; onSent: () => void
}) {
  const [recipient, setRecipient] = useState(members.length === 1 ? members[0].id : '')
  const [day, setDay] = useState(today)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const duel = action === 'duel'
  return <ActionDialog title={duel ? 'Start duel' : 'Poke someone'} busy={busy} onClose={onClose}>
    <form className="dialog-form" onSubmit={async event => {
      event.preventDefault()
      setBusy(true)
      setError('')
      try {
        if (duel) await api.inviteDuel(groupId,recipient,day)
        else if (!(await api.poke(groupId,recipient))) {
          setError('You already poked this member today.')
          return
        }
        onSent()
      } catch (error) { setError(message(error)) }
      finally { setBusy(false) }
    }}>
      <label className="field">{duel ? 'Duel opponent' : 'Ask for a check-in'}
        <select required value={recipient} onChange={event => setRecipient(event.target.value)}>
          <option value="">Choose a member</option>{members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></label>
      {duel && <>
        <label className="field">Duel date<input type="date" required min={today} max={shiftDay(today,365)} value={day}
          onChange={event => setDay(event.target.value)} /></label>
        <p className="helper">The duel is complete once both people check in for that date.</p>
      </>}
      {error && <Notice error>{error}</Notice>}
      <button className="button primary" disabled={!recipient || busy}>{busy ? 'Sending…' : duel ? 'Send duel' : 'Send poke'}</button>
    </form>
  </ActionDialog>
}

function DuelNote({ duel, userId, today, onRespond }: { duel: Duel; userId: string; today: string; onRespond: () => void }) {
  const checkin = useReturnLink(`/check-in?day=${duel.start_day}`)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const label = { pending: 'Invitation', accepted: 'Accepted', completed: 'Duel completed', declined: 'Declined', expired: 'Expired' }
  const canLog = (duel.creator_id === userId && !duel.creator_done) || (duel.participant_id === userId && !duel.participant_done)
  async function respond(accept: boolean) {
    setBusy(true)
    setError('')
    try {
      await api.respondDuel(duel.id,accept)
      onRespond()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <div className="challenge-entry chat-duel">
    <div className="challenge-entry-heading"><strong><Swords size={16} /> Duel</strong>
      <span className={`tag ${duel.status === 'completed' ? 'complete' : 'quiet'}`}>{label[duel.status]}</span></div>
    <p>{duel.creator} and {duel.participant} · {formatDay(duel.start_day)}
      {duel.end_day !== duel.start_day && ` – ${formatDay(duel.end_day)}`}</p>
    {duel.status === 'accepted' && <p className="muted">{Number(duel.creator_done) + Number(duel.participant_done)}/2 checked in
      {canLog && duel.start_day <= today && <> · <Link className="text-link" to={checkin}>Open duel check-in</Link></>}</p>}
    {duel.status === 'pending' && duel.participant_id === userId && <div className="action-row">
      <button className="button primary" disabled={busy} onClick={() => void respond(true)}>Accept duel</button>
      <button className="button secondary" disabled={busy} onClick={() => void respond(false)}>Decline duel</button>
    </div>}
    {error && <Notice error>{error}</Notice>}
  </div>
}
