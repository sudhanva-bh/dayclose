import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const password = 'local-test-only-1234'

function readLocalEnv() {
  if (!existsSync('.env.local')) return {}
  return Object.fromEntries(
    readFileSync('.env.local', 'utf-8').trim().split(/\r?\n/).filter(Boolean).map(line => {
      const [key, ...value] = line.split('=')
      return [key, value.join('=').replace(/^["']|["']$/g, '')]
    }),
  )
}

async function signUp(page: Page, name: string) {
  await page.getByRole('button', { name: 'Create a local test account' }).click()
  await page.getByLabel('Local test email').fill(`${name.toLowerCase()}-${randomUUID()}@example.test`)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Create test account' }).click()
  await page.getByLabel('Display name').fill(name)
  await page.getByLabel('Timezone').selectOption('UTC')
  await page.getByRole('button', { name: 'Get started' }).click()
  await expect(page.getByRole('heading', { name: `Hi, ${name}.` })).toBeVisible()
}

test('serves PWA manifest and injected service worker script', async ({ request }) => {
  const manifestRes = await request.get('/manifest.webmanifest')
  expect(manifestRes.ok()).toBe(true)
  const manifest = await manifestRes.json()
  expect(manifest.name).toBe('Dayclose')
  expect(manifest.display).toBe('standalone')
  expect(manifest.start_url).toBe('/')
  expect(manifest.icons.some((icon: { sizes: string }) => icon.sizes === '192x192')).toBe(true)
  expect(manifest.icons.some((icon: { sizes: string }) => icon.sizes === '512x512')).toBe(true)

  const swRes = await request.get('/sw.js')
  expect(swRes.ok()).toBe(true)
  const swText = await swRes.text()
  expect(swText).not.toContain('__DAYCLOSE_SUPABASE_URL__')
  expect(swText).not.toContain('__DAYCLOSE_SUPABASE_KEY__')
  const env = readLocalEnv()
  if (env.VITE_SUPABASE_URL) expect(swText).toContain(env.VITE_SUPABASE_URL)
})

test('shows contextual iOS Add to Home Screen guide and notification toggles', async ({ browser, baseURL }) => {
  const env = readLocalEnv()
  test.skip(!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_PUBLISHABLE_KEY, 'Requires local Supabase credentials.')

  const iosContext = await browser.newContext({
    baseURL,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    hasTouch: true,
    isMobile: true,
  })
  const iosPage = await iosContext.newPage()
  try {
    await iosPage.goto('/')
    await signUp(iosPage, 'IosUser')

    await expect(iosPage.getByRole('region', { name: /Add Dayclose to your iPhone or iPad Home Screen/i })).toBeVisible()
    await iosPage.getByRole('button', { name: 'Dismiss install guide' }).click()
    await expect(iosPage.getByRole('region', { name: /Add Dayclose to your iPhone or iPad Home Screen/i })).toHaveCount(0)

    await iosPage.goto('/settings')
    await expect(iosPage.getByRole('heading', { name: 'Notifications' })).toBeVisible()
    await expect(iosPage.getByRole('region', { name: /Add Dayclose to your iPhone or iPad Home Screen/i })).toBeVisible()
    await expect(iosPage.getByRole('switch', { name: /Group messages/i })).toBeDisabled()
  } finally {
    await iosContext.close()
  }

  const desktopContext = await browser.newContext({ baseURL })
  const desktopPage = await desktopContext.newPage()
  try {
    await desktopPage.goto('/')
    await signUp(desktopPage, 'WebUser')
    if (env.VITE_VAPID_PUBLIC_KEY) {
      const reminder = desktopPage.getByRole('complementary', { name: 'Notification reminder' })
      await expect(reminder).toBeVisible()
      await expect(reminder).toContainText('11:30 p.m.')
      await desktopPage.getByRole('button', { name: 'Dismiss notification reminder' }).click()
      await expect(reminder).toHaveCount(0)
    }
    await desktopPage.goto('/settings')

    const chatSwitch = desktopPage.getByRole('switch', { name: /Group messages/i })
    await expect(chatSwitch).toBeEnabled()
    const switchBox = await chatSwitch.boundingBox()
    expect(switchBox).not.toBeNull()
    expect(switchBox!.width).toBeGreaterThanOrEqual(42)
    expect(switchBox!.height).toBeGreaterThanOrEqual(24)
    await expect(desktopPage.getByRole('switch', { name: /Device sync/i })).toBeEnabled()
    await expect(desktopPage.getByRole('switch', { name: /Challenge reminders/i })).toBeEnabled()
    await expect(desktopPage.getByRole('switch', { name: /Challenges ending soon/i })).toBeEnabled()
    await expect(desktopPage.getByRole('switch', { name: /Daily screen-time reminder/i })).toBeEnabled()
    await expect(desktopPage.getByText('At 11:30 p.m. if you still need to check in')).toBeVisible()
    await expect(desktopPage.getByRole('switch', { name: /Weekly recap/i })).toBeEnabled()

    await chatSwitch.click()
    await expect(chatSwitch).toBeChecked()
    await desktopPage.reload()
    await expect(desktopPage.getByRole('switch', { name: /Group messages/i })).toBeChecked()
  } finally {
    await desktopContext.close()
  }

  const mobileContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  const mobilePage = await mobileContext.newPage()
  try {
    await mobilePage.goto('/')
    await signUp(mobilePage, 'MobileChat')
    await mobilePage.goto('/groups')
    await mobilePage.getByRole('button', { name: 'New group' }).click()
    await mobilePage.getByLabel('Group name').fill('Evening crew')
    await mobilePage.getByRole('button', { name: 'Create group' }).click()

    await mobilePage.getByRole('button', { name: 'Back to chats' }).click()
    await expect(mobilePage.locator('.groups-inbox.conversation-open')).toHaveCount(0)

    await mobilePage.getByRole('navigation', { name: 'Your groups' }).getByRole('button', { name: /Evening crew/ }).click()
    const inbox = mobilePage.locator('.groups-inbox.conversation-open')
    await expect(inbox).toBeVisible()
    const box = await inbox.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.width).toBe(390)
    expect(box!.height).toBe(844)

    const messageBox = mobilePage.getByLabel('Message', { exact: true })
    await messageBox.click()
    await messageBox.fill('First message')
    await mobilePage.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(messageBox).toBeFocused()
    await expect(messageBox).toHaveValue('')
    await messageBox.fill('Second message')
    await mobilePage.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(messageBox).toBeFocused()

    const transcript = mobilePage.getByRole('log')
    await expect(transcript.locator('.chat-day-divider')).toHaveText('Today')
    await expect(transcript.locator('.chat-message.group-start')).toHaveCount(1)
    await expect(transcript.locator('.chat-message.group-continued')).toHaveCount(1)

    await mobilePage.getByRole('button', { name: 'Members', exact: true }).click()
    await mobilePage.getByRole('button', { name: 'Create invite link' }).click()
    const inviteHref = await mobilePage.getByLabel(/Single-use link/).inputValue()
    await mobilePage.getByRole('button', { name: 'Chat', exact: true }).click()

    const peerContext = await browser.newContext({ baseURL })
    const peerPage = await peerContext.newPage()
    try {
      await peerPage.goto('/')
      await signUp(peerPage, 'PeerTyper')
      await peerPage.goto(inviteHref)
      await peerPage.getByRole('button', { name: 'Accept invite' }).click()
      await expect(peerPage.getByRole('log')).toBeVisible()
      await expect(mobilePage.getByText('2 members')).toBeVisible()

      const peerBox = peerPage.getByLabel('Message', { exact: true })
      await peerBox.click()
      await peerBox.type('Hey there')
      await expect(mobilePage.getByRole('status')).toContainText('PeerTyper is typing')
      await peerBox.fill('')
      await expect(mobilePage.getByRole('status')).toHaveCount(0)
    } finally {
      await peerContext.close()
    }
  } finally {
    await mobileContext.close()
  }
})
