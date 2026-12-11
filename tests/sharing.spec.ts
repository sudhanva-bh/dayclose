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
    await expect(a.getByRole('heading', { name: 'Your profile' })).toBeVisible()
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
    const screenshot = (saved as Draft).entries.find(entry => entry.slot === 'phone')!.object_key
    expect(screenshot).toBeTruthy()
    expect((await owner.rpc('save_checkin', { target_id: (saved as Draft).id, expected_revision: (saved as Draft).revision,
      items: (saved as Draft).entries })).error?.message).toMatch(/locked/)
    expect((await member.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()
    await expect(b.getByText(/No messages yet/)).toBeVisible()

    await a.goto('/profile')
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
    await a.getByLabel('Message', { exact: true }).fill('Thanks, Alex.')
    await a.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(b.getByRole('log').getByText('Thanks, Alex.')).toBeVisible()

    const aId = (saved as Draft).owner_id
    await b.getByRole('link', { name: 'View Maya’s profile' }).first().click()
    await expect(b.getByRole('heading', { name: 'Maya' })).toBeVisible()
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
    await a.getByRole('button', { name: /Five-hour week/ }).click()
    await expect(builder).toBeVisible()
    const start = await a.getByLabel('Start date').inputValue()
    await expect(a.getByLabel('End date')).toHaveValue(shiftDay(start, 6))
    await expect(a.getByLabel('Daily cap (minutes)')).toHaveValue('300')
    await a.getByLabel('Challenge title').fill('My five-hour week')
    await a.getByRole('button', { name: 'Create challenge', exact: true }).click()
    await expect(a.getByText('Personal challenge created.')).toBeVisible()
    await expect(builder).toHaveCount(0)

    await a.goto('/profile')
    const summary = a.locator('section').filter({ has: a.getByRole('heading', { name: 'Ongoing challenges' }) })
    await expect(summary.getByText('My five-hour week', { exact: true })).toBeVisible()
    await expect(builder).toHaveCount(0)
    await a.getByRole('button', { name: 'Customize profile' }).click()
    await a.getByLabel('Upload profile picture').setInputFiles(sample)
    await a.getByLabel('Allow signed-in members to view my profile').check()
    await a.getByRole('button', { name: 'Save profile' }).click()
    await expect(a.getByText('Profile updated.')).toBeVisible()
    await b.goto(`/profile/${aId}`)
    await expect(b.getByRole('heading', { name: 'Maya' })).toBeVisible()
    await expect(b.locator('.page-heading .avatar img')).toBeVisible()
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
    await b.getByRole('button', { name: 'Challenges', exact: true }).click()
    await expect(b.getByText('Group daily cap', { exact: true })).toBeVisible()
    await expect(b.getByText('Completed', { exact: true })).toBeVisible()
    await expect(b.getByText('My five-hour week', { exact: true })).toHaveCount(0)
    const { data: feed } = await owner.rpc('group_feed', { target_group: groupId, report_day: day })
    expect((feed as Feed).posts).toHaveLength(2)
    expect((await owner.rpc('set_checkin_groups', { target_id: (saved as Draft).id, group_ids: [groupId] })).error).toBeNull()
    const { data: messages } = await owner.rpc('get_group_chat', { target_group: groupId })
    expect((messages as ChatMessage[]).filter(item => item.accomplishment)).toHaveLength(2)
    expect((await outsider.rpc('group_feed', { target_group: groupId, report_day: day })).error).not.toBeNull()
    expect((await outsider.rpc('get_group_chat', { target_group: groupId })).error).not.toBeNull()
    expect((await outsider.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()

    await a.goto('/profile')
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
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible()
  await expect(page.getByText('10h 29m').last()).toBeVisible()
  if (today.slice(0, 7) === target.slice(0, 7)) {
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
  await page.getByRole('button', { name: '30 days' }).click()
  await expect(page.getByLabel('Screen time over the last 30 days')).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(247, 246, 240)')
  await expect(page.locator('.hero')).toHaveCSS('background-image', 'none')
  await page.screenshot({ path: testInfo.outputPath('dashboard-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: testInfo.outputPath('dashboard-mobile.png'), fullPage: true })
})
