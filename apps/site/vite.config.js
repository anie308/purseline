import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // so the built site works in any folder
  server: { port: 4100, strictPort: true, host: '127.0.0.1' },
  build: {
    rollupOptions: {
      input: ['index.html', 'docs.html', 'terms.html', 'privacy.html', 'contact.html'],
      // Motion marks its files "use client", which means nothing here.
      onwarn: (warning, show) => warning.code !== 'MODULE_LEVEL_DIRECTIVE' && show(warning),
    },
    chunkSizeWarningLimit: 1000, // three.js, which loads only when the 3D logo is near
  },
});
