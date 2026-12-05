/**
 * Phase 7F.1: which input events may start audio, and a plain description of
 * the browser for the audio diagnostics.
 *
 * Browsers only let audio start inside a handler of an *activation-triggering*
 * event (HTML "user activation"): keydown (not Escape), mousedown,
 * pointerdown from a mouse, pointerup from touch or pen, touchend, and click.
 * A touch `pointerdown` is NOT one of them: on Android and iOS the first
 * event of a tap carries no activation. Phase 7F created the AudioContext
 * there, and the browser left that context suspended with its resume()
 * promise pending for good, which then held back every later attempt.
 */

export type ActivationInput = {
  readonly type: string;
  /** PointerEvent.pointerType, when the event is a pointer event. */
  readonly pointerType?: string | null;
  /** KeyboardEvent.key, when the event is a key event. */
  readonly key?: string | null;
};

/** The events the gesture listener subscribes to (capture phase). */
export const ACTIVATION_EVENT_TYPES = ['pointerdown', 'pointerup', 'mousedown', 'touchend', 'click', 'keydown'] as const;

export function isActivationEvent(input: ActivationInput): boolean {
  switch (input.type) {
    case 'keydown':
      return input.key !== 'Escape';
    case 'mousedown':
    case 'touchend':
    case 'click':
      return true;
    case 'pointerdown':
      return input.pointerType === 'mouse';
    case 'pointerup':
      return input.pointerType !== 'mouse' && input.pointerType !== undefined && input.pointerType !== null && input.pointerType !== '';
    default:
      return false;
  }
}

/**
 * Whether the browser itself says this moment carries activation. Where the
 * User Activation API is missing (older Safari) the event type decides alone.
 */
export function activationAllows(api: { readonly isActive: boolean } | null): boolean {
  return api === null ? true : api.isActive;
}

// ------------------------------------------------------------ environment (diagnostics only)
export type AudioPlatform = {
  readonly os: 'Android' | 'iOS' | 'Windows' | 'macOS' | 'Linux' | 'ChromeOS' | 'other';
  readonly browser: string;
  /** An in-app browser (Android WebView, iOS WKWebView), e.g. a native Reddit app. */
  readonly webview: boolean;
  /** The user agent names Reddit (a hint only; apps do not promise this). */
  readonly redditApp: boolean;
};

/**
 * A readable guess at the browser from the user agent, for the diagnostics
 * panel only: no behaviour depends on it. iPadOS reports itself as a Mac,
 * so a "Mac" with touch points counts as iOS.
 */
export function describePlatform(userAgent: string, maxTouchPoints = 0): AudioPlatform {
  const ua = userAgent;
  const iPadAsMac = /Macintosh/.test(ua) && maxTouchPoints > 1;
  const os: AudioPlatform['os'] = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(ua) || iPadAsMac
      ? 'iOS'
      : /CrOS/.test(ua)
        ? 'ChromeOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Macintosh|Mac OS X/.test(ua)
            ? 'macOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'other';
  const androidWebView = os === 'Android' && /; wv\)/.test(ua);
  // iOS in-app browsers use WKWebView: Safari's engine without the "Safari/" token.
  const iosWebView = os === 'iOS' && /AppleWebKit/.test(ua) && !/Safari\//.test(ua);
  const browser = /SamsungBrowser\//.test(ua)
    ? 'Samsung Internet'
    : /EdgA?\/|Edg\//.test(ua)
      ? 'Edge'
      : /Firefox\/|FxiOS\//.test(ua)
        ? 'Firefox'
        : /CriOS\//.test(ua)
          ? 'Chrome (iOS)'
          : androidWebView
            ? 'Android WebView'
            : iosWebView
              ? 'iOS WebView'
              : /Chrome\//.test(ua)
                ? 'Chrome'
                : /Safari\//.test(ua)
                  ? 'Safari'
                  : 'unknown';
  return { os, browser, webview: androidWebView || iosWebView, redditApp: /reddit/i.test(ua) };
}

/** Decibels full scale of an RMS level (−∞ shown as −120). */
export function levelDb(rms: number): number {
  return rms > 0.000001 ? Math.max(-120, 20 * Math.log10(rms)) : -120;
}
