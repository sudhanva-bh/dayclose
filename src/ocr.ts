import type { Block, PSM, Worker } from 'tesseract.js'
import { duration, fallbackRegion, parseRecognition, type OcrLine, type Recognition } from './ocr-parser'

let worker: Promise<{ engine: Worker; modes: typeof PSM }> | undefined
let queue: Promise<unknown> = Promise.resolve()

export function linesFromBlocks(blocks: Block[] | null, width: number, height: number): OcrLine[] {
  return (blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines.map(line => ({
    text: line.text,
    x: line.bbox.x0 / width,
    y: line.bbox.y0 / height,
    confidence: line.confidence,
  }))))
}

export async function prepareScreenshot(file: File, maxEdge = 2000) {
  if (!/^(image\/png|image\/jpeg)$/.test(file.type) || file.size > 20 * 1024 * 1024) {
    throw new Error('Choose a PNG or JPEG screenshot up to 20 MB.')
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, maxEdge / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not open the screenshot.')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      result => result ? resolve(result) : reject(new Error('Could not prepare the screenshot.')), 'image/jpeg', 0.88,
    ))
    return { blob, width: canvas.width, height: canvas.height }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function recognizeLocal(blob: Blob, width: number, height: number): Promise<Recognition> {
  const task = queue.then(async () => {
    const assets = new URL('/ocr/', window.location.origin).href
    worker ??= import('tesseract.js')
      .then(async ({ createWorker, PSM }) => ({
        engine: await createWorker('eng', 1, {
          workerPath: assets + 'worker.min.js',
          corePath: assets,
          langPath: assets.slice(0, -1),
          workerBlobURL: false,
        }),
        modes: PSM,
      }))
      .catch(error => {
        worker = undefined
        throw error
      })
    const { engine, modes } = await worker
    await engine.setParameters({ tessedit_pageseg_mode: modes.AUTO, tessedit_char_whitelist: '' })
    const result = await engine.recognize(blob, {}, { blocks: true })
    const lines = linesFromBlocks(result.data.blocks, width, height)
    const suggestion = parseRecognition(lines)
    const region = suggestion.minutes === null ? fallbackRegion(lines) : null
    if (!region) return suggestion

    const left = Math.floor(region.left * width)
    const top = Math.floor(region.top * height)
    const cropWidth = Math.floor(region.right * width) - left
    const cropHeight = Math.min(height, Math.floor(region.bottom * height)) - top
    if (cropHeight <= 0 || cropWidth <= 0) return suggestion

    const bitmap = await createImageBitmap(blob, left, top, cropWidth, cropHeight)
    const canvas = document.createElement('canvas')
    canvas.width = cropWidth
    canvas.height = cropHeight
    const context = canvas.getContext('2d', { willReadFrequently: true })
    try {
      if (!context) return suggestion
      context.drawImage(bitmap, 0, 0)
    } finally {
      bitmap.close()
    }
    const pixels = context.getImageData(0, 0, cropWidth, cropHeight)
    const dark = pixels.data[0] + pixels.data[1] + pixels.data[2] < 384
    const grayscale = new Uint8Array(cropWidth * cropHeight)
    for (let i = 0; i < grayscale.length; i++) {
      const offset = i * 4
      const gray = Math.round((pixels.data[offset] + pixels.data[offset + 1] + pixels.data[offset + 2]) / 3)
      grayscale[i] = dark ? 255 - gray : gray
    }
    const votes = new Map<number, number>()
    for (const threshold of [null, 95, 120, 70]) {
      for (let i = 0; i < grayscale.length; i++) {
        const offset = i * 4
        const gray = threshold === null ? grayscale[i] : grayscale[i] < threshold ? 0 : 255
        pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = gray
      }
      context.putImageData(pixels, 0, 0)
      await engine.setParameters({
        tessedit_pageseg_mode: modes.SINGLE_LINE,
        tessedit_char_whitelist: threshold === null ? '' : '0123456789hm ',
      })
      const { data } = await engine.recognize(canvas)
      const minutes = duration(data.text)
      if (minutes === null) continue
      if (threshold === null && data.confidence >= 65) return { ...suggestion, minutes }
      votes.set(minutes, (votes.get(minutes) ?? 0) + 1)
      if (votes.size > 1) return suggestion
    }
    const agreed = [...votes].find(([, count]) => count >= 2)
    return { ...suggestion, minutes: agreed?.[0] ?? null }
  })
  queue = task.catch(() => undefined)
  return task
}
