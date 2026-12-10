import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

const examples = join(process.cwd(), 'examples')
const expected: Record<string, number> = {
  'IMG-20261205-WA0001.jpg': 629,
  'IMG-20261206-WA0145.jpg': 742,
  'IMG-20261207-WA0000.jpg': 592,
  'IMG-20261208-WA0078.jpg': 372,
  'Screenshot_20261201_203437_Digital Wellbeing.png': 221,
  'Screenshot_20261203_225656_Digital Wellbeing.png': 194,
  'Screenshot_20261205_013343_Digital Wellbeing.png': 204,
  'Screenshot_20261206_003914_Digital Wellbeing.png': 401,
  'Screenshot_20261207_003118_Digital Wellbeing.png': 356,
  'Screenshot_20261208_195453_Digital Wellbeing.png': 311,
  'Screenshot_20261208_234652_Digital Wellbeing.png': 359,
  'Screenshot_20261210_065509_Digital Wellbeing.png': 291,
  'Screenshot_20261210_065517_Digital Wellbeing.png': 356,
  'Screenshot_20261210_065522_Digital Wellbeing.png': 2,
}
const required = new Set([
  'IMG-20261205-WA0001.jpg',
  'Screenshot_20261205_013343_Digital Wellbeing.png',
  'Screenshot_20261208_234652_Digital Wellbeing.png',
  'Screenshot_20261210_065522_Digital Wellbeing.png',
])

test('OCR processes the local sample set without sending an image to a service', async ({ page }) => {
  test.skip(!existsSync(examples), 'Sample screenshots are kept outside version control.')
  await page.goto('/')
  const requests: string[] = []
  page.on('request', request => requests.push(request.url()))
  const aborted: string[] = []
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === 'http://localhost:5173') return route.continue()
    if (url.protocol !== 'blob:' && url.protocol !== 'data:') aborted.push(url.origin)
    return route.abort()
  })
  let detected = 0
  for (const file of readdirSync(examples).filter(file => /\.(?:png|jpg)$/i.test(file))) {
    const result = await page.evaluate(async ({ bytes, file }) => {
      const modulePath = '/src/ocr.ts'
      const { prepareScreenshot, recognizeLocal } = await import(modulePath) as typeof import('../src/ocr')
      const type = file.endsWith('.png') ? 'image/png' : 'image/jpeg'
      const data = Uint8Array.from(atob(bytes), char => char.charCodeAt(0))
      const { blob, width, height } = await prepareScreenshot(new File([data], file, { type }))
      return recognizeLocal(blob, width, height)
    }, { bytes: readFileSync(join(examples, file)).toString('base64'), file })
    if (result.minutes !== null) detected++
    if (Object.hasOwn(expected, file) && (result.minutes !== null || required.has(file))) {
      expect(result.minutes, file).toBe(expected[file])
    }
    console.info(`${file}: ${result.minutes ?? 'manual entry'}`)
  }
  expect(detected).toBeGreaterThanOrEqual(10)
  expect(requests.some(url => url.includes('/ocr/worker.min.js'))).toBe(true)
  expect(aborted).toEqual([])
})
