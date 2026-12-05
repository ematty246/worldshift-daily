import { parseEnvironmentTimeMode, type EnvironmentTimeMode } from './time-of-day.ts';

/** The slice of Web Storage the setting needs, so it can be tested with an in-memory fake. */
export type KeyValueStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export const ENVIRONMENT_TIME_STORAGE_KEY = 'worldshift:environment-time';

/** Reads the saved Environment Time; missing, unknown or unreadable storage means Automatic. */
export function loadEnvironmentTime(storage: () => KeyValueStorage): EnvironmentTimeMode {
  try {
    return parseEnvironmentTimeMode(storage().getItem(ENVIRONMENT_TIME_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

/** Saves the selection. Automatic is the default, so it is stored as the absence of a value. */
export function saveEnvironmentTime(storage: () => KeyValueStorage, mode: EnvironmentTimeMode): void {
  try {
    if (mode === 'auto') storage().removeItem(ENVIRONMENT_TIME_STORAGE_KEY);
    else storage().setItem(ENVIRONMENT_TIME_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable inside sandboxed iframes; the choice then lasts for the session only.
  }
}
