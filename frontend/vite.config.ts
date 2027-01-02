import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Stable vendor splits let WebView2 reuse these modules across native windows.
const vendorChunks: Record<string, string> = {
  react: 'react',
  'react-dom': 'react',
  scheduler: 'react',
  '@wailsio/runtime': 'wails',
  'lucide-react': 'lucide',
  re2js: 're2js',
  '@xterm/xterm': 'xterm',
  khroma: 'mermaid-theme',
}

// Vite normalizes paths to forward slashes, including scoped and nested packages.
const packageName = (id: string) => /^.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1]

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  // A dependency discovered only by a lazy worker would reload the dev
  // WebView on first use, dropping the active editor and its selection.
  optimizeDeps: { include: ['@lezer/markdown'] },
  build: {
    // The only runtime is the WebView2 Chromium the app ships against, so the
    // default 'baseline-widely-available' target would downlevel syntax that
    // already runs natively here. Naming a modern target keeps the output
    // closer to the source.
    target: 'chrome120',
    rollupOptions: {
      output: {
        // Keep Vite's preload helper and the shared DOMPurify module independent.
        // Otherwise a Markdown preview or even window startup can pull in Mermaid.
        onlyExplicitManualChunks: true,
        manualChunks(id, { getModuleInfo }) {
          const pkg = packageName(id)
          if (!pkg) return
          if (pkg !== 'mermaid') return vendorChunks[pkg]

          // Match the core's color dependency through the module graph. Individual
          // diagrams also use khroma and must stay behind their dynamic imports.
          const info = getModuleInfo(id)
          if (info?.importers.some(parent => /\/mermaid\.core\.mjs$/.test(parent)) &&
              info.importedIds.some(dep => packageName(dep) === 'khroma')) {
            return 'mermaid-theme'
          }
        },
      },
    },
  },
})
