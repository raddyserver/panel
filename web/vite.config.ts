import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: process.env.VITE_DEMO_MODE === 'true' ? './' : '/',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8480',
    },
  },
  build: {
    outDir: process.env.VITE_DEMO_MODE === 'true' ? 'dist-demo' : 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (
            id.includes('@codemirror') ||
            id.includes('@lezer') ||
            id.includes('@uiw/react-codemirror') ||
            id.includes('/codemirror/')
          ) {
            return 'codemirror';
          }
          if (id.includes('lucide-react')) {
            return 'icons';
          }
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
            return 'react-vendor';
          }
        },
      },
    },
  },
});
