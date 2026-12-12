import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dateHintMatches, detectedReportDay, localClock, streaks } from '../src/model.ts'
import { calendarDays, checkinProgress, periodStats, screenTimeSummary } from '../src/metrics.ts'
import type { Post } from '../src/model.ts'
import { duration, parseRecognition } from '../src/ocr-parser.ts'
import type { OcrLine } from '../src/ocr-parser.ts'

const line = (text: string, y: number, x = 0.1): OcrLine => ({ text, x, y, confidence: 96 })

test('reads Android daily totals while ignoring an app duration', () => {
  const lines = [line('Tue, 8 December', .16), line('4 h 51 m', .23), line('Total screen time', .26),
    line('2 h 8 m', .54), line('353 notifications', .59)]
  assert.deepEqual(parseRecognition(lines), { minutes: 291, dateHint: 'Tue, 8 December' })
})

test('reads iPhone day view and ignores the daily average in week view', () => {
  const day = [line('Screen Time', .22), line('Yesterday, 4 December', .29), line('10h 29m', .33)]
  assert.equal(parseRecognition(day).minutes, 629)
  assert.equal(parseRecognition([line('Screen Time', .22), line('Daily Average', .29), line('10h 29m', .33)]).minutes, null)
})

test('unknown layouts and multiple conflicting candidate totals require manual entry', () => {
  assert.equal(parseRecognition([line('1h 22m', .2), line('42m', .6)]).minutes, null)
  assert.equal(parseRecognition([line('Screen time today', .2), line('2h', .23),
    line('3h', .5), line('Total screen time', .53)]).minutes, null)
})

test('normalizes hours and minutes, including zero', () => {
  assert.equal(duration('1 hr, 30 min'), 90)
  assert.equal(duration('0m'), 0)
  assert.equal(duration('7:30'), null)
  assert.equal(duration('25h'), null)
})

test('compares the displayed date with the selected reporting day', () => {
  assert.equal(dateHintMatches('Yesterday, 4 December', '2026-12-04'), true)
  assert.equal(dateHintMatches('December 4', '2026-12-05'), false)
  assert.equal(dateHintMatches('Yesterday', '2026-12-05'), true)
})

test('suggests the latest valid past date when OCR omits the year', () => {
  assert.equal(detectedReportDay('Tue, 31 December', '2026-01-02'), '2025-12-31')
  assert.equal(detectedReportDay('Feb 29', '2026-01-02'), '2024-02-29')
  assert.equal(detectedReportDay('December 6, 2024', '2026-12-10'), '2024-12-06')
  assert.equal(detectedReportDay('December 6, 2027', '2026-12-10'), null)
  assert.equal(detectedReportDay('April 31', '2026-12-10'), null)
  assert.equal(detectedReportDay('Yesterday', '2026-12-10'), null)
  assert.equal(dateHintMatches('6 December 2024', '2026-12-06'), false)
})

test('compares posted days only and distinguishes zero from a missed day', () => {
  const post = (day: string, minutes: number, qualifies: boolean): Post => ({
    id: day, day, author: 'Tester', owner_id: 'tester', published_at: day, qualifies, revision: 1,
    entries: [{ slot: 'phone', minutes, object_key: day, device_name: 'Phone' }],
  })
  const posts = [post('2026-12-10', 0, true), post('2026-12-09', 180, false), post('2026-12-03', 180, true)]
  const stats = periodStats(posts, '2026-12-10', 7)
  assert.equal(stats.average, 90)
  assert.equal(stats.change, -50)
  assert.equal(stats.count, 2)
  assert.equal(stats.series.at(-1)?.minutes, 0)
  assert.equal(stats.series.at(-3)?.minutes, null)
  assert.equal(stats.byDevice[0].minutes, 180)
  assert.deepEqual(checkinProgress(posts), { xp: 40, level: 1, inLevel: 40 })
  assert.deepEqual(checkinProgress(Array.from({ length: 10 }, () => ({ qualifies: false }))), { xp: 100, level: 2, inLevel: 0 })
})

test('lays out a leap-year heatmap in Monday-first weeks', () => {
  const calendar = calendarDays('2024-02-01')
  assert.deepEqual(calendar.slice(0, 4), [null, null, null, '2024-02-01'])
  assert.equal(calendar.filter(Boolean).length, 29)
  assert.equal(calendar.length % 7, 0)
})

test('keeps the streak open for yesterday until 1 a.m. in the chosen timezone', () => {
  const posts = [{ day: '2026-12-08', qualifies: true }, { day: '2026-12-07', qualifies: true },
    { day: '2026-12-09', qualifies: false }]
  const before = localClock('Asia/Kolkata', new Date('2026-12-09T19:29:59Z'))
  const cutoff = localClock('Asia/Kolkata', new Date('2026-12-09T19:30:00Z'))
  assert.deepEqual(streaks(posts, before.day, before.hour), { current: 2, longest: 2 })
  assert.deepEqual(streaks(posts, cutoff.day, cutoff.hour), { current: 0, longest: 2 })
  assert.deepEqual(streaks([{ day: '2026-12-10', qualifies: true }, ...posts], cutoff.day, cutoff.hour), { current: 1, longest: 2 })
})

test('shows the latest phone and tablet totals without counting a saved phone entry twice', () => {
  assert.deepEqual(screenTimeSummary(undefined, {
    phone: { minutes: null, is_final: null, estimated: null, connected: true },
  }, true), { minutes: null, label: 'No screen time recorded' })
  const totals = {
    phone: { minutes: 132, is_final: false, estimated: false, connected: true },
    tab: { minutes: 38, is_final: true, estimated: true, connected: true },
  }
  const saved = { entries: [{ slot: 'phone', minutes: 60, device_name: 'Phone', object_key: 'phone.jpg' }] } as Post
  assert.deepEqual(screenTimeSummary(saved, totals, true), { minutes: 170, label: 'Synced from Android · So far · Estimated' })
  assert.deepEqual(screenTimeSummary(saved, totals, false), { minutes: 98, label: 'Android sync and saved check-in · Estimated' })
  assert.deepEqual(screenTimeSummary(undefined, {
    phone: { minutes: 0, is_final: true, estimated: false, connected: true },
  }, true), { minutes: 0, label: 'Synced from Android' })
})
