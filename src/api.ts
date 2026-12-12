import { createClient } from '@supabase/supabase-js'
import type { ChallengeDetails, ChatMessage, DevicePreferences, DeviceTotals, DeviceWeekTotals, Devices, Draft, EntryInput, Feed, Slot, Workspace } from './model'
import type { AvatarStyle, BadgeRule, Challenge, ChallengeInput, Goal, GoalKind, GroupChallenge, GroupChallengeMode, VisibleProfile, WeeklyRecap } from './model'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
export const supabase = url && key ? createClient(url, key, { auth: { flowType: 'pkce' } }) : null
export const localAuth = Boolean(url && /^(?:localhost|127\.0\.0\.1)$/.test(new URL(url).hostname))
const bucket = 'checkin-screenshots'

export function client() {
  if (!supabase) throw new Error('Connect a Supabase project to continue.')
  return supabase
}

export function message(error: unknown) {
  if (typeof error === 'object' && error && 'message' in error) return String(error.message)
  return 'Something went wrong. Please try again.'
}

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client().rpc(name, args)
  if (error) throw error
  return data as T
}

export const api = {
  workspace: () => rpc<Workspace>('workspace'),
  deviceScreenTime: (day: string) => rpc<DeviceTotals>('get_device_screen_time', { target_day: day }),
  deviceScreenTimeWeek: (weekEnd: string) => rpc<DeviceWeekTotals>('get_device_screen_time_week', { week_end: weekEnd }),
  devicePreferences: () => rpc<DevicePreferences>('get_device_preferences'),
  setDevicePreferences: (slot: Slot, visible: boolean, packages: string[], revision: number) =>
    rpc<void>('set_device_preferences', { target_slot: slot, share_device: visible, packages, expected_revision: revision }),
  registerWebPush: (installation: string, subscription: PushSubscriptionJSON | null, kinds: string[]) =>
    rpc<void>('register_web_push', { target_installation: installation, push_subscription: subscription, push_kinds: kinds }),
  setActivePushGroup: (installation: string, groupId: string | null) =>
    rpc<void>('set_active_push_group', { target_installation: installation, target_group: groupId }),
  saveSettings: (name: string, timezone: string, devices: Devices) =>
    rpc<void>('save_settings', { display_name: name, time_zone: timezone, device_names: devices }),
  createGroup: (name: string) => rpc<string>('create_group', { group_name: name }),
  createInvite: (id: string) => rpc<string>('create_invite', { target_group: id }),
  acceptInvite: (token: string) => rpc<string>('accept_invite', { invite_token: token }),
  removeMember: (group: string, user: string) =>
    rpc<void>('remove_member', { target_group: group, target_user: user }),
  groupFeed: (group: string, day: string) => rpc<Feed>('group_feed', { target_group: group, report_day: day }),
  groupInbox: () => rpc<{ group_id: string; preview: string | null; sent_at: string | null }[]>('group_inbox'),
  groupChat: (group: string, before?: number) =>
    rpc<ChatMessage[]>('get_group_chat', { target_group: group, before_message: before ?? null }),
  sendMessage: (group: string, body: string, clientId: string) =>
    rpc<void>('send_group_message', { target_group: group, message_body: body, client_message_id: clientId }),
  sendReply: (group: string, body: string, clientId: string, replyTo: number) =>
    rpc<void>('send_group_reply', { target_group: group, message_body: body, client_message_id: clientId, reply_to_message: replyTo }),
  poke: (group: string, recipient: string) => rpc<boolean>('poke_member', { target_group: group, recipient }),
  personalChallenges: () => rpc<Challenge[]>('personal_challenges'),
  startPersonalChallenge: (id: string, challenge: ChallengeInput) => rpc<string>('start_personal_challenge', {
    challenge_id: id, challenge_title: challenge.title, instructions: challenge.description,
    start_date: challenge.start, end_date: challenge.end, cap_minutes: challenge.cap, grace_count: challenge.grace,
  }),
  groupChallenges: (group: string) => rpc<GroupChallenge[]>('group_challenges', { target_group: group }),
  startGroupChallenge: (id: string, group: string, mode: GroupChallengeMode, challenge: ChallengeInput) => rpc<string>('start_group_challenge', {
    challenge_id: id, target_group: group, challenge_mode: mode, challenge_title: challenge.title, instructions: challenge.description,
    start_date: challenge.start, end_date: challenge.end, cap_minutes: challenge.cap, grace_count: challenge.grace,
  }),
  challengeDetails: (id: string, group?: string) => rpc<ChallengeDetails>('challenge_details',
    { target_id: id, ...(group ? { target_group: group } : {}) }),
  inviteDuel: (group: string, member: string, day: string) => rpc<string>('invite_duel', { target_group: group, recipient: member, duel_day: day }),
  respondDuel: (id: string, accept: boolean) => rpc<void>('respond_to_duel', { duel_id: id, accept }),
  goals: () => rpc<Goal[]>('personal_goals'),
  createGoal: (title: string, kind: GoalKind, target: number, day: string) =>
    rpc<void>('create_goal', { goal_title: title, goal_kind: kind, goal_target: target, goal_day: day }),
  groupBadges: (group: string) => rpc<BadgeRule[]>('group_badges', { target_group: group }),
  createGroupBadge: (group: string, title: string, days: number) =>
    rpc<void>('create_group_badge', { target_group: group, badge_title: title, days_required: days }),
  viewProfile: (id: string) => rpc<VisibleProfile | null>('view_profile', { target_user: id }),
  updateProfile: (visible: boolean, style: AvatarStyle, path: string | null) =>
    rpc<string | null>('update_profile', { visible, avatar: style, image_path: path }),
  recap: (week: string) => rpc<WeeklyRecap>('weekly_recap', { week_start: week }),
  shareRecap: (group: string, week: string) =>
    rpc<boolean>('share_weekly_recap', { target_group: group, week_start: week }),
  async uploadAvatar(path: string, image: Blob) {
    const { error } = await client().storage.from('profile-avatars').upload(path, image, { contentType: 'image/jpeg' })
    if (error) throw error
  },
  async downloadAvatar(path: string) {
    const { data, error } = await client().storage.from('profile-avatars').download(path)
    if (error) throw error
    return data
  },
  async removeAvatar(path: string) {
    const { error } = await client().storage.from('profile-avatars').remove([path])
    if (error) console.warn('Avatar cleanup failed', error.message)
  },
  openCheckin: (day: string) => rpc<Draft>('open_checkin', { report_day: day }),
  saveCheckin: (draft: Draft, entries: EntryInput[]) => rpc<string[]>('save_checkin', {
    target_id: draft.id, expected_revision: draft.revision, items: entries,
  }),
  publishCheckin: (draft: Draft, entries: EntryInput[], group: string) => rpc<string[]>('publish_checkin', {
    target_id: draft.id, expected_revision: draft.revision, items: entries, group_ids: [group],
  }),
  shareCheckinToGroup: (id: string, group: string) =>
    rpc<void>('share_checkin_to_group', { target_id: id, target_group: group }),
  setCheckinGroups: (id: string, groups: string[]) =>
    rpc<void>('set_checkin_groups', { target_id: id, group_ids: groups }),
  deleteCheckin: (id: string) => rpc<string[]>('delete_checkin', { target_id: id }),
  async upload(path: string, screenshot: Blob) {
    const { error } = await client().storage.from(bucket).upload(path, screenshot, { contentType: 'image/jpeg' })
    if (error) throw error
  },
  async download(path: string) {
    const { data, error } = await client().storage.from(bucket).download(path)
    if (error) throw error
    return data
  },
  async removeFiles(paths: string[]) {
    if (!paths.length) return
    const { error } = await client().storage.from(bucket).remove(paths)
    if (error) console.warn('Screenshot cleanup failed', error.message)
  },
}
