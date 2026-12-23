import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // The only runtime is the WebView2 Chromium the app ships against, so the
    // default 'baseline-widely-available' target would downlevel syntax that
    // already runs natively here. Naming a modern target keeps the output
    // closer to the source.
    target: 'chrome120',
    rollupOptions: {
      output: {
        // Stable vendor splits keep the entry chunk tiny for child windows and
        // maximize WebView2 cache reuse across main + standalone windows.
        manualChunks: {
          react: ['react', 'react-dom'],
          wails: ['@wailsio/runtime'],
          lucide: ['lucide-react'],
          re2js: ['re2js'],
          xterm: [
            '@xterm/xterm',
            '@xterm/addon-fit',
            '@xterm/addon-search',
            '@xterm/addon-unicode11',
            '@xterm/addon-webgl',
          ],
        },
      },
    },
  },
})
