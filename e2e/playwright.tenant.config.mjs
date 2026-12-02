import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tenant',
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    storageState: '.auth/state.json',
    headless: !process.env.HEADED,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
});
