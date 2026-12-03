/**
 * FocusTube — ES Module Bridge for Shared Core Logic
 *
 * Re-exports all universal core helpers cleanly as named ES exports for
 * service_worker.js, popup.js, options.js, and Node.js verification scripts.
 */

import './core.js';

const core = globalThis.__FocusTubeCore;

export const {
  MINUTES_PER_INTERCEPT,
  HISTORY_DAYS,
  BACKUP_SCHEMA_VERSION,
  isYouTubeHostname,
  normalizeChannelHandle,
  extractChannelHandleFromUrl,
  isChannelWhitelisted,
  classifyYouTubeUrl,
  getShortsRedirectTarget,
  parseTimeToMinutes,
  isScheduleWindowActive,
  getActiveScheduleState,
  getEffectiveSettings,
  getDateKey,
  getLastNDaysKeys,
  pruneDailyStats,
  applyTelemetryUpdate,
  buildWeeklySeries,
  formatMinutes,
  validateBackupPayload,
  normalizeStorageState,
} = core;

export default core;
