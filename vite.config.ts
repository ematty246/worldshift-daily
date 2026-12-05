import { defineConfig } from 'vite';
import { devvit } from '@devvit/start/vite';
import { DEV_PREVIEW_ENV, resolveDevPreview } from './src/shared/build-flags.ts';

export default defineConfig(({ mode }) => {
  const devPreview = resolveDevPreview(mode, process.env[DEV_PREVIEW_ENV]);
  if (devPreview) console.warn('\n[worldshift] DEVELOPER PREVIEW BUILD – do not publish this bundle.\n');
  return {
    plugins: [devvit()],
    define: {
      // Replaced at compile time, so production bundles drop the preview code completely.
      __WORLDSHIFT_DEV_PREVIEW__: JSON.stringify(devPreview),
    },
  };
});
