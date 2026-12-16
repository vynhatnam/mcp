import { defineConfig } from 'vite';
const backend = process.env.RECRUIT_API_URL || 'http://127.0.0.1:8000';
export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: {
    '/api': { target: backend, changeOrigin: true, timeout: 300000, proxyTimeout: 300000 },
    '/media': { target: backend, changeOrigin: true },
  } },
  preview: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: {
    '/api': { target: backend, changeOrigin: true }, '/media': { target: backend, changeOrigin: true },
  } },
});
