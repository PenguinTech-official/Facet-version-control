import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    // adblock and gestures: for the pages in Auralis; extension: for Chrome extensions' own.
    build: { rollupOptions: { input: { index: resolve('src/preload/index.ts'), adblock: resolve('src/preload/adblock.ts'), gestures: resolve('src/preload/gestures.ts'), extension: resolve('src/preload/extension.ts') } } }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@': resolve('src/renderer/src')
      }
    },
    plugins: [react()],
    build: {
      // Each module is its own chunk and only loads when first opened.
      minify: true,
      // Monaco and its language workers are big; only Devora loads them.
      chunkSizeWarningLimit: 8000
    }
  }
})
