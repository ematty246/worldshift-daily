import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { devvit } from '@devvit/start/vite';
import { DEV_PREVIEW_ENV, resolveDevPreview } from './src/shared/build-flags.ts';

export default defineConfig(({ mode }) => {
  const devPreview = resolveDevPreview(mode, process.env[DEV_PREVIEW_ENV]);
  if (devPreview) console.warn('\n[worldshift] DEVELOPER PREVIEW BUILD – do not publish this bundle.\n');
  return {
    build: { license: { fileName: 'dependency-licenses.md' } },
    plugins: [
      devvit(),
      {
        name: 'worldshift-redistribution-notices',
        generateBundle() {
          const files = ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'node_modules/meshoptimizer/LICENSE.md'];
          const source = files.map((path) => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n\n');
          this.emitFile({ type: 'asset', fileName: 'worldshift-notices.txt', source });
        },
      },
    ],
    define: {
      // Replaced at compile time, so production bundles drop the preview code completely.
      __WORLDSHIFT_DEV_PREVIEW__: JSON.stringify(devPreview),
    },
  };
});
