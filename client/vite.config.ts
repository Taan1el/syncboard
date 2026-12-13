/// <reference types="vitest" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { localFirstBuild } from './localBuild.js';

// `npm run build:pages` builds with --mode pages: assets are served from
// /syncboard/ on GitHub Pages and the client runs in the browser instead of
// connecting to the server. That build is a local-first app: a
// Content-Security-Policy with no external hosts, a web app manifest and an
// offline service worker.
export default defineConfig(({ mode }) => {
  const isPagesBuild = mode === 'pages';
  const env = loadEnv(mode, process.cwd(), '');
  const target = env.VITE_API_TARGET || 'http://localhost:4000';

  return {
    plugins: [
      react(),
      ...(isPagesBuild
        ? [localFirstBuild({
            base: '/syncboard/',
            id: 'syncboard',
            name: 'SyncBoard',
            description: 'A private kanban board that stays in this browser and syncs between your own tabs.',
          })]
        : []),
    ],
    base: isPagesBuild ? '/syncboard/' : '/',
    // Fonts stay files, never data: URIs, so the policy can forbid data: fonts.
    build: { assetsInlineLimit: isPagesBuild ? 0 : undefined },
    define: {
      'import.meta.env.VITE_DEMO_MODE': JSON.stringify(isPagesBuild ? 'true' : 'false'),
    },
    server: {
      port: 5173,
      proxy: {
        '/api': { target, changeOrigin: true },
        '/ws': { target: target.replace(/^http/, 'ws'), ws: true },
      },
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
    },
  };
});
