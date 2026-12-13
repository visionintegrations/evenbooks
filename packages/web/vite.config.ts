import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The engine API (packages/server) listens on :8088 in dev. Paths in the OpenAPI spec already start
// with /api, so the client uses a same-origin base and Vite proxies /api to the engine.
const API_TARGET = process.env.EVENBOOKS_API_URL ?? 'http://localhost:8088';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5180,
    strictPort: false,
    // Playwright writes traces under test-results while it runs; watching them crashes the watcher (EBUSY on Windows).
    watch: { ignored: ['**/test-results*/**', '**/playwright-report/**'] },
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
    },
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        // Long-lived vendor chunks: framework code changes far less often than screens.
        manualChunks: {
          react: ['react', 'react-dom'],
          tanstack: ['@tanstack/react-router', '@tanstack/react-query', '@tanstack/react-table'],
          forms: ['react-hook-form', '@hookform/resolvers', 'zod'],
          radix: ['radix-ui'],
        },
      },
    },
  },
});
