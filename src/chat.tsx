import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MessageCircle, Send, Trophy } from 'lucide-react'
import { api, message } from './api'
import type { ChatMessage } from './model'
import { Avatar, Empty, Notice, PostCard, SectionTitle } from './ui'

const pageSize = 50
const refreshMs = 8_000
const messageTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function GroupChat({ groupId, userId }: { groupId: string; userId: string }) {
  const [cursors, setCursors] = useState<number[]>([])
  const before = cursors.at(-1)
  const [messages, setMessages] = useState<ChatMessage[]>()
  const [loadError, setLoadError] = useState('')
  const [sendError, setSendError] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [version, setVersion] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const pending = useRef<{ text: string; id: string }>(null)

  useEffect(() => {
    let active = true
    let requesting = false
    async function load() {
      if (requesting || document.visibilityState === 'hidden') return
      requesting = true
      try {
        const result = await api.groupChat(groupId, before)
        if (active) {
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
    return () => {
      active = false
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [groupId, before, version])

  useLayoutEffect(() => {
    if (messages && list.current && follow.current) list.current.scrollTop = list.current.scrollHeight
  }, [messages])

  async function send() {
    const text = body.trim()
    if (!text || sending) return
    const id = pending.current?.text === text ? pending.current.id : crypto.randomUUID()
    pending.current = { text, id }
    setSending(true)
    setSendError('')
    try {
      await api.sendMessage(groupId, text, id)
      pending.current = null
      setBody('')
      follow.current = true
      if (before) setCursors([])
      setVersion(value => value + 1)
    } catch (error) {
      setSendError(message(error))
    } finally {
      setSending(false)
    }
  }

  return <section className="panel chat-panel">
    <SectionTitle title="Group chat"><span className="spread-icon"><MessageCircle size={18} /></span></SectionTitle>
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
        <div className="chat-messages" ref={list} role="log" aria-label="Group messages" onScroll={event => {
          const element = event.currentTarget
          follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 72
        }}>
          {messages.map(item => <div className={`chat-message ${item.accomplishment ? 'accomplishment-message' : ''} ${item.sender_id === userId ? 'own-message' : ''}`} key={item.id}>
            <Avatar name={item.author} />
            <div className="chat-content">
              <div className="chat-byline"><strong>{item.author}</strong><time dateTime={item.created_at}>{messageTime.format(new Date(item.created_at))}</time></div>
              {item.accomplishment ? <>
                <span className="tag complete"><Trophy size={14} /> Accomplishment</span>
                <PostCard post={item.accomplishment} />
              </> : <p className="chat-bubble">{item.body}</p>}
            </div>
          </div>)}
        </div>}
    <form className="chat-composer" onSubmit={event => { event.preventDefault(); void send() }}>
      <label className="field">Message
        <textarea rows={2} maxLength={1000} placeholder="Write a message…" value={body} disabled={sending}
          onChange={event => setBody(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void send()
            }
          }} />
      </label>
      <button className="button primary" disabled={sending || !body.trim()}><Send size={17} />{sending ? 'Sending…' : 'Send'}</button>
    </form>
    {sendError && <Notice error>{sendError}</Notice>}
  </section>
}
