import { defineConfig } from 'vite';
import { buildMeta, buildJson } from './build-info.js';

const meta = buildMeta();
// Relative base so the build works on GitHub Pages under /<repo-name>/
export default defineConfig(({ mode }) => ({
  base: './',
  define: {
    __BUILD__: JSON.stringify(meta.label), // shown in the corner of the page
    __BUILD_N__: JSON.stringify(meta.n),   // compared with build.json to offer an update
  },
  plugins: [buildJson(meta)],
  // lights.html: the light test bench (the yard from afar, day / night, sun patches), published next to the game.
  // The single-file build (--mode single) packs the game alone: a second page would split the code into shared chunks.
  build: { target: 'es2022', rollupOptions: { input: mode === 'single' ? { main: 'index.html' } : { main: 'index.html', lights: 'lights.html' } } },
}));
