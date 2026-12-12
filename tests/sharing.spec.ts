import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import type { ChatMessage, Draft, Feed } from '../src/model'
import { detectedReportDay, formatDay, shiftDay } from '../src/model'

const sample = 'examples/IMG-20261205-WA0001.jpg'
const password = 'local-test-only-1234'

async function register(page: Page, name: string) {
  await page.getByRole('button', { name: 'Create a local test account' }).click()
  await page.getByLabel('Local test email').fill(`${name.toLowerCase()}-${randomUUID()}@example.test`)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Create test account' }).click()
  await page.getByLabel('Display name').fill(name)
  await page.getByLabel('Timezone').selectOption('UTC')
  await page.getByPlaceholder('e.g. My iPad').fill('My tablet')
  await page.getByPlaceholder('e.g. Work laptop').fill('My laptop')
  await page.getByRole('button', { name: 'Get started' }).click()
}

async function attach(page: Page, slot: string, minutes: string) {
  await page.getByRole('button', { name: new RegExp(`^${slot}`) }).click()
  await page.getByLabel(`Choose ${slot} screenshot`).setInputFiles(sample)
  await expect(page.getByText('Saved to your draft')).toBeVisible()
  await page.getByLabel('Screen time in minutes').fill(minutes)
  await expect(page.getByText(/Reading on your device/)).toHaveCount(0)
  const keep = page.getByRole('button', { name: 'Keep selected date' })
  if (await keep.isVisible()) await keep.click()
}

test('profile check-ins stay private until shared and group members can chat', async ({ browser, baseURL }, testInfo) => {
  test.skip(!existsSync('.env.local') || !existsSync(sample), 'Requires local Supabase and the sample screenshots.')
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = Object.fromEntries(
    readFileSync('.env.local', 'utf-8').trim().split(/\r?\n/).map(line => {
      const [key, ...value] = line.split('=')
      return [key, value.join('=').replace(/^["']|["']$/g, '')]
    }),
  )
  test.skip(!url || !key || !/^http:\/\/(?:localhost|127\.0\.0\.1):/.test(url), 'Requires local Supabase credentials.')
  const a = await browser.newPage({ baseURL })
  const b = await browser.newPage({ baseURL })
  try {
    await a.goto('/')
    await register(a, 'Maya')
    await expect(a.getByRole('heading', { name: 'Hi, Maya.' })).toBeVisible()
    await a.screenshot({ path: testInfo.outputPath('today-desktop.png'), fullPage: true })
    await a.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Check in' }).click()
    const reportingDate = a.getByLabel('Reporting date')
    await reportingDate.fill((await reportingDate.getAttribute('max'))!)
    await attach(a, 'Phone', '120')
    await attach(a, 'Tab', '45')
    await attach(a, 'Laptop', '20')
    const day = await a.getByLabel('Reporting date').inputValue()
    await a.getByRole('button', { name: 'Save to profile' }).click()
    await expect(a.getByRole('heading', { name: 'Maya' })).toBeVisible()
    await expect(a.getByText('Check-in saved to your profile.')).toBeVisible()
    await expect(a.getByText('Private check-in')).toBeVisible()

    await a.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Groups' }).click()
    await a.getByRole('button', { name: 'New group' }).click()
    await a.getByLabel('Group name').fill('Evening group')
    await a.getByRole('button', { name: 'Create group' }).click()
    await a.getByRole('button', { name: 'Members', exact: true }).click()
    await a.getByRole('button', { name: 'Create invite link' }).click()
    const invite = await a.getByRole('textbox', { name: /Single-use link/ }).inputValue()
    const groupId = new URL(a.url()).searchParams.get('id')!
    await b.goto(invite)
    await register(b, 'Alex')
    await b.getByRole('button', { name: 'Accept invite' }).click()
    await expect(b.getByRole('heading', { name: 'Evening group' })).toBeVisible()

    function account(page: Page) {
      return page.evaluate(() => {
        const name = Object.keys(localStorage).find(key => key.endsWith('-auth-token'))
        return JSON.parse(localStorage.getItem(name!)!) as { access_token: string }
      })
    }
    function signedIn(token: string) {
      return createClient(url, key, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } })
    }
    const owner = signedIn((await account(a)).access_token)
    const member = signedIn((await account(b)).access_token)
    const outsider = createClient(url, key, { auth: { persistSession: false } })
    const { error: outsiderSignup } = await outsider.auth.signUp({ email: `outsider-${randomUUID()}@example.test`, password })
    expect(outsiderSignup).toBeNull()
    const { data: saved, error: openError } = await owner.rpc('open_checkin', { report_day: day })
    expect(openError).toBeNull()
    const phoneGrant = randomUUID()
    const { error: connectionError } = await owner.rpc('enable_android_screen_time', {
      sync_token: randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''),
      since_day: day, target_grant: phoneGrant, target_slot: 'phone',
    })
    expect(connectionError).toBeNull()
    await a.goto('/')
    await expect(a.getByText('Connected to Android sync', { exact: true })).toBeVisible()
    await a.goto(`/check-in?day=${shiftDay(day, -1)}`)
    await expect(a.getByText('Connected to Android sync', { exact: true })).toBeVisible()
    await expect(a.getByText('No synced total recorded for this date yet.')).toBeVisible()
    await expect(a.getByRole('link', { name: /Review saved entries/ })).toBeVisible()
    await expect(a.getByLabel('Choose Phone screenshot')).toHaveCount(0)
    await a.getByRole('button', { name: /^Tab/ }).click()
    await expect(a.getByLabel('Choose Tab screenshot')).toBeEnabled()
    const screenshot = (saved as Draft).entries.find(entry => entry.slot === 'phone')!.object_key
    expect(screenshot).toBeTruthy()
    expect((await owner.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()
    expect((await owner.rpc('disable_android_screen_time', { target_grant: phoneGrant })).error).toBeNull()
    expect((await owner.rpc('save_checkin', { target_id: (saved as Draft).id, expected_revision: (saved as Draft).revision,
      items: (saved as Draft).entries })).error?.message).toMatch(/locked/)
    expect((await member.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()
    await expect(b.getByText(/No messages yet/)).toBeVisible()

    await a.goto('/profile?tab=history')
    await a.getByRole('button', { name: 'Share as accomplishment' }).click()
    await a.getByRole('checkbox', { name: 'Evening group' }).check()
    await a.getByRole('button', { name: 'Share to group chat' }).click()
    await expect(a.getByText('Accomplishment shared in the selected group chats.')).toBeVisible()
    await expect(b.getByText('Accomplishment', { exact: true })).toBeVisible()
    await expect(b.getByText('3h 5m')).toBeVisible()
    await expect(b.getByRole('button', { name: 'Screenshot', exact: true })).toHaveCount(0)
    await b.getByText('Accomplishment', { exact: true }).click()
    await b.getByRole('button', { name: 'Screenshot', exact: true }).first().click()
    await expect(b.getByRole('dialog').getByRole('img')).toBeVisible()
    await b.getByRole('button', { name: 'Close screenshot' }).click()

    await b.getByLabel('Message', { exact: true }).fill('Nice check-in!')
    await b.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(b.getByRole('log').getByText('Nice check-in!')).toBeVisible()
    await a.goto(`/groups?id=${groupId}`)
    await expect(a.getByRole('log').getByText('Nice check-in!')).toBeVisible()
    await a.getByRole('button', { name: 'Reply to Alex’s message' }).click()
    await expect(a.getByText('Replying to Alex')).toBeVisible()
    await a.getByLabel('Message', { exact: true }).fill('Thanks, Alex.')
    await a.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(b.getByRole('log').getByText('Thanks, Alex.')).toBeVisible()
    await expect(b.getByRole('log').locator('blockquote').getByText('Nice check-in!')).toBeVisible()

    const aId = (saved as Draft).owner_id
    await b.getByRole('link', { name: 'View Maya’s profile' }).first().click()
    await expect(b.getByRole('heading', { name: 'Maya' })).toBeVisible()
    await b.getByRole('link', { name: 'Back to Groups', exact: true }).click()
    await expect(b.getByRole('log').getByText('Thanks, Alex.')).toBeVisible()
    await b.getByRole('link', { name: 'View Maya’s profile' }).first().click()
    await a.goto('/profile')
    await a.getByRole('button', { name: 'Customize profile' }).click()
    await a.getByLabel('Allow signed-in members to view my profile').uncheck()
    await a.getByRole('button', { name: 'Save profile' }).click()
    await expect(a.getByText('Profile updated.')).toBeVisible()
    await b.reload()
    await expect(b.getByRole('heading', { name: 'Private profile' })).toBeVisible()
    await a.goto(`/groups?id=${groupId}`)
    const transcript = a.getByRole('log')
    const bounds = await transcript.boundingBox()
    await a.getByLabel('Chat actions').click()
    await a.getByRole('button', { name: 'Poke someone' }).click()
    await expect(a.getByRole('dialog', { name: 'Poke someone' })).toBeVisible()
    expect(await transcript.boundingBox()).toEqual(bounds)
    await a.getByLabel('Ask for a check-in').selectOption({ label: 'Alex' })
    await a.getByRole('button', { name: 'Send poke' }).click()
    await expect(a.getByRole('dialog', { name: 'Poke someone' })).toHaveCount(0)
    await expect(transcript.getByText('Check-in requested from Alex')).toBeVisible()
    await b.goto(`/groups?id=${groupId}`)
    await expect(b.getByRole('link', { name: 'Share check-in' })).toBeVisible()

    await a.getByLabel('Chat actions').click()
    await a.getByRole('button', { name: 'Start duel' }).click()
    await expect(a.getByRole('dialog', { name: 'Start duel' })).toBeVisible()
    await a.getByLabel('Duel opponent').selectOption({ label: 'Alex' })
    await a.getByRole('button', { name: 'Send duel' }).click()
    await b.getByRole('button', { name: 'Accept duel' }).click()
    await expect(b.getByText('Accepted', { exact: true })).toBeVisible()

    await a.getByRole('button', { name: 'Challenges', exact: true }).click()
    await a.getByRole('button', { name: 'New group challenge' }).click()
    await a.getByLabel('Challenge title').fill('Group daily cap')
    await a.getByLabel('Daily cap (minutes)').fill('400')
    await a.getByRole('button', { name: 'Create challenge', exact: true }).click()
    await expect(a.getByText('Group challenge created.')).toBeVisible()
    await expect(b.getByRole('link', { name: 'View group challenge' })).toBeVisible()

    await a.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Challenges' }).click()
    await expect(a.getByRole('heading', { name: 'Challenge presets' })).toBeVisible()
    const builder = a.getByRole('dialog', { name: 'New personal challenge' })
    await expect(builder).toHaveCount(0)
    await a.getByRole('button', { name: 'Custom challenge' }).click()
    await expect(builder.getByLabel('Challenge title')).toHaveValue('')
    await a.keyboard.press('Escape')
    await expect(builder).toHaveCount(0)
    await a.getByRole('link', { name: /Five-hour week/ }).click()
    await expect(a).toHaveURL(/\/challenges\/presets\/five-hour-week/)
    await expect(a.getByRole('heading', { name: 'Challenge rules' })).toBeVisible()
    await expect(a.getByLabel('Daily cap (minutes)')).toHaveCount(0)
    await a.getByRole('button', { name: 'Start today', exact: true }).click()
    await expect(a.getByText('Personal challenge created.')).toBeVisible()
    await expect(a).toHaveURL(/\/challenges\/[\da-f-]{36}/)
    const upcoming = a.getByRole('button', { name: /Upcoming/ }).first()
    await upcoming.focus()
    await a.keyboard.press('Enter')
    await expect(upcoming).toHaveAttribute('aria-pressed', 'true')
    await a.reload()
    await expect(a.getByRole('heading', { name: 'Five-hour week' })).toBeVisible()
    await expect(builder).toHaveCount(0)
    await a.getByRole('link', { name: 'Back to Challenges' }).click()
    await a.getByRole('button', { name: 'Custom challenge' }).click()
    const start = await a.getByLabel('Start date').inputValue()
    await a.getByLabel('Challenge title').fill('Scheduled long challenge')
    await a.getByLabel('Start date').fill(shiftDay(start, 2))
    await a.getByLabel('End date').fill(shiftDay(start, 121))
    await a.getByLabel('Grace days').fill('15')
    await a.getByRole('button', { name: 'Create challenge', exact: true }).click()
    await expect(a.getByRole('heading', { name: 'Scheduled long challenge' })).toBeVisible()
    await expect(a.getByText(/15 grace left/)).toBeVisible()

    await a.goto('/profile')
    const summary = a.locator('section').filter({ has: a.getByRole('heading', { name: 'Ongoing challenges' }) })
    await expect(summary.getByText('Five-hour week', { exact: true })).toBeVisible()
    await expect(builder).toHaveCount(0)
    await a.getByRole('button', { name: 'Customize profile' }).click()
    await a.getByLabel('Upload profile picture').setInputFiles(sample)
    await a.getByLabel('Allow signed-in members to view my profile').check()
    await a.getByRole('button', { name: 'Save profile' }).click()
    await expect(a.getByText('Profile updated.')).toBeVisible()
    await b.goto(`/profile/${aId}`)
    await expect(b.getByRole('heading', { name: 'Maya' })).toBeVisible()
    await expect(b.locator('.profile-header .avatar img')).toBeVisible()
    await b.getByRole('link', { name: 'History', exact: true }).click()
    await expect(b.getByRole('heading', { name: 'Recent check-ins' })).toBeVisible()
    await expect(b.getByRole('button', { name: 'Screenshot', exact: true })).toHaveCount(0)
    await a.getByRole('link', { name: 'Goals & badges', exact: true }).click()
    await a.getByRole('button', { name: 'New goal' }).click()
    await a.getByLabel('Goal preset').selectOption({ label: 'Steady start · 3 of 7 check-ins' })
    await a.getByRole('button', { name: 'Save goal' }).click()
    await expect(a.getByText('Steady start', { exact: true })).toBeVisible()

    await b.goto(`/groups?id=${groupId}`)
    await b.getByRole('link', { name: 'Share check-in' }).click()
    await attach(b, 'Phone', '80')
    await b.getByRole('button', { name: 'Save and share with Evening group' }).click()
    await expect(b.getByText('Duel completed', { exact: true })).toBeVisible()
    await a.goto(`/groups?id=${groupId}`)
    await expect(a.getByRole('log').locator('summary').filter({ hasText: '1h 20m' })).toBeVisible()
    await a.getByRole('button', { name: 'Check-ins', exact: true }).click()
    await expect(a.getByRole('article').filter({ hasText: 'Alex' }).locator('.post-total')).toContainText('1h 20m')
    const checkinsUrl = a.url()
    await a.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Today' }).click()
    await a.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Groups' }).click()
    await expect(a).toHaveURL(checkinsUrl)
    await b.getByRole('button', { name: 'Challenges', exact: true }).click()
    await b.getByRole('button', { name: 'Finished', exact: true }).click()
    await expect(b.getByText('Group daily cap', { exact: true })).toBeVisible()
    await expect(b.getByText('Completed', { exact: true })).toBeVisible()
    await expect(b.getByText('Scheduled long challenge', { exact: true })).toHaveCount(0)
    const { data: feed } = await owner.rpc('group_feed', { target_group: groupId, report_day: day })
    expect((feed as Feed).posts).toHaveLength(2)
    expect((await owner.rpc('set_checkin_groups', { target_id: (saved as Draft).id, group_ids: [groupId] })).error).toBeNull()
    const { data: messages } = await owner.rpc('get_group_chat', { target_group: groupId })
    expect((messages as ChatMessage[]).filter(item => item.accomplishment)).toHaveLength(2)
    expect((await outsider.rpc('group_feed', { target_group: groupId, report_day: day })).error).not.toBeNull()
    expect((await outsider.rpc('get_group_chat', { target_group: groupId })).error).not.toBeNull()
    expect((await outsider.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()

    await a.goto('/profile?tab=history')
    await a.getByRole('button', { name: 'Manage sharing' }).click()
    await a.getByRole('checkbox', { name: 'Evening group' }).uncheck()
    await a.getByRole('button', { name: 'Remove shares' }).click()
    await expect(a.getByText('This check-in is now private.')).toBeVisible()
    expect((await member.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()
    const { data: remaining } = await owner.rpc('get_group_chat', { target_group: groupId })
    expect((remaining as ChatMessage[]).filter(item => item.accomplishment)).toHaveLength(1)

    await a.goto(`/check-in?day=${day}&group=${groupId}`)
    await a.getByRole('button', { name: 'Share with Evening group' }).click()
    await expect(a.getByRole('log').getByText('3h 5m', { exact: true })).toBeVisible()

    await a.goto(`/groups?id=${groupId}&view=members`)
    await a.getByRole('button', { name: 'Remove Alex' }).click()
    await a.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(a.getByRole('button', { name: 'Remove Alex' })).toHaveCount(0)
    expect((await member.rpc('get_group_chat', { target_group: groupId })).error).not.toBeNull()
    expect((await member.rpc('send_group_message', {
      target_group: groupId, message_body: 'I have left', client_message_id: randomUUID(),
    })).error).not.toBeNull()
    expect((await member.rpc('accept_invite', { invite_token: new URL(invite).searchParams.get('invite') })).error).not.toBeNull()
  } finally {
    await a.close()
    await b.close()
  }
})

test('moves a mismatched screenshot, preserves its total, and shows history in the dashboard', async ({ page }, testInfo) => {
  test.skip(!existsSync('.env.local') || !existsSync(sample), 'Requires local Supabase and the sample screenshots.')
  test.skip(!/^VITE_SUPABASE_URL=["']?http:\/\/(?:localhost|127\.0\.0\.1):/m.test(readFileSync('.env.local', 'utf-8')), 'Requires a local Supabase URL.')
  await page.goto('/')
  await register(page, 'Nina')
  await expect(page.getByRole('heading', { name: 'Hi, Nina.' })).toBeVisible()
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Check in' }).click()
  const input = page.getByLabel('Reporting date')
  const today = (await input.getAttribute('max'))!
  const target = detectedReportDay('Yesterday, 4 December', today)!
  const source = today === target ? shiftDay(today, -1) : today
  await input.fill(source)
  await page.getByLabel('Choose Phone screenshot').setInputFiles(sample)
  const move = page.getByRole('button', { name: `Move to ${formatDay(target, { month: 'long', day: 'numeric', year: 'numeric' })}` })
  await expect(move).toBeEnabled({ timeout: 30_000 })
  await move.click()
  await expect(input).toHaveValue(target)
  await expect(page.getByLabel('Screen time in minutes')).toHaveValue('629')
  await expect(page.getByText('Screenshot moved here. Review the total before saving.')).toBeVisible()
  await page.getByRole('button', { name: 'Save to profile' }).click()
  await expect(page.getByRole('heading', { name: 'Nina' })).toBeVisible()
  await expect(page.getByText('10h 29m').last()).toBeVisible()
  if (today.slice(0, 7) === target.slice(0, 7)) {
    await page.getByRole('link', { name: 'Activity', exact: true }).click()
    await expect(page.getByRole('link', { name: new RegExp(`^${formatDay(target)}, (On time|Saved late)$`) })).toBeVisible()
    await page.getByRole('button', { name: 'Screen time', exact: true }).click()
    await expect(page.getByRole('link', { name: `${formatDay(target)}, 10h 29m` }).last()).toBeVisible()
  }

  await page.goto(`/check-in?day=${source}`)
  await expect(page.getByText('0 of 3 attached')).toBeVisible()
  await page.getByLabel('Choose Phone screenshot').setInputFiles(sample)
  await expect(move).toBeEnabled({ timeout: 30_000 })
  await move.click()
  await expect(page.getByRole('alert').filter({ hasText: 'already exists' })).toBeVisible()
  await expect(input).toHaveValue(source)
  await expect(page.getByText('1 of 3 attached')).toBeVisible()

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your progress' })).toBeVisible()
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = Object.fromEntries(
    readFileSync('.env.local', 'utf-8').trim().split(/\r?\n/).map(line => {
      const [key, ...value] = line.split('=')
      return [key, value.join('=').replace(/^["']|["']$/g, '')]
    }),
  )
  const token = await page.evaluate(() => {
    const name = Object.keys(localStorage).find(item => item.endsWith('-auth-token'))
    return (JSON.parse(localStorage.getItem(name!)!) as { access_token: string }).access_token
  })
  const ninaClient = createClient(url, key, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } })
  const syncToken = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')
  const tabGrant = randomUUID()
  const tabToken = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')
  expect((await ninaClient.rpc('save_settings', {
    display_name: 'Nina', time_zone: 'UTC', device_names: { phone: 'My phone', tab: 'My tablet' },
  })).error).toBeNull()
  expect((await ninaClient.rpc('enable_android_screen_time', {
    sync_token: syncToken, since_day: today, target_grant: randomUUID(), target_slot: 'phone',
  })).error).toBeNull()
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Connected devices' })).toBeVisible()
  await expect(page.getByText('Connected · Waiting for first sync')).toBeVisible()
  const phonePreferences = page.getByRole('form', { name: 'My phone preferences' })
  const tabPreferences = page.getByRole('form', { name: 'My tablet preferences' })
  await expect(phonePreferences.getByText('Waiting for app list from Android.')).toBeVisible()
  await expect(tabPreferences.getByLabel('Show this device to others')).toBeVisible()
  await expect(tabPreferences.getByText('Productivity apps')).toHaveCount(0)

  const anonClient = createClient(url, key, { auth: { persistSession: false } })
  expect((await anonClient.rpc('sync_android_recent_apps', {
    sync_token: syncToken,
    apps: [
      { package: 'com.example.notes', name: 'Notes' },
      { package: 'com.example.reader', name: 'Reader' },
    ],
  })).data).toBe(true)
  expect((await ninaClient.rpc('enable_android_screen_time', {
    sync_token: tabToken, since_day: today, target_grant: tabGrant, target_slot: 'tab',
  })).error).toBeNull()
  expect((await anonClient.rpc('sync_android_recent_apps', {
    sync_token: tabToken,
    apps: [{ package: 'com.tab.sketch', name: 'Sketch' }],
  })).data).toBe(true)

  await page.reload()
  await phonePreferences.getByLabel('Show this device to others').uncheck()
  await phonePreferences.getByLabel('Search productivity apps').fill('notes')
  await expect(phonePreferences.getByLabel(/Reader/)).toHaveCount(0)
  await phonePreferences.getByLabel(/Notes/).check()
  await phonePreferences.getByRole('button', { name: 'Save device settings' }).click()
  await expect(phonePreferences.getByText('Saved.')).toBeVisible()

  await tabPreferences.getByLabel(/Sketch/).check()
  await tabPreferences.getByRole('button', { name: 'Save device settings' }).click()
  await expect(tabPreferences.getByText('Saved.')).toBeVisible()

  // Another account cannot read Nina's device preferences or app lists
  const otherClient = createClient(url, key, { auth: { persistSession: false } })
  expect((await otherClient.auth.signUp({ email: `other-${randomUUID()}@example.test`, password })).error).toBeNull()
  const { data: otherPrefs, error: otherPrefsError } = await otherClient.rpc('get_device_preferences')
  expect(otherPrefsError).toBeNull()
  expect(otherPrefs).toEqual({})

  // Refresh phone recent apps without com.example.notes -> saved selection stays visible and removable
  expect((await anonClient.rpc('sync_android_recent_apps', {
    sync_token: syncToken,
    apps: [{ package: 'com.example.reader', name: 'Reader' }],
  })).data).toBe(true)
  await page.reload()
  await expect(phonePreferences.getByLabel(/com\.example\.notes/)).toBeChecked()
  await expect(tabPreferences.getByLabel(/Sketch/)).toBeChecked()
  await phonePreferences.getByRole('button', { name: 'Remove' }).click()
  await expect(phonePreferences.getByLabel(/com\.example\.notes/)).toHaveCount(0)

  // Turning off sync on tablet hides its productivity checklist while preserving visibility setting
  expect((await ninaClient.rpc('disable_android_screen_time', { target_grant: tabGrant })).error).toBeNull()
  await page.reload()
  await expect(tabPreferences.getByText('Productivity apps')).toHaveCount(0)
  await expect(tabPreferences.getByLabel('Show this device to others')).toBeVisible()

  const { data: syncedOk, error: syncRpcError } = await anonClient.rpc('sync_android_screen_time', {
    sync_token: syncToken,
    totals: [{ report_day: today, minutes: 160, productivity_minutes: 25, productivity_revision: 1,
      is_final: false, estimated: false, observed_at: new Date().toISOString() }],
  })
  expect(syncRpcError).toBeNull()
  expect(syncedOk).toBe(true)
  await page.goto('/')
  await expect(page.locator('.usage-total')).toHaveText('2h 15m')
  await expect(page.getByText(/Synced from Android/)).toBeVisible()
  await expect(page.locator('.device-usage')).toContainText('2h 15m')
  await expect(page.locator('.device-usage')).toContainText('Productivity')
  await expect(page.locator('.device-usage')).toContainText('25m')
  await page.goto(`/check-in?day=${today}`)
  await expect(page.getByText('Automatic screen time · Active')).toBeVisible()
  await expect(page.locator('.sync-status-total')).toContainText('2h 15m')
  await expect(page.getByLabel('Choose Phone screenshot')).toHaveCount(0)
  await page.goto('/')
  await page.getByRole('button', { name: '30 days' }).click()
  await expect(page.getByLabel('Screen time over the last 30 days')).toBeVisible()
  await page.getByLabel('Screen time over the last 30 days').getByRole('link').first().click()
  await page.getByRole('link', { name: 'Back to Today' }).click()
  await expect(page.getByLabel('Screen time over the last 30 days')).toBeVisible()
  await page.getByRole('button', { name: 'Previous month' }).click()
  const heatmap = page.locator('#activity-heatmap')
  await heatmap.getByRole('button', { name: 'Screen time' }).click()
  await heatmap.getByRole('link').first().click()
  await page.getByRole('link', { name: 'Back to Today' }).click()
  await expect(page).toHaveURL(/month=.*metric=time#activity-heatmap/)
  await expect(heatmap.getByRole('button', { name: 'Screen time' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(247, 246, 240)')
  await expect(page.locator('.hero')).toHaveCSS('background-image', 'none')
  await page.screenshot({ path: testInfo.outputPath('dashboard-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: testInfo.outputPath('dashboard-mobile.png'), fullPage: true })
})
