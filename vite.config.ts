import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['unkernel'] },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Pocket Review',
        short_name: 'Review',
        description: 'Review GitHub pull requests from your phone',
        theme_color: '#0d1117',
        background_color: '#0d1117',
        display: 'standalone',
        orientation: 'portrait',
        start_url: './',
        scope: './',
        share_target: {
          action: './',
          method: 'GET',
          params: { title: 'title', text: 'text', url: 'url' },
        },
        launch_handler: { client_mode: ['navigate-existing', 'auto'] },
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: 'index.html',
        globPatterns: ['**/*.{js,css,html,svg,png,wasm}'],
        globIgnores: ['**/tree-sitter-*.wasm', '**/ts.worker-*.js', '**/unkernel*.wasm', '**/virgl*', '**/kwvk-naga*', '**/vk-host*', '**/host.worker*', 'lsp/**'],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\/difft\.wasm-[\w-]+\.gz$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'difftastic',
              expiration: { maxEntries: 2, maxAgeSeconds: 31536000 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\/tree-sitter-[\w-]+\.wasm$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'nav-grammars',
              expiration: { maxEntries: 20, maxAgeSeconds: 31536000 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\/ts\.worker-[\w-]+\.js$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'nav-typescript',
              expiration: { maxEntries: 2, maxAgeSeconds: 31536000 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: ({ url }) => url.hostname === 'cdn.jsdelivr.net' && url.pathname.startsWith('/npm/@arborium/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'arborium-grammars',
              expiration: { maxEntries: 120, maxAgeSeconds: 31536000 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: ({ url }) => url.hostname === 'avatars.githubusercontent.com',
            handler: 'CacheFirst',
            options: { cacheName: 'avatars', expiration: { maxEntries: 300, maxAgeSeconds: 604800 } },
          },
        ],
      },
    }),
  ],
})
