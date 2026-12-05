import { context, reddit } from '@devvit/web/server';
import { rateSubjectFor, readRequestIdentity, type IdentitySource } from '../../shared/player/identity';
import type { RateSubject } from '../../shared/modes/rate-limit';

/**
 * The production `IdentitySource`: the Devvit server request context (filled
 * by the Devvit runtime from Reddit's request metadata) and the Reddit API.
 * This is the only place the server reads who a player is. Client query
 * strings, bodies and custom headers are never consulted.
 */
export const devvitIdentity: IdentitySource = {
  readContext: () => ({
    userId: context.userId,
    username: context.username,
    snoovatar: context.snoovatar,
    loid: context.loid,
  }),
  fetchCurrentUser: async () => {
    const user = await reddit.getCurrentUser();
    return user ? { id: user.id, username: user.username } : undefined;
  },
  fetchSnoovatar: (username) => reddit.getSnoovatarUrl(username),
};

/** Who the current request is charged to by rate limits (no API calls). */
export function currentRateSubject(): RateSubject {
  return rateSubjectFor(readRequestIdentity(devvitIdentity));
}
