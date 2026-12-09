import { defineConfig } from 'vite';

export default defineConfig({
    // Relative paths, so the built dist/ folder works from any web folder (GitHub Pages, a NAS, anything static).
    base: './',
    server: { host: true, port: 5173 },
    preview: { host: true, port: 4173 },
});
