import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'

const require = createRequire(import.meta.url)
const engine = dirname(require.resolve('tesseract.js'))
const core = dirname(require.resolve('tesseract.js-core'))
const english = require('@tesseract.js-data/eng') as { langPath: string }

function serviceWorkerEnv(supabaseUrl: string, supabaseKey: string): Plugin {
  const inject = (source: string) =>
    source
      .replaceAll('__DAYCLOSE_SUPABASE_URL__', supabaseUrl)
      .replaceAll('__DAYCLOSE_SUPABASE_KEY__', supabaseKey)

  return {
    name: 'service-worker-env',
    configureServer(server) {
      server.middlewares.use('/sw.js', async (_request, response, next) => {
        try {
          const source = await readFile(join(process.cwd(), 'src/sw.js'), 'utf8')
          response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
          response.setHeader('Cache-Control', 'no-cache')
          response.end(inject(source))
        } catch {
          next()
        }
      })
    },
    async generateBundle() {
      const source = await readFile(join(process.cwd(), 'src/sw.js'), 'utf8')
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: inject(source) })
    },
  }
}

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

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    plugins: [
      localOcrAssets(),
      serviceWorkerEnv(env.VITE_SUPABASE_URL ?? '', env.VITE_SUPABASE_PUBLISHABLE_KEY ?? ''),
    ],
  }
})
