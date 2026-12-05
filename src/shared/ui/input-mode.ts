/**
 * Phase 7G.1.1: which controls the Help panel explains.
 *
 * Width alone cannot tell a phone from a laptop, so the decision uses what the device can actually do
 * (pointer and hover capability, touch points) and, on hybrid devices, what the player used last.
 * Pure functions only: the client reads the browser, these decide.
 */

export type InputCapabilities = {
  /** `(any-pointer: fine)`: a mouse, trackpad or pen is available. */
  readonly anyFinePointer: boolean;
  /** `(any-pointer: coarse)`: a touch screen is available. */
  readonly anyCoarsePointer: boolean;
  /** `(pointer: coarse)`: the primary pointer is a finger. */
  readonly primaryCoarse: boolean;
  /** `(hover: hover)`: the primary pointer can hover. */
  readonly primaryHover: boolean;
  readonly maxTouchPoints: number;
};

export type InputProfile = 'desktop' | 'touch' | 'hybrid';

/** What the player touched most recently (null before any input). */
export type InputModality = 'mouse' | 'touch' | 'pen' | 'keyboard' | null;

/**
 * - touch only          a phone or tablet: no keyboard shortcuts are shown;
 * - fine pointer only   a desktop: keyboard and mouse;
 * - both                a touch laptop, a tablet with a trackpad: both, ordered by recent use.
 * When the browser answers none of the questions (no media-query support) the desktop view is the safe default,
 * because it is the one that lists every control.
 */
export function classifyInput(c: InputCapabilities): InputProfile {
  const fine = c.anyFinePointer || (c.primaryHover && !c.primaryCoarse);
  const touch = c.anyCoarsePointer || c.primaryCoarse || c.maxTouchPoints > 0;
  if (fine && touch) return 'hybrid';
  if (touch) return 'touch';
  return 'desktop';
}

export type HelpSectionId = 'keyboard' | 'mouse' | 'touch';

/** `keys` are rendered as separate key caps; a lone "/" or "+" is a separator and is drawn as plain text. */
export type HelpRow = {
  readonly keys: readonly string[];
  readonly action: string;
};

export type HelpSection = {
  readonly id: HelpSectionId;
  readonly title: string;
  readonly rows: readonly HelpRow[];
};

/** The text a screen reader or a test sees for a row's keys: "[ / ]", "Shift + Arrow Keys". */
export function keysLabel(row: HelpRow): string {
  return row.keys.join(' ');
}

export function isSeparator(token: string): boolean {
  return token === '/' || token === '+';
}

const KEYBOARD: HelpSection = {
  id: 'keyboard',
  title: 'Keyboard',
  rows: [
    { keys: ['Shift', '+', 'Arrow Keys'], action: 'Move selected island' },
    { keys: ['Q', '/', 'E'], action: 'Rotate left / right' },
    { keys: ['U'], action: 'Undo' },
    { keys: ['[', '/', ']'], action: 'Previous island / Next island' },
    { keys: ['R'], action: 'Reset camera' },
    { keys: ['L'], action: 'Resource legend' },
    { keys: ['H'], action: 'Help' },
    { keys: ['Esc'], action: 'Close active panel' },
  ],
};

const MOUSE: HelpSection = {
  id: 'mouse',
  title: 'Mouse',
  rows: [
    { keys: ['Drag'], action: 'Orbit camera' },
    { keys: ['Scroll'], action: 'Zoom' },
    { keys: ['Right-drag'], action: 'Pan camera' },
    {
      keys: ['Click'],
      action: 'Select an island or a highlighted destination cell',
    },
  ],
};

const TOUCH: HelpSection = {
  id: 'touch',
  title: 'Touch',
  rows: [
    { keys: ['Drag'], action: 'Orbit camera' },
    { keys: ['Pinch'], action: 'Zoom' },
    { keys: ['Two-finger drag'], action: 'Pan camera' },
    {
      keys: ['Tap'],
      action: 'Select an island or a highlighted destination cell',
    },
  ],
};

/**
 * The control sections to show. A desktop gets the keyboard and the mouse, a touch device only gestures, and a hybrid
 * device both, with the one the player used last first.
 */
export function helpSections(
  profile: InputProfile,
  last: InputModality = null
): readonly HelpSection[] {
  if (profile === 'touch') return [TOUCH];
  if (profile === 'desktop') return [KEYBOARD, MOUSE];
  const touchFirst = last === 'touch' || last === 'pen';
  return touchFirst ? [TOUCH, KEYBOARD, MOUSE] : [KEYBOARD, MOUSE, TOUCH];
}
