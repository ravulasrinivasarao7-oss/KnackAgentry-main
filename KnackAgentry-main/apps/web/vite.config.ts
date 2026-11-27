import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Same-origin API in dev, matching CloudFront in AWS (/v1/* routes to the API)
    proxy: { '/v1': 'http://localhost:3000' },
  },
  build: { outDir: 'dist', sourcemap: true },
});
