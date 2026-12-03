/**
 * FocusTube — Centralized Configuration & Creator Links
 *
 * All external URLs and product defaults live here so they can be updated
 * from a single place prior to Chrome Web Store submission.
 */

export const EXTENSION_VERSION = '2.0.0';

export const CREATOR_LINKS = Object.freeze({
  buyMeACoffee: 'https://buymeacoffee.com/focustube',
  githubRepo: 'https://github.com/focustube/focustube',
  reportIssue: 'https://github.com/focustube/focustube/issues',
  shareUrl: 'https://github.com/focustube/focustube',
});

export const FRICTION_DURATION_MS = 15000;
export const MINUTES_PER_INTERCEPT = 1.5;
export const HISTORY_DAYS = 7;

export const DEFAULT_SCHEDULES = Object.freeze([
  Object.freeze({
    id: 'deep-work',
    name: 'Deep Work / Study Hours',
    enabled: false,
    startTime: '09:00',
    endTime: '17:00',
    days: [1, 2, 3, 4, 5], // Mon–Fri
    enforceFriction: true,
  }),
  Object.freeze({
    id: 'late-night',
    name: 'Late-Night Anti-Doomscroll',
    enabled: false,
    startTime: '22:30',
    endTime: '06:30',
    days: [0, 1, 2, 3, 4, 5, 6], // Every day
    enforceFriction: true,
  }),
]);

export const DEFAULT_SETTINGS = Object.freeze({
  blockShorts: true,
  shortsMode: 'watch', // 'watch' | 'redirect'
  subscriptionsFirst: false,
  hideRecommendations: false,
  strictFriction: true,
  channelWhitelist: [], // normalized lowercase handles e.g. ['@jeffnippard']
  whitelistBehavior: 'bypass', // 'bypass' | 'watch'
  focusSchedules: DEFAULT_SCHEDULES.map((s) => ({ ...s, days: [...s.days] })),
});

export const DEFAULT_STATS = Object.freeze({
  shortsBlockedCount: 0,
  routesInterceptedCount: 0,
  dailyStats: {}, // { 'YYYY-MM-DD': { blocked, savedMinutes, uiHidden, shortsWatched, active } }
  focusStreakDays: 0,
  streakLastActiveDate: null,
});

export const DEFAULT_STORAGE = Object.freeze({
  ...DEFAULT_SETTINGS,
  ...DEFAULT_STATS,
});
