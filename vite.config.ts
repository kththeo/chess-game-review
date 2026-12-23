import { defineConfig } from 'vite';
import { chesscom } from './server/chesscom.ts';

export default defineConfig({ base: './', plugins: [chesscom()], build: { chunkSizeWarningLimit: 800 } });
