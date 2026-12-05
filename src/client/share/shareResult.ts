import { showShareSheet } from '@devvit/web/client';

/**
 * Official, player-initiated sharing (Phase 6F). Nothing here publishes anything by itself:
 *   - `copyText` puts the message on the clipboard when the player presses Copy.
 *   - `openShareSheet` asks Devvit for its share sheet (the official `showShareSheet`: "the native share sheet or copy
 *     to clipboard depending on device") when the player presses Share. It shares a link to the current post along
 *     with the text, so the text passed here has no link of its own.
 * Posting a Reddit comment needs the `permissions.reddit.asUser` grant in devvit.json, which this app does not request.
 */

export type CopyResult = 'copied' | 'manual';

/** Tries the async Clipboard API, then the legacy selection copy; otherwise the player copies by hand from the dialog. */
export async function copyText(text: string, field: HTMLTextAreaElement | null): Promise<CopyResult> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    // Fall through to the selection-based copy (an iframe may refuse the async API).
  }
  if (field) {
    field.focus();
    field.select();
    field.setSelectionRange(0, text.length);
    try {
      if (document.execCommand('copy')) return 'copied';
    } catch {
      // The text stays selected so the player can copy it with the keyboard or the long-press menu.
    }
  }
  return 'manual';
}

export type SheetResult = 'opened' | 'unavailable';

export async function openShareSheet(title: string, text: string): Promise<SheetResult> {
  try {
    await showShareSheet({ title, text });
    return 'opened';
  } catch {
    return 'unavailable';
  }
}
