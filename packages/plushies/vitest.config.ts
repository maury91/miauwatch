import { defineConfig } from 'vitest/config';

import { plushies } from './vite.mjs';

export default defineConfig({
  plugins: [plushies()],
  resolve: { conditions: ['source'] },
  test: { environment: 'jsdom', globals: true, include: ['src/**/*.test.{ts,tsx}'] },
});
