import { urlHost } from '../../shared/player/player';

/**
 * Client-side avatar diagnostics (Phase 6A). The profile falls back to a
 * monogram for four different reasons; this tells them apart in the browser
 * console without logging any identity data (host names only, never paths):
 *
 *   none     the server sent no avatar (Reddit reported no Snoovatar, or see `devvit logs`)
 *   loaded   the Reddit image loaded
 *   blocked  the post's Content Security Policy refused the image (a Reddit platform rule; never bypassed)
 *   failed   the image request failed for another reason (network, HTTP error, removed image)
 */

export type AvatarOutcome = 'none' | 'loaded' | 'blocked' | 'failed';

const blockedHosts = new Set<string>();
const reported = new Set<string>();
let watching = false;

/** Records image hosts refused by the page's Content Security Policy. Safe to call repeatedly. */
export function watchImagePolicy(): void {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  document.addEventListener('securitypolicyviolation', (event) => {
    if (event.effectiveDirective.startsWith('img-src') || event.violatedDirective.startsWith('img-src')) {
      blockedHosts.add(urlHost(event.blockedURI));
    }
  });
}

function log(outcome: AvatarOutcome, host: string): void {
  const key = `${outcome}:${host}`;
  if (reported.has(key)) return;
  reported.add(key);
  if (outcome === 'loaded') console.info(`[WorldShift] Reddit avatar loaded from ${host}.`);
  else if (outcome === 'none') console.info('[WorldShift] The server sent no avatar for this account; showing the monogram. The server log line "[player] … avatar=…" says why.');
  else if (outcome === 'blocked') {
    console.warn(`[WorldShift] The Reddit avatar from ${host} was blocked by this post's Content Security Policy (img-src); showing the monogram.`);
  } else console.warn(`[WorldShift] The Reddit avatar from ${host} failed to load (network or HTTP error); showing the monogram.`);
}

/** Reports why an avatar is or is not shown, and returns the outcome (also written to the element). */
export function reportAvatar(element: HTMLElement, url: string | null, result: 'loaded' | 'error' | 'none'): Promise<AvatarOutcome> {
  if (result === 'none' || url === null) {
    element.dataset['avatar'] = 'none';
    log('none', '');
    return Promise.resolve('none');
  }
  const host = urlHost(url);
  if (result === 'loaded') {
    element.dataset['avatar'] = 'loaded';
    log('loaded', host);
    return Promise.resolve('loaded');
  }
  // The violation event and the image error can arrive in either order: give the event a moment.
  return new Promise((resolve) => {
    setTimeout(() => {
      const outcome: AvatarOutcome = blockedHosts.has(host) ? 'blocked' : 'failed';
      element.dataset['avatar'] = outcome;
      log(outcome, host);
      resolve(outcome);
    }, 50);
  });
}
