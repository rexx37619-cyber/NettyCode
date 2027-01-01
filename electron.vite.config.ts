import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const root = __dirname
const privateBuild = process.env.NETTY_PRIVATE_WORKSPACE === 'true'
const shared = resolve(root, 'src/shared')
// Private workspace sources are local-only (gitignored). A clean public checkout
// has only the safe stubs, so the private flag falls back to them when absent.
const privateMainEntry = resolve(root, 'src/main/private-workspace/real.ts')
const privateUiEntry = resolve(root, 'src/renderer/src/features/private-workspace/PrivateWorkspace.tsx')
const usePrivateMain = privateBuild && existsSync(privateMainEntry)
const usePrivateUi = privateBuild && existsSync(privateUiEntry)

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': shared,
        '@private-workspace': usePrivateMain
          ? privateMainEntry
          : resolve(root, 'src/main/private-workspace/disabled.ts')
      }
    },
    define: {
      __NETTY_PRIVATE_BUILD__: JSON.stringify(privateBuild)
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': shared
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve(root, 'src/renderer/src'),
        '@shared': shared,
        '@private-ui': usePrivateUi
          ? privateUiEntry
          : resolve(root, 'src/renderer/src/features/private-workspace/disabled.tsx')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
