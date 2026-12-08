import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Served at the root of chat.michaelrooney.dev, so the default base '/'
  // is correct (no /<repo>/ prefix like a github.io project page).
  server: {
    // `npm run dev` forwards /api to the deployed Worker. Turnstile only
    // issues valid tokens on chat.michaelrooney.dev, so chat requests from
    // localhost are expected to fail verification (403). Use dev for
    // layout/styling work; test real chats on the live site.
    proxy: {
      '/api': {
        target: 'https://chat.michaelrooney.dev',
        changeOrigin: true,
      },
    },
  },
})
