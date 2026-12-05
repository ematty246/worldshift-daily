/**
 * Build-time feature flags. The developer preview (restoration / port / cell
 * state manipulation) is compiled out of production bundles entirely; no
 * runtime gesture, key sequence or storage value can turn it back on.
 */

/** Vite mode that enables the developer preview: `vite build --mode devpreview`. */
export const DEV_PREVIEW_MODE = 'devpreview';
/** Environment variable that enables the developer preview for any build or playtest. */
export const DEV_PREVIEW_ENV = 'WORLDSHIFT_DEV_PREVIEW';

/** Decides at build time whether the developer preview is compiled in. */
export function resolveDevPreview(mode: string, envValue: string | undefined): boolean {
  if (mode === DEV_PREVIEW_MODE) return true;
  const value = envValue?.trim().toLowerCase();
  return value === '1' || value === 'true';
}
