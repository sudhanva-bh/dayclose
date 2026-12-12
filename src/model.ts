export const slots = ['phone', 'tab', 'laptop'] as const
export type Slot = typeof slots[number]
export const slotLabels: Record<Slot, string> = { phone: 'Phone', tab: 'Tab', laptop: 'Laptop' }
export type Devices = Partial<Record<Slot, string>>
export const avatarStyles = ['initials', 'leaf', 'moon', 'spark', 'flame'] as const
export type AvatarStyle = typeof avatarStyles[number]
export type Appearance = { avatar_style?: AvatarStyle; avatar_path?: string | null }
export type Profile = Appearance & { name: string; timezone: string; profile_visible: boolean }
export type Badge = { title: string; source: string }
export type BadgeRule = { id: string; title: string; streak_days: number }
export type VisibleProfile = Appearance & {
  id: string; name: string; badges: Badge[]; auto_sync?: boolean
  usage: { day: string; minutes: number; qualifies: boolean; checkin_timing?: CheckinTiming }[]
}
export type GoalKind = 'days' | 'minutes'
export type Goal = { id: string; title: string; kind: GoalKind; target: number; start_day: string; progress: number | null }
export type WeeklyRecap = {
  kind: 'recap'; week_start: string; days: number; previous_days: number; average: number | null; previous_average: number | null
}
export type Poke = { kind: 'poke'; target_id: string; target_name: string; day: string }
export type ChallengeInput = { title: string; description: string; start: string; end: string; cap: number; grace: number }
export type DeviceTotal = {
  minutes: number | null; is_final: boolean | null; estimated: boolean | null; connected: boolean
  productivity_minutes?: number | null; productivity_pending?: boolean
}
export type DeviceTotals = Partial<Record<Slot, DeviceTotal>>
export type DeviceWeekTotals = Record<string, DeviceTotals>
export type RecentApp = { package: string; name: string }
export type DevicePreference = {
  visible: boolean; connected: boolean; last_synced_at: string | null
  productivity_apps: string[]; productivity_revision: number
  available_apps?: RecentApp[] | null
}
export type DevicePreferences = Partial<Record<Slot, DevicePreference>>
export type CheckinTiming = 'on_time' | 'late' | 'not_applicable'
export type GroupChallengeMode = 'combined' | 'per_member'
export type Challenge = {
  id: string; title: string; description: string; start_day: string; end_day: string; deadline: string; daily_cap: number
  days_logged: number; days_met: number; days_over: number; grace_days: number; flexible_rules: boolean
  report_today: string; status: 'active' | 'completed' | 'missed' | 'incomplete'
}
export type GroupChallenge = Challenge & { mode: GroupChallengeMode; participant_count: number }
export type ChallengeDetails = (Challenge | GroupChallenge) & { days: { day: string; minutes: number; met: boolean }[] }
export type Duel = {
  kind: 'duel'; id: string; creator_id: string; participant_id: string; creator: string; participant: string
  start_day: string; end_day: string; creator_done: boolean; participant_done: boolean
  status: 'pending' | 'accepted' | 'declined' | 'completed' | 'expired'
}
export type Group = { id: string; name: string; owner_id: string }
export type EntryInput = { slot: Slot; minutes: number; object_key: string }
export type Entry = EntryInput & { device_name: string }
export type Post = {
  id: string
  day: string
  author: string
  owner_id: string
  published_at: string | null
  qualifies: boolean
  checkin_timing?: CheckinTiming
  revision: number
  entries: Entry[]
}
export type Draft = Post & { group_ids: string[]; uploads: Devices }
export type ProfilePost = Post & { group_ids: string[] }
export type Member = { id: string; name: string }
export type Feed = { members: Member[]; posts: Post[] }
export type ChatMessage = Appearance & {
  id: number
  sender_id: string
  author: string
  body: string | null
  created_at: string
  accomplishment: Post | null
  reply?: { id: number; author: string; preview: string } | null
  activity?: Poke | WeeklyRecap | Duel | { kind: 'group_challenge'; title: string } | null
}
export type Workspace = { profile: Profile | null; devices: Devices; groups: Group[]; posts: ProfilePost[]; storage_bytes: number }

export function localClock(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value
  return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) }
}

export function shiftDay(day: string, offset: number) {
  const date = new Date(day + 'T12:00:00Z')
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

export function formatDay(day: string, options: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric' }) {
  return new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'))
}

export function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours ? `${hours}h${rest ? ` ${rest}m` : ''}` : `${rest}m`
}

export function postTotal(post: Post) {
  return post.entries.reduce((total, entry) => total + entry.minutes, 0)
}

export function streaks(posts: Pick<Post, 'day' | 'qualifies'>[], today: string, hour: number) {
  const dates = new Set(posts.filter(post => post.qualifies).map(post => post.day))
  const yesterday = shiftDay(today, -1)
  let day = dates.has(today) ? today : yesterday
  if (day === yesterday && hour === 0 && !dates.has(yesterday)) day = shiftDay(yesterday, -1)
  let current = 0
  while (dates.has(day)) {
    current++
    day = shiftDay(day, -1)
  }
  let longest = 0
  let run = 0
  let previous: string | undefined
  for (const date of [...dates].sort()) {
    run = previous && shiftDay(previous, 1) === date ? run + 1 : 1
    longest = Math.max(longest, run)
    previous = date
  }
  return { current, longest }
}

const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']
const monthPattern = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?'
const datePattern = new RegExp(`\\b(?:(\\d{1,2})\\s+(${monthPattern})|(${monthPattern})\\s+(\\d{1,2}))(?:,?\\s+(\\d{4}))?\\b`, 'i')

function screenshotDateParts(hint: string) {
  const match = hint.match(datePattern)
  if (!match) return null
  return { month: months.indexOf((match[2] ?? match[3]).slice(0, 3).toLowerCase()) + 1,
    day: Number(match[1] ?? match[4]), year: match[5] ? Number(match[5]) : null }
}

export function dateHintMatches(hint: string, day: string) {
  const parts = screenshotDateParts(hint)
  if (!parts) return true
  const [year, month, date] = day.split('-').map(Number)
  return parts.month === month && parts.day === date && (parts.year === null || parts.year === year)
}

export function detectedReportDay(hint: string, today: string) {
  const parts = screenshotDateParts(hint)
  if (!parts) return null
  const latestYear = Number(today.slice(0, 4))
  const start = parts.year ?? latestYear
  const end = parts.year ?? Math.max(1, latestYear - 8)
  for (let year = start; year >= end && year >= 1; year--) {
    const day = [String(year).padStart(4, '0'), String(parts.month).padStart(2, '0'), String(parts.day).padStart(2, '0')].join('-')
    const date = new Date(day + 'T12:00:00Z')
    if (day <= today && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day) return day
  }
  return null
}
