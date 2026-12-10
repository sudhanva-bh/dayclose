import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import type { Draft, Feed } from '../src/model'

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

test('friends can publish device totals and only current members can read screenshots', async ({ browser, baseURL }, testInfo) => {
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
    await a.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Groups' }).click()
    await a.getByLabel('Group name').fill('Evening group')
    await a.getByRole('button', { name: 'Create group' }).click()
    await a.getByRole('button', { name: 'Create invite link' }).click()
    const invite = await a.getByRole('textbox', { name: /Single-use link/ }).inputValue()
    const groupId = new URL(a.url()).searchParams.get('id')!
    await b.goto(invite)
    await register(b, 'Alex')
    await b.getByRole('button', { name: 'Accept invite' }).click()
    await expect(b.getByRole('heading', { name: 'Evening group' })).toBeVisible()

    await a.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Check in' }).click()
    await attach(a, 'Phone', '120')
    await attach(a, 'Tab', '45')
    await attach(a, 'Laptop', '20')
    const day = await a.getByLabel('Reporting date').inputValue()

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
    const { data: pending, error: openError } = await owner.rpc('open_checkin', { report_day: day })
    expect(openError).toBeNull()
    const screenshot = (pending as Draft).uploads.phone!
    expect(screenshot).toBeTruthy()
    expect((await member.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()

    await a.getByRole('button', { name: 'Publish check-in' }).click()
    await expect(a.getByText('Check-in shared with your selected groups.')).toBeVisible()
    await expect(a.getByText('3h 5m').last()).toBeVisible()
    await b.goto(`/groups?id=${groupId}&day=${day}`)
    await expect(b.getByText('3h 5m')).toBeVisible()
    await b.getByRole('button', { name: 'Screenshot', exact: true }).first().click()
    await expect(b.getByRole('dialog').getByRole('img')).toBeVisible()
    await b.getByRole('button', { name: 'Close screenshot' }).click()

    await b.goto(`/check-in?day=${day}`)
    await attach(b, 'Phone', '80')
    await b.getByRole('button', { name: 'Publish check-in' }).click()
    await expect(b.getByText('Check-in shared with your selected groups.')).toBeVisible()
    const { data: feed } = await owner.rpc('group_feed', { target_group: groupId, report_day: day })
    expect((feed as Feed).posts).toHaveLength(2)
    expect((await outsider.rpc('group_feed', { target_group: groupId, report_day: day })).error).not.toBeNull()
    expect((await outsider.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()

    await a.goto(`/groups?id=${groupId}&day=${day}`)
    await a.getByRole('button', { name: 'Remove Alex' }).click()
    await a.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(a.getByRole('button', { name: 'Remove Alex' })).toHaveCount(0)
    expect((await member.storage.from('checkin-screenshots').download(screenshot)).error).not.toBeNull()
    expect((await member.rpc('accept_invite', { invite_token: new URL(invite).searchParams.get('invite') })).error).not.toBeNull()
  } finally {
    await a.close()
    await b.close()
  }
})
