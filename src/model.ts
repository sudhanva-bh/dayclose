export const slots = ['phone', 'tab', 'laptop'] as const
export type Slot = typeof slots[number]
export const slotLabels: Record<Slot, string> = { phone: 'Phone', tab: 'Tab', laptop: 'Laptop' }
export type Devices = Partial<Record<Slot, string>>
export type Profile = { name: string; timezone: string }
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
  revision: number
  entries: Entry[]
}
export type Draft = Post & { group_ids: string[]; uploads: Devices }
export type ProfilePost = Post & { group_ids: string[] }
export type Member = { id: string; name: string }
export type Feed = { members: Member[]; posts: Post[] }
export type ChatMessage = {
  id: number
  sender_id: string
  author: string
  body: string | null
  created_at: string
  accomplishment: Post | null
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

export function dateHintMatches(hint: string, day: string) {
  const date = new Date(day + 'T12:00:00Z')
  const month = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' }).format(date)
  const specific = hint.match(/\b(\d{1,2})\s+([A-Za-z]{3,})\b|\b([A-Za-z]{3,})\s+(\d{1,2})\b/)
  if (!specific) return true
  const name = (specific[2] ?? specific[3]).slice(0, 3).toLowerCase()
  if (!['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].includes(name)) return true
  const number = specific[1] ?? specific[4]
  return name === month.toLowerCase() && Number(number) === date.getUTCDate()
}
