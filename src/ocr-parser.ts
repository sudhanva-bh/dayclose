export type OcrLine = { text: string; x: number; y: number; confidence: number }
export type Recognition = { minutes: number | null; dateHint: string | null }

const durationPattern = /^(?:(\d{1,2})\s*(?:hours?|hrs?|h))?\s*[,·:]?\s*(?:(\d{1,2})\s*(?:minutes?|mins?|m))?$/i
const months = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?'
const explicitDate = new RegExp(`\\b(?:\\d{1,2}\\s+(?:${months})|(?:${months})\\s+\\d{1,2})\\b`, 'i')
const androidLabel = /^(?:total screen time|screen time today)\s*[:.]?$/i
const appleDevice = /^<?\s*(?:iPhone|iPad)\b/i
const weeklyAverage = /daily average|weekly average/i

export function duration(text: string): number | null {
  const match = text.trim().match(durationPattern)
  if (!match || (!match[1] && !match[2])) return null
  const hours = Number(match[1] ?? 0)
  const minutes = Number(match[2] ?? 0)
  if (minutes > 59 || hours * 60 + minutes > 1440) return null
  return hours * 60 + minutes
}

export function parseRecognition(lines: OcrLine[]): Recognition {
  const clean = lines.map(line => ({ ...line, text: line.text.trim() })).filter(line => line.text)
  const android = clean.filter(line => androidLabel.test(line.text))
  const candidates = clean.flatMap(line => {
    const minutes = duration(line.text)
    return minutes !== null && line.confidence >= 45 ? [{ ...line, minutes }] : []
  })
  const nearby = (anchor: OcrLine, before: boolean) => candidates
    .filter(candidate => {
      const distance = before ? anchor.y - candidate.y : candidate.y - anchor.y
      return distance > 0 && distance < 0.11 && Math.abs(candidate.x - anchor.x) < 0.12
    })
    .sort((a, b) => Math.abs(a.y - anchor.y) - Math.abs(b.y - anchor.y))[0]

  const date = clean.find(line => line.y < 0.43 && explicitDate.test(line.text) &&
    !/updated|average/i.test(line.text))
  const relative = clean.find(line => line.y < 0.4 && /^(?:today|yesterday)\b/i.test(line.text))
  const dateHint = date?.text.replace(/\s+Show categories.*$/i, '') ?? relative?.text ?? null

  const androidTotals = android.map(anchor => nearby(anchor, /^total/i.test(anchor.text))).filter(Boolean)
  if (androidTotals.length) {
    const values = new Set(androidTotals.map(total => total.minutes))
    return { minutes: values.size === 1 ? androidTotals[0].minutes : null, dateHint }
  }

  const iphoneHeading = clean.find(line => line.y < 0.34 && (/^screen time\b/i.test(line.text) || appleDevice.test(line.text)))
  if (iphoneHeading && !clean.some(line => line.y < 0.36 && weeklyAverage.test(line.text))) {
    const day = date ?? relative
    if (day && day.y >= iphoneHeading.y && day.y - iphoneHeading.y < 0.15) {
      return { minutes: nearby(day, false)?.minutes ?? null, dateHint }
    }
  }
  return { minutes: null, dateHint }
}

export function fallbackRegion(lines: OcrLine[]) {
  const labels = lines.filter(line => androidLabel.test(line.text.trim()))
  if (labels.length > 1) return null
  const dashboard = labels.find(line => /^total/i.test(line.text.trim()))
  if (dashboard) return { left: .04, right: .64, top: Math.max(0, dashboard.y - .07), bottom: dashboard.y - .004 }

  const home = lines.some(line => /^Digital Wellbeing\b/i.test(line.text.trim())) &&
    lines.find(line => /^screen time today\s*[:.]?$/i.test(line.text.trim()))
  if (home) return { left: .04, right: .58, top: home.y + .035, bottom: home.y + .124 }

  const apple = lines.some(line => appleDevice.test(line.text.trim()))
  const date = lines.find(line => line.y < .36 && explicitDate.test(line.text))
  if (apple && date && !lines.some(line => line.y < .36 && weeklyAverage.test(line.text))) {
    return { left: .045, right: .58, top: date.y + .022, bottom: date.y + .093 }
  }
  return null
}
