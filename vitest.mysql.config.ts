import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ['server/tests/**/*.test.ts'],
      fileParallelism: false,
      testTimeout: 60000,
      hookTimeout: 30000,
    },
  }),
);
