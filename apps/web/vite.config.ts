import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';
import tailwindcss from '@tailwindcss/vite';

const apiTarget = `http://127.0.0.1:${process.env.PORT || '3000'}`;

export default defineConfig({
  build: {
    // Serve even small font subsets as local files under CSP font-src 'self'.
    assetsInlineLimit: file => file.endsWith('.woff2') ? false : undefined,
  },
  plugins: [
    svelte(),
    tailwindcss(),
    VitePWA({
      includeManifestIcons: false,
      injectRegister: 'script-defer',
      manifest: {
        name: 'Смотрим вместе',
        short_name: 'Вместе',
        description: 'Синхронный просмотр видео и чат с друзьями',
        lang: 'ru',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#061226',
        theme_color: '#061226',
        icons: [
          { src: '/icons/192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Cache only the app shell. Room state, uploads, chat and streams stay online.
        globPatterns: ['index.html', 'registerSW.js', 'assets/index-*.{js,css}', 'assets/{golos-text,lora}-{cyrillic,extra,latin}-wght-*.woff2', 'icons/*.{png,svg}', 'movie-night.webp'],
        navigateFallbackAllowlist: [/^\/(?:r\/[A-Za-z0-9_-]+\/?)?(?:\?.*)?$/],
        navigateFallbackDenylist: [/^\/(?:api|socket\.io)(?:\/|\?|$)/],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': apiTarget,
      '/socket.io': {
        target: apiTarget,
        ws: true,
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
    proxy: {
      '/api': apiTarget,
      '/socket.io': {
        target: apiTarget,
        ws: true,
      },
    },
  },
});
