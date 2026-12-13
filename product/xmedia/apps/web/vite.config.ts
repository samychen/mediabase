import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// Build output (dist/) is served by the xmedia Node host. During `vite dev`,
// proxy the control plane (WS /rpc) and data plane (/api) to the running host (:3092).
export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'external-whep',
      resolveId(source) {
        if (source === '../whep.js' || source === '../../whep.js') {
          return { id: '../whep.js', external: true }
        }
        return null
      },
    },
  ],
  server: {
    port: 5175,
    proxy: {
      '/rpc': { target: 'ws://127.0.0.1:3092', ws: true },
      '/api': { target: 'http://127.0.0.1:3092' },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    minify: false,
    rollupOptions: {
      preserveEntrySignatures: 'strict',
      input: {
        main: resolve(__dirname, 'index.html'),
        'plugins/live': resolve(__dirname, 'src/plugins/live.ts'),
        'plugins/mixer': resolve(__dirname, 'src/plugins/mixer.ts'),
        'plugins/replay': resolve(__dirname, 'src/plugins/replay.ts'),
        'plugins/asr': resolve(__dirname, 'src/plugins/asr.ts'),
        'plugins/monitor': resolve(__dirname, 'src/plugins/monitor.ts'),
        'plugins/stream': resolve(__dirname, 'src/plugins/stream.ts'),
        'plugins/player': resolve(__dirname, 'src/plugins/player.ts'),
        'plugins/mam': resolve(__dirname, 'src/plugins/mam.ts'),
        'plugins/config': resolve(__dirname, 'src/plugins/config.ts'),
        'plugins/studio': resolve(__dirname, 'src/plugins/studio.ts'),
        'plugins/livecg': resolve(__dirname, 'src/plugins/livecg.ts'),
        'plugins/market': resolve(__dirname, 'src/plugins/market.ts'),
        'plugins/ops': resolve(__dirname, 'src/plugins/ops.ts'),
        'plugins/lib/mse': resolve(__dirname, 'src/plugins/lib/mse.ts'),
        'plugins/lib/sync-math': resolve(__dirname, 'src/plugins/lib/sync-math.ts'),
        'plugins/lib/chain': resolve(__dirname, 'src/plugins/lib/chain.ts'),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'main' ? 'assets/[name]-[hash].js' : `${chunk.name}.js`),
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks: {
          hls: ['hls.js'],
          mp4box: ['mp4box'],
        },
      },
    },
  },
})
