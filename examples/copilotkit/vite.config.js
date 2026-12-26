import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The chat's server runs beside the page. See server.mjs.
export default defineConfig({ plugins: [react()], server: { proxy: { '/api/copilotkit': `http://127.0.0.1:${process.env.CHAT_PORT ?? 8788}` } } });
