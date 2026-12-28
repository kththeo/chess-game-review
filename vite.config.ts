import { defineConfig } from 'vite';
import { chesscom } from './server/chesscom.ts';
import { openingsState } from './server/openings.ts';

export default defineConfig({ base: './', plugins: [chesscom(), openingsState()], build: { chunkSizeWarningLimit: 800 } });
