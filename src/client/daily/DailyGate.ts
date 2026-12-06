import { accountFetch } from '../player/account-fetch';
import type { DailyChallenge } from '../../shared/daily/daily-challenge';
import { loadDailyChallenge, type LoadFailure } from '../../shared/daily/daily-load';
import { h } from '../ui/dom';

/** Real network call used by the game; tests inject their own. */
export function browserFetch(url: string, init: { signal: AbortSignal; cache: 'no-store' }): Promise<Response> {
  return accountFetch(url, init);
}

/**
 * Full-screen loading and error state shown before the 3D world exists.
 * Resolves only once a valid challenge has loaded: failures show a clear
 * message and a Try again button instead of a broken or empty game.
 */
export function loadChallengeWithGate(app: HTMLElement): Promise<DailyChallenge> {
  const title = h('h1', { class: 'gate-title', text: 'WorldShift Daily' });
  const status = h('p', { class: 'gate-status', attrs: { role: 'status', 'aria-live': 'polite' } });
  const detail = h('p', { class: 'gate-detail muted small', attrs: { hidden: '' } });
  const spinner = h('div', { class: 'gate-spinner', attrs: { 'aria-hidden': 'true' } });
  const retry = h('button', { class: 'action primary gate-retry', text: 'Try again', attrs: { type: 'button', hidden: '' } });
  const gate = h('main', { class: 'gate', attrs: { 'aria-label': 'Loading today’s challenge' } }, [
    h('div', { class: 'gate-card panel' }, [title, spinner, status, detail, retry]),
  ]);
  app.append(gate);

  return new Promise<DailyChallenge>((resolve) => {
    const showLoading = (text: string): void => {
      gate.classList.remove('is-error');
      spinner.hidden = false;
      retry.hidden = true;
      detail.hidden = true;
      status.textContent = text;
    };
    const showFailure = (failure: LoadFailure): void => {
      gate.classList.add('is-error');
      spinner.hidden = true;
      status.textContent = failure.message;
      detail.textContent = `Details: ${failure.detail} (after ${failure.attempts} ${failure.attempts === 1 ? 'try' : 'tries'})`;
      detail.hidden = false;
      retry.hidden = false;
      retry.focus();
    };
    const run = async (): Promise<void> => {
      showLoading('Preparing today’s challenge…');
      const result = await loadDailyChallenge({
        fetchImpl: browserFetch,
        onRetry: (attempt, max) => showLoading(`Still trying… (attempt ${attempt} of ${max})`),
      });
      if (result.ok) {
        gate.remove();
        resolve(result.challenge);
      } else {
        showFailure(result.failure);
      }
    };
    retry.addEventListener('click', () => void run());
    void run();
  });
}
