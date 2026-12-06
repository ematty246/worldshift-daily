import { accountFetch } from '../player/account-fetch';
import { loadMode } from '../../shared/modes/mode-load';
import { SettingsQueue, type SendResult } from '../../shared/settings/settings-queue';
import { SETTINGS_ENDPOINT, applyPatch, changedFromDefaults, parseSettingsPatchValue, parseSettingsResponse, type SettingsPatch } from '../../shared/settings/settings';
import { browserFetch } from '../daily/DailyGate';
import { readLocalSettings, writeLocalSettings, type SettingsSink } from '../utils/preferences';

const PENDING_KEY = 'worldshift:settings-pending';
/** How long the game waits for the saved settings before it starts with this device's copy. */
const LOAD_TIMEOUT_MS = 2500;
const SEND_TIMEOUT_MS = 6000;

function readPending(): SettingsPatch {
  try {
    const raw = window.localStorage.getItem(PENDING_KEY);
    if (raw === null) return {};
    const parsed = parseSettingsPatchValue(JSON.parse(raw));
    return parsed.ok ? parsed.value : {};
  } catch {
    return {};
  }
}

function writePending(pending: SettingsPatch | null): void {
  try {
    if (pending === null) window.localStorage.removeItem(PENDING_KEY);
    else window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    // Local storage can be unavailable; the changes are then retried for as long as the page stays open.
  }
}

async function put(patch: SettingsPatch): Promise<SendResult> {
  try {
    const response = await accountFetch(SETTINGS_ENDPOINT, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
      cache: 'no-store',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (response.ok) return 'ok';
    if (response.status === 401) return 'unauthorized';
    // A request the server rejected as invalid would be rejected again: drop it rather than retry for ever.
    if (response.status === 400) return 'ok';
    return 'retry';
  } catch {
    return 'retry';
  }
}

/**
 * Keeps a signed-in player's settings on the server, so they survive closing the game and follow the player to
 * another device. This device's local storage stays as the first-paint cache and is the only copy a guest has.
 *
 *  - `hydrate()` runs before the world, audio and weather start: it loads the saved settings and puts them in local
 *    storage, where the constructors read them, so nothing starts from defaults and then overwrites a saved choice.
 *  - `save()` queues a change; the newest value of each setting always wins, failures are retried, and changes that
 *    did not arrive are kept locally and sent again on the next visit.
 */
export class SettingsSync implements SettingsSink {
  private readonly queue: SettingsQueue;

  constructor() {
    this.queue = new SettingsQueue({
      send: put,
      scheduler: {
        set: (run, ms) => window.setTimeout(run, ms),
        clear: (handle) => {
          if (typeof handle === 'number') window.clearTimeout(handle);
        },
      },
      onPending: writePending,
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.queue.busy) this.queue.flushNow();
    });
    window.addEventListener('pagehide', () => {
      if (this.queue.busy) this.queue.flushNow();
    });
  }

  save(patch: SettingsPatch): void {
    this.queue.enqueue(patch);
  }

  /** Loads the saved settings into local storage. Never rejects and never waits longer than a few seconds. */
  async hydrate(): Promise<void> {
    const pending = readPending();
    try {
      const result = await loadMode({ fetchImpl: browserFetch, url: SETTINGS_ENDPOINT, parse: parseSettingsResponse, timeoutMs: LOAD_TIMEOUT_MS, maxAttempts: 1 });
      if (result.ok) {
        if (result.value.saved) {
          // The saved copy, with anything this device chose that has not been delivered yet laid on top.
          writeLocalSettings(applyPatch(result.value.settings, pending));
        } else {
          // Bootstrap only actual local choices. Defaults are not player intent and must never
          // race a later read of an existing account's settings (for example after a timeout).
          this.queue.enqueue(changedFromDefaults(readLocalSettings()));
        }
      }
    } catch {
      // The device's copy is used; changes are still sent when the server answers.
    }
    this.queue.restore(pending);
  }
}
