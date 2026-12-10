import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { ArrowRight, CalendarDays, Clock3, House, LockKeyhole, Moon, ScanLine, Settings as SettingsIcon, Sun, UserRound, Users } from 'lucide-react'
import { api, client, localAuth, message, supabase } from './api'
import { Checkin } from './checkin'
import { localClock, shiftDay } from './model'
import type { Workspace } from './model'
import { Groups, Join, Profile, Settings, Today, validDay } from './pages'
import { Avatar, Notice } from './ui'
import './style.css'
import './theme.css'

type Theme = 'dark' | 'light'
type ThemeControl = { theme: Theme; toggleTheme: () => void }

function ThemeToggle({ theme, toggleTheme }: ThemeControl) {
  const next = theme === 'dark' ? 'light' : 'dark'
  return <button type="button" className="icon-button theme-toggle" aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`} onClick={toggleTheme}>
    {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
  </button>
}

function Brand() {
  return <Link to="/" className="brand"><span className="brand-icon"><Clock3 size={23} strokeWidth={2.15} /></span><span>dayclose<span>.</span></span></Link>
}

function Login(themeControl: ThemeControl) {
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
    <header className="login-top"><Brand /><ThemeToggle {...themeControl} /></header>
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
  { href: '/profile', label: 'Profile', icon: UserRound },
  { href: '/settings', label: 'Settings', icon: SettingsIcon },
]

function SignedIn({ session, ...themeControl }: { session: Session } & ThemeControl) {
  const [workspace, setWorkspace] = useState<Workspace>()
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => new Date())
  const [query] = useSearchParams()
  const location = useLocation()
  const refresh = useCallback(async () => { setWorkspace(await api.workspace()) }, [])
  useEffect(() => {
    void refresh().catch(error => setError(message(error)))
    const interval = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(interval)
  }, [refresh])

  const profile = workspace?.profile
  const { day: today, hour } = localClock(profile?.timezone ?? 'UTC', now)
  const checkinDay = hour === 0 ? shiftDay(today, -1) : today
  const day = validDay(query.get('day'), today)
  const name = profile?.name ?? session.user.user_metadata.full_name ?? 'Your account'

  return <div className="app-shell">
    <aside className="sidebar">
      <Brand />
      {profile && <nav aria-label="Main navigation">{navigation.map(({ href, label, icon: Icon }) =>
        <NavLink key={href} to={href} end={href === '/'}><Icon size={20} /><span>{label}</span></NavLink>
      )}</nav>}
      <div className="sidebar-bottom">
        <div className="sidebar-tools"><div className="sidebar-private"><LockKeyhole size={16} /> Private groups</div><ThemeToggle {...themeControl} /></div>
        <Link className="profile-link" to={profile ? '/profile' : location.pathname}><Avatar name={name} />
          <span><strong>{name}</strong><small>Your account</small></span>
        </Link>
      </div>
    </aside>
    <main className="main-content" id="main">
      {error ? <><Notice error>{error}</Notice><button className="button secondary" onClick={() => {
        setError('')
        void refresh().catch(error => setError(message(error)))
      }}>Try again</button></> : !workspace ? <Notice>Loading Dayclose…</Notice>
        : !profile ? <Settings workspace={workspace} refresh={refresh} initialName={session.user.user_metadata.full_name} />
          : <Routes>
            <Route path="/" element={<Today workspace={workspace} today={today} hour={hour} checkinDay={checkinDay} />} />
            <Route path="/check-in" element={day
              ? <Checkin key={day} day={day} today={today} workspace={workspace} refresh={refresh} />
              : <Navigate to={`/check-in?day=${checkinDay}`} replace />} />
            <Route path="/groups" element={<Groups workspace={workspace} today={today} userId={session.user.id} refresh={refresh} />} />
            <Route path="/profile" element={<Profile workspace={workspace} today={today} hour={hour} refresh={refresh} />} />
            <Route path="/history" element={<Navigate to="/profile" replace state={location.state} />} />
            <Route path="/settings" element={<Settings workspace={workspace} refresh={refresh} />} />
            <Route path="/join" element={<Join refresh={refresh} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>}
    </main>
  </div>
}

function App() {
  const [session, setSession] = useState<Session | null | undefined>(supabase ? undefined : null)
  const [theme, setTheme] = useState<Theme>(() => localStorage.getItem('dayclose-theme') === 'light' ? 'light' : 'dark')
  const toggleTheme = () => setTheme(current => current === 'dark' ? 'light' : 'dark')
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#10101a' : '#f7f5ef')
    localStorage.setItem('dayclose-theme', theme)
  }, [theme])
  useEffect(() => {
    if (!supabase) return
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setSession(session))
    return () => data.subscription.unsubscribe()
  }, [])
  if (session === undefined) return <main className="login-screen"><Brand /><Notice>Connecting to Dayclose…</Notice></main>
  return session ? <SignedIn key={session.user.id} session={session} theme={theme} toggleTheme={toggleTheme} />
    : <Login theme={theme} toggleTheme={toggleTheme} />
}

createRoot(document.getElementById('root')!).render(<BrowserRouter><App /></BrowserRouter>)
