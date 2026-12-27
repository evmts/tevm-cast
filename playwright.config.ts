import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4173';

export default defineConfig({
  testDir: './e2e',
  // Keep browser tests separate from Bun's *.test.ts and *.spec.ts suite.
  testMatch: '**/*.pw.ts',
  use: { baseURL },
  webServer: {
    command: 'pnpm preview --host 127.0.0.1 --port 4173 --strictPort',
    url: baseURL,
  },
});
