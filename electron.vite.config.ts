import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { resolve } from 'node:path'
import { build } from 'esbuild'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), {
      name: 'node-draft-editor',
      async generateBundle() {
        const result = await build({ entryPoints: ['electron/draftEditorHelper.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20' })
        this.emitFile({ type: 'asset', fileName: 'draft-editor.cjs', source: result.outputFiles[0].text })
        const worker = await build({ entryPoints: ['electron/reviewRepairWorker.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20' })
        this.emitFile({ type: 'asset', fileName: 'review-repair-worker.cjs', source: worker.outputFiles[0].text })
      }
    }],
    build: {
      rollupOptions: {
        input: { index: resolve('electron/main.ts') }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      // sandbox: true 要求 preload 为 CommonJS，固定输出 .cjs
      rollupOptions: {
        input: { index: resolve('electron/preload.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: 'src',
    build: {
      rollupOptions: {
        input: { index: resolve('src/index.html') }
      }
    },
    resolve: {
      alias: {
        '@': resolve('src')
      }
    }
  }
})
