const SESSION_REQUIRED_API = /^\/api\/(player|progress|leaderboard|community|stats|settings|onboarding|clue)(?:[/?]|$)/;

/** API routes protected by the trusted Reddit privacy-session middleware. */
export function requiresPlayerSession(url: string): boolean {
  return SESSION_REQUIRED_API.test(url);
}
