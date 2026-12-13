// product/xmedia / vitest config — the product's own suites (tests/).
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const whepPublicPath = fileURLToPath(new URL('./apps/web/public/whep.js', import.meta.url))

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [
    {
      name: 'resolve-whep-public',
      resolveId(source) {
        if (source === '../whep.js' || source === '../../whep.js') {
          return whepPublicPath
        }
        return null
      },
    },
  ],
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
})
