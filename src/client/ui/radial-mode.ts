import { usesRadialControls } from '../../shared/ui/radial-layout';

/**
 * Whether this device uses the radial island controls (phones and small touch screens, portrait or landscape). It
 * reads the input type as well as the size, like the rest of the HUD, so a narrow desktop window is not mistaken for
 * a phone and a tablet is not shrunk into one.
 */
export function currentRadialMode(): boolean {
  const touchPrimary = window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(hover: none)').matches;
  return usesRadialControls({ touchPrimary, width: window.innerWidth, height: window.innerHeight });
}

/** Calls `onChange` whenever the answer changes (rotation, resizing, a different input becoming primary). */
export function watchRadialMode(onChange: (radial: boolean) => void): () => void {
  let last = currentRadialMode();
  const check = (): void => {
    const next = currentRadialMode();
    if (next === last) return;
    last = next;
    onChange(next);
  };
  const queries = [window.matchMedia('(pointer: coarse)'), window.matchMedia('(hover: none)')];
  for (const query of queries) query.addEventListener('change', check);
  window.addEventListener('resize', check);
  window.addEventListener('orientationchange', check);
  return () => {
    for (const query of queries) query.removeEventListener('change', check);
    window.removeEventListener('resize', check);
    window.removeEventListener('orientationchange', check);
  };
}
