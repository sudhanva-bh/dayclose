import { createClient } from '@supabase/supabase-js'
import type { Devices, Draft, EntryInput, Feed, Workspace } from './model'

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
  saveSettings: (name: string, timezone: string, devices: Devices) =>
    rpc<void>('save_settings', { display_name: name, time_zone: timezone, device_names: devices }),
  createGroup: (name: string) => rpc<string>('create_group', { group_name: name }),
  createInvite: (id: string) => rpc<string>('create_invite', { target_group: id }),
  acceptInvite: (token: string) => rpc<string>('accept_invite', { invite_token: token }),
  removeMember: (group: string, user: string) =>
    rpc<void>('remove_member', { target_group: group, target_user: user }),
  groupFeed: (group: string, day: string) => rpc<Feed>('group_feed', { target_group: group, report_day: day }),
  openCheckin: (day: string) => rpc<Draft>('open_checkin', { report_day: day }),
  publish: (draft: Draft, entries: EntryInput[], groups: string[]) => rpc<string[]>('publish_checkin', {
    target_id: draft.id, expected_revision: draft.revision, items: entries, group_ids: groups,
  }),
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
