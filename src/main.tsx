import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { ArrowLeft, ArrowRight, CalendarDays, House, LockKeyhole, ScanLine, Target, UserRound, Users } from 'lucide-react'
import { api, client, localAuth, message, supabase } from './api'
import { clearWebPush, refreshWebPush, registerServiceWorker } from './notifications'
import { Checkin } from './checkin'
import { ChallengeDetailPage, ChallengePresetPage, ChallengesPage } from './challenges'
import { localClock, shiftDay } from './model'
import type { Workspace } from './model'
import { Groups, Join, Profile, Settings, Today, validDay } from './pages'
import { PublicProfile } from './profile-social'
import { Avatar, Notice } from './ui'
import { returnDestination } from './navigation'
import './style.css'
import './dashboard.css'
import './social.css'

function Brand() {
  return <Link to="/" className="brand"><img className="brand-icon" src="/icons/dayclose-180.png" alt="" width={39} height={39} /><span>dayclose<span>.</span></span></Link>
}

function ProfileRoute({ userId, today }: { userId: string; today: string }) {
  const { profileId } = useParams()
  const { search } = useLocation()
  const back = returnDestination(search) ?? { to: '/groups', label: 'Groups' }
  if (profileId === userId) return <Navigate to={`/profile${search}`} replace />
  return <>
    <Link className="text-link back-link" to={back.to} replace><ArrowLeft size={16} /> Back to {back.label}</Link>
    {profileId && /^[0-9a-f-]{36}$/i.test(profileId) ? <PublicProfile key={profileId} profileId={profileId} today={today} />
      : <Notice error>Profile not found.</Notice>}
  </>
}

function Login() {
  const location = useLocation()
  const invite = new URLSearchParams(location.search).get('invite')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [register, setRegister] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function google() {
    setBusy(true)
    setError('')
    try {
      const { error } = await client().auth.signInWithOAuth({
        provider: 'google', options: { redirectTo: window.location.origin + location.pathname + location.search },
      })
      if (error) throw error
    } catch (error) {
      setBusy(false)
      setError(message(error))
    }
  }

  return <main className="login-screen">
    <header><Brand /></header>
    <div className="login-layout">
      <section className="login-intro">
        <p className="eyebrow">A DAILY SCREEN-TIME CHECK-IN</p>
        <h1>Screen time,<br />shared with friends<span>.</span></h1>
        <p>Upload your daily screenshot, confirm your total, and see how your friends’ day went.</p>
        <div className="login-feature"><ScanLine size={20} /> Screenshots read on your device</div>
        <div className="login-feature"><LockKeyhole size={20} /> Shared only with groups you choose</div>
      </section>
      <section className="panel login-panel">
        <span className="login-icon"><Users size={26} /></span>
        <h2>{invite ? 'Join your friend' : 'Welcome to Dayclose'}</h2>
        <p className="muted">{invite ? 'Sign in to accept your private group invite.' : 'Sign in to start your daily check-in.'}</p>
        {!supabase ? <Notice>Local setup is needed. Set the Supabase URL and publishable key in <code>.env.local</code>.</Notice>
          : localAuth ? <form onSubmit={async event => {
            event.preventDefault()
            setBusy(true)
            setError('')
            try {
              const { error } = register ? await client().auth.signUp({ email, password }) :
                await client().auth.signInWithPassword({ email, password })
              if (error) throw error
            } catch (error) {
              setError(message(error))
            } finally {
              setBusy(false)
            }
          }}>
            <label className="field">Local test email<input type="email" required autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} /></label>
            <label className="field">Password<input type="password" required minLength={6} autoComplete={register ? 'new-password' : 'current-password'}
              value={password} onChange={event => setPassword(event.target.value)} /></label>
            <button className="button primary full" disabled={busy}>{busy ? 'Working…' : register ? 'Create test account' : 'Sign in'} <ArrowRight size={17} /></button>
            <button type="button" className="text-link" onClick={() => { setRegister(!register); setError('') }}>
              {register ? 'Already have a test account?' : 'Create a local test account'}
            </button>
          </form>
            : <button className="button primary full" disabled={busy} onClick={() => void google()}>Continue with Google <ArrowRight size={17} /></button>}
        {error && <Notice error>{error}</Notice>}
      </section>
    </div>
  </main>
}

const navigation = [
  { href: '/', label: 'Today', icon: House },
  { href: '/check-in', label: 'Check in', icon: CalendarDays },
  { href: '/groups', label: 'Groups', icon: Users },
  { href: '/challenges', label: 'Challenges', icon: Target },
  { href: '/profile', label: 'Profile', icon: UserRound },
]

function SignedIn({ session }: { session: Session }) {
  const [workspace, setWorkspace] = useState<Workspace>()
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => new Date())
  const [query] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const [groupsLocation, setGroupsLocation] = useState('/groups')
  useEffect(() => {
    if (location.pathname === '/groups') setGroupsLocation(location.pathname + location.search)
  }, [location.pathname, location.search])
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const version = ++revision.current
    const next = await api.workspace()
    if (version === revision.current) { setWorkspace(next); setError('') }
  }, [])
  useEffect(() => {
    void registerServiceWorker()
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'dayclose:navigate' && typeof event.data.url === 'string') {
        navigate(event.data.url)
      } else if (event.data?.type === 'dayclose:subscription-changed') {
        void refreshWebPush(session.user.id).catch(() => {})
      }
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onMessage)
    }
    return () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onMessage)
      }
    }
  }, [navigate, session.user.id])
  useEffect(() => {
    const revalidate = () => {
      if (!document.hidden) {
        setNow(new Date())
        void refresh().catch(error => setError(message(error)))
        void refreshWebPush(session.user.id).catch(() => {})
      }
    }
    revalidate()
    const interval = window.setInterval(() => setNow(new Date()), 30_000)
    window.addEventListener('focus', revalidate)
    document.addEventListener('visibilitychange', revalidate)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', revalidate)
      document.removeEventListener('visibilitychange', revalidate)
    }
  }, [refresh, location.pathname, session.user.id])

  const profile = workspace?.profile
  const ready = Boolean(profile)
  useLayoutEffect(() => {
    if (ready && !location.hash) window.scrollTo(0, 0)
  }, [location.pathname, ready])
  useLayoutEffect(() => {
    if (ready && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [location.pathname, location.hash, ready])
  const { day: today, hour } = localClock(profile?.timezone ?? 'UTC', now)
  const checkinDay = hour === 0 ? shiftDay(today, -1) : today
  const day = validDay(query.get('day'), today)
  const name = profile?.name ?? session.user.user_metadata.full_name ?? 'Your account'

  return <div className="app-shell">
    <aside className="sidebar">
      <Brand />
      {profile && <nav aria-label="Main navigation">{navigation.map(({ href, label, icon: Icon }) =>
        <NavLink key={href} to={href === '/groups' ? groupsLocation : href} end={href === '/'}><Icon size={20} /><span>{label}</span></NavLink>
      )}</nav>}
      <div className="sidebar-bottom">
        <div className="sidebar-private"><LockKeyhole size={16} /> Private groups</div>
        <Link className="profile-link" to={profile ? '/profile' : location.pathname}><Avatar name={name} appearance={profile ?? undefined} />
          <span><strong>{name}</strong><small>Your account</small></span>
        </Link>
      </div>
    </aside>
    <main className={`main-content ${location.pathname === '/groups' ? 'inbox-main' : ''}`} id="main">
      {error ? <><Notice error>{error}</Notice><button className="button secondary" onClick={() => {
        setError('')
        void refresh().catch(error => setError(message(error)))
      }}>Try again</button></> : !workspace ? <Notice>Loading Dayclose…</Notice>
        : !profile ? <Settings workspace={workspace} refresh={refresh} initialName={session.user.user_metadata.full_name} />
          : <Routes>
            <Route path="/" element={<Today workspace={workspace} today={today} hour={hour} checkinDay={checkinDay} userId={session.user.id} />} />
            <Route path="/check-in" element={day
              ? <Checkin key={day} day={day} today={today} workspace={workspace} refresh={refresh} />
              : <Navigate to={`/check-in?day=${checkinDay}`} replace />} />
            <Route path="/groups" element={<Groups workspace={workspace} today={today} userId={session.user.id} refresh={refresh} />} />
            <Route path="/challenges" element={<ChallengesPage today={today} />} />
            <Route path="/challenges/presets/:slug" element={<ChallengePresetPage key={location.pathname} today={today} />} />
            <Route path="/challenges/:challengeId" element={<ChallengeDetailPage key={location.pathname} today={today} timezone={profile.timezone} />} />
            <Route path="/groups/:groupId/challenges/presets/:slug" element={<ChallengePresetPage key={location.pathname} today={today} />} />
            <Route path="/groups/:groupId/challenges/:challengeId" element={<ChallengeDetailPage key={location.pathname} today={today} timezone={profile.timezone} />} />
            <Route path="/profile" element={<Profile workspace={workspace} today={today} hour={hour} refresh={refresh} userId={session.user.id} />} />
            <Route path="/profile/:profileId" element={<ProfileRoute userId={session.user.id} today={today} />} />
            <Route path="/history" element={<Navigate to="/profile?tab=history" replace state={location.state} />} />
            <Route path="/settings" element={<Settings workspace={workspace} refresh={refresh} userId={session.user.id} />} />
            <Route path="/join" element={<Join refresh={refresh} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>}
    </main>
  </div>
}

function App() {
  const [session, setSession] = useState<Session | null | undefined>(supabase ? undefined : null)
  useEffect(() => {
    void registerServiceWorker()
    if (!supabase) return
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') void clearWebPush(false)
      setSession(session)
    })
    return () => data.subscription.unsubscribe()
  }, [])
  if (session === undefined) return <main className="login-screen"><Brand /><Notice>Connecting to Dayclose…</Notice></main>
  return session ? <SignedIn key={session.user.id} session={session} /> : <Login />
}

createRoot(document.getElementById('root')!).render(<BrowserRouter><App /></BrowserRouter>)
