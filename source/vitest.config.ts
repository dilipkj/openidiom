import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  resolve: {
    alias: [
      { find: 'openidiom/providers', replacement: r('./packages/sdk/src/providers/index.ts') },
      { find: 'openidiom/claude', replacement: r('./packages/sdk/src/claude/index.ts') },
      { find: 'openidiom/agent', replacement: r('./packages/sdk/src/agent/index.ts') },
      { find: 'openidiom/web', replacement: r('./packages/sdk/src/web/index.ts') },
      { find: 'openidiom', replacement: r('./packages/sdk/src/index.ts') },
      { find: '@openidiom/server', replacement: r('./packages/server/src/index.ts') },
    ],
  },
  test: { include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'], environment: 'node', testTimeout: 20000 },
});
