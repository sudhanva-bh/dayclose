import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

const require = createRequire(import.meta.url)
const engine = dirname(require.resolve('tesseract.js'))
const core = dirname(require.resolve('tesseract.js-core'))
const english = require('@tesseract.js-data/eng') as { langPath: string }

function localOcrAssets(): Plugin {
  const assets = new Map<string, string>([
    ['worker.min.js', join(engine, '../dist/worker.min.js')],
    ['eng.traineddata.gz', join(english.langPath, '../4.0.0_best_int/eng.traineddata.gz')],
  ])

  return {
    name: 'local-ocr-assets',
    async configResolved() {
      for (const file of await readdir(core)) {
        if (/^tesseract-core.*-lstm[.]wasm[.]js$/.test(file)) assets.set(file, join(core, file))
      }
    },
    configureServer(server) {
      server.middlewares.use('/ocr', async (request, response, next) => {
        const name = request.url?.split('?')[0].slice(1) ?? ''
        const source = assets.get(name)
        if (!source) return next()
        response.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' :
          name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream')
        response.end(await readFile(source))
      })
    },
    async generateBundle() {
      for (const [name, source] of assets) {
        this.emitFile({ type: 'asset', fileName: `ocr/${name}`, source: await readFile(source) })
      }
    },
  }
}

export default defineConfig({ plugins: [localOcrAssets()] })
