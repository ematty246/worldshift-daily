/**
 * The state of the phone's Focus Camera mode, without any DOM or camera in it.
 *
 * Entering remembers the camera exactly as it was (`restore`); leaving hands that same value back, once. While
 * active the radial ring is hidden and island taps are ignored, so the ring can never reopen by itself. Entering
 * again while active changes nothing (the first remembered view stays), so repeated taps cannot make the saved view
 * drift or duplicate anything.
 */
export class FocusMode<R> {
  private current: { readonly islandId: string; readonly restore: R } | null = null;

  get active(): boolean {
    return this.current !== null;
  }

  get islandId(): string | null {
    return this.current?.islandId ?? null;
  }

  /** The radial ring may be shown only while Focus mode is off. */
  get ringAllowed(): boolean {
    return this.current === null;
  }

  /** Island taps select (and so could reopen the ring) only while Focus mode is off. */
  get selectionLocked(): boolean {
    return this.current !== null;
  }

  /** Starts Focus mode. Returns false (and keeps the first remembered view) when it is already active. */
  enter(islandId: string, restore: R): boolean {
    if (this.current) return false;
    this.current = { islandId, restore };
    return true;
  }

  /** Ends Focus mode and returns the view remembered on entry (null when it was not active). */
  exit(): R | null {
    const restore = this.current?.restore ?? null;
    this.current = null;
    return restore;
  }

  /** The selection changed: Focus mode belongs to one island and ends when another (or none) is selected. */
  selectionChanged(selected: string | null): boolean {
    return this.current !== null && selected !== this.current.islandId;
  }
}
