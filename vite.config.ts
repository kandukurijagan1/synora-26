import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('vite/preload-helper') || id.includes('commonjsHelpers')) return 'vendor';
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('\\react\\') || id.includes('\\react-dom\\')) {
            return 'vendor';
          }
          if (id.includes('@supabase/supabase-js')) return 'supabase';
          if (id.includes('/jspdf/') || id.includes('\\jspdf\\')) return 'jspdf';
          if (
            id.includes('/qrcode/') ||
            id.includes('\\qrcode\\') ||
            id.includes('qr-code-styling')
          ) {
            return 'qr-gen';
          }
          if (
            id.includes('/jsqr/') ||
            id.includes('\\jsqr\\') ||
            id.includes('html5-qrcode')
          ) {
            return 'qr-scan';
          }
          if (id.includes('/jszip/') || id.includes('\\jszip\\')) return 'zip';
          if (id.includes('lucide-react')) return 'icons';
          return undefined;
        },
      },
    },
  },
});
