import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))
export default defineConfig({
  root: here('../../..'), base: './',
  build: { emptyOutDir: false, rollupOptions: { input: [here('./index.html'), here('./shipped.html')] } },
})
