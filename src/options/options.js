/**
 * FocusTube v2.0 — Full-Page Options Dashboard Controller (ES Module)
 *
 * Manages Core Controls, Channel Whitelist, Scheduled Focus Windows,
 * Expanded 7-Day Activity SVG Chart with hover tooltips, JSON Backup
 * Export/Import, friction-protected Telemetry Reset, and Creator Support links.
 */

import {
  EXTENSION_VERSION,
  CREATOR_LINKS,
  DEFAULT_STORAGE,
  FRICTION_DURATION_MS,
  MINUTES_PER_INTERCEPT,
} from '../shared/config.js';
import {
  normalizeChannelHandle,
  parseTimeToMinutes,
  isScheduleWindowActive,
  getEffectiveSettings,
  getDateKey,
  buildWeeklySeries,
  formatMinutes,
  validateBackupPayload,
  normalizeStorageState,
} from '../shared/logic.js';
import { renderWeeklyBarChart } from '../shared/chart.js';

// Mon -> Sun display order mapped to JS Date.getDay() values
const DAY_BUTTONS = [
  { day: 1, label: 'M', full: 'Monday' },
  { day: 2, label: 'T', full: 'Tuesday' },
  { day: 3, label: 'W', full: 'Wednesday' },
  { day: 4, label: 'T', full: 'Thursday' },
  { day: 5, label: 'F', full: 'Friday' },
  { day: 6, label: 'S', full: 'Saturday' },
  { day: 0, label: 'S', full: 'Sunday' },
];

// Topbar & status elements
const versionPill = document.getElementById('versionPill');
const streakPillText = document.getElementById('streakPillText');
const statusPill = document.getElementById('statusPill');
const statusText = document.getElementById('statusText');

// Core controls
const toggleBlockShorts = document.getElementById('toggleBlockShorts');
const toggleSubsFirst = document.getElementById('toggleSubsFirst');
const toggleHideRecs = document.getElementById('toggleHideRecs');
const toggleStrictFriction = document.getElementById('toggleStrictFriction');
const modeSection = document.getElementById('modeSection');
const scheduleOverridePill = document.getElementById('scheduleOverridePill');
const modeWatch = document.getElementById('modeWatch');
const modeRedirect = document.getElementById('modeRedirect');

// Schedule windows
const btnAddWindow = document.getElementById('btnAddWindow');
const scheduleList = document.getElementById('scheduleList');

// Whitelist
const wlModeWatch = document.getElementById('wlModeWatch');
const wlModeBypass = document.getElementById('wlModeBypass');
const whitelistForm = document.getElementById('whitelistForm');
const whitelistInput = document.getElementById('whitelistInput');
const whitelistFeedback = document.getElementById('whitelistFeedback');
const whitelistChips = document.getElementById('whitelistChips');

// Insights & expanded chart
const metric7dBlocked = document.getElementById('metric7dBlocked');
const metric7dSaved = document.getElementById('metric7dSaved');
const metricAllIntercepted = document.getElementById('metricAllIntercepted');
const metricUiHidden = document.getElementById('metricUiHidden');
const optionsChartHost = document.getElementById('optionsChartHost');
const chartTooltip = document.getElementById('chartTooltip');

// Data management
const btnExportJson = document.getElementById('btnExportJson');
const btnImportJson = document.getElementById('btnImportJson');
const fileImportInput = document.getElementById('fileImportInput');
const backupFeedback = document.getElementById('backupFeedback');
const btnResetTelemetry = document.getElementById('btnResetTelemetry');

// Support links
const optLinkBuyCoffee = document.getElementById('optLinkBuyCoffee');
const optLinkGitHub = document.getElementById('optLinkGitHub');
const optLinkReportIssue = document.getElementById('optLinkReportIssue');
const optBtnCopyShare = document.getElementById('optBtnCopyShare');

let state = { ...DEFAULT_STORAGE };
let copyTimer = null;

// Hydrate static config values
versionPill.textContent = `v${EXTENSION_VERSION.split('.').slice(0, 2).join('.')}`;
optLinkBuyCoffee.href = CREATOR_LINKS.buyMeACoffee;
optLinkGitHub.href = CREATOR_LINKS.githubRepo;
optLinkReportIssue.href = CREATOR_LINKS.reportIssue;

/**
 * Reusable 15-second friction controller for sensitive actions (Disable Blocker / Reset Telemetry).
 */
function createFrictionController({
  panel,
  timerEl,
  copyEl,
  barEl,
  cancelBtn,
  confirmBtn,
  confirmLabel,
  onConfirm,
  onCancel,
}) {
  let active = false;
  let unlocked = false;
  let startTs = 0;
  let rafId = null;

  function cancel() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    active = false;
    unlocked = false;
    panel.hidden = true;
    barEl.style.width = '0%';
    if (typeof onCancel === 'function') onCancel();
  }

  function step(now) {
    if (!active) return;
    const elapsed = Math.max(0, now - startTs);
    const progress = Math.min(1, elapsed / FRICTION_DURATION_MS);
    const remainingMs = Math.max(0, FRICTION_DURATION_MS - elapsed);
    const secs = Math.ceil(remainingMs / 1000);

    barEl.style.width = `${(progress * 100).toFixed(2)}%`;

    if (remainingMs > 0) {
      timerEl.textContent = `${secs}s`;
      confirmBtn.textContent = `Wait ${secs}s`;
      confirmBtn.disabled = true;
      rafId = window.requestAnimationFrame(step);
    } else {
      unlocked = true;
      rafId = null;
      timerEl.textContent = 'Unlocked';
      copyEl.textContent = 'Cooldown complete. Click below to confirm.';
      confirmBtn.textContent = confirmLabel;
      confirmBtn.disabled = false;
    }
  }

  function start(initialMessage) {
    if (active) return;
    active = true;
    unlocked = false;
    startTs = performance.now();
    copyEl.textContent = initialMessage;
    timerEl.textContent = '15s';
    confirmBtn.textContent = 'Wait 15s';
    confirmBtn.disabled = true;
    barEl.style.width = '0%';
    panel.hidden = false;
    rafId = window.requestAnimationFrame(step);
  }

  cancelBtn.addEventListener('click', cancel);
  confirmBtn.addEventListener('click', () => {
    if (!unlocked) return;
    cancel();
    onConfirm();
  });

  return {
    start,
    cancel,
    isUnlocked: () => unlocked,
    isActive: () => active,
  };
}

const blockFriction = createFrictionController({
  panel: document.getElementById('blockFrictionPanel'),
  timerEl: document.getElementById('blockFrictionTimer'),
  copyEl: document.getElementById('blockFrictionCopy'),
  barEl: document.getElementById('blockFrictionBar'),
  cancelBtn: document.getElementById('btnBlockFrictionCancel'),
  confirmBtn: document.getElementById('btnBlockFrictionConfirm'),
  confirmLabel: 'Disable Blocker',
  onCancel: () => {
    toggleBlockShorts.checked = Boolean(state.blockShorts);
  },
  onConfirm: () => {
    updateSettings({ blockShorts: false });
  },
});

const resetFriction = createFrictionController({
  panel: document.getElementById('resetFrictionPanel'),
  timerEl: document.getElementById('resetFrictionTimer'),
  copyEl: document.getElementById('resetFrictionCopy'),
  barEl: document.getElementById('resetFrictionBar'),
  cancelBtn: document.getElementById('btnResetFrictionCancel'),
  confirmBtn: document.getElementById('btnResetFrictionConfirm'),
  confirmLabel: 'Confirm Reset',
  onConfirm: () => {
    executeTelemetryReset();
  },
});

/**
 * Persist partial setting updates to chrome.storage.local.
 */
async function updateSettings(patch) {
  state = { ...state, ...patch };
  render();
  await chrome.storage.local.set(patch);
}

/**
 * Show temporary feedback below an input/action area.
 */
function showFeedback(el, text, kind = 'success') {
  el.textContent = text;
  el.className = `feedback-text ${kind === 'error' ? 'is-error' : 'is-success'}`;
  el.hidden = false;
}

/**
 * Render the expanded pure-SVG 7-Day Activity Bar Chart with interactive hover tooltips.
 */
function renderExpandedChart() {
  const series = buildWeeklySeries(state.dailyStats);
  const total7dBlocked = series.reduce((sum, d) => sum + d.blocked, 0);
  const total7dMinutes = total7dBlocked * MINUTES_PER_INTERCEPT;

  metric7dBlocked.textContent = total7dBlocked.toLocaleString();
  metric7dSaved.textContent = formatMinutes(total7dMinutes);
  metricAllIntercepted.textContent = (Number(state.routesInterceptedCount) || 0).toLocaleString();
  metricUiHidden.textContent = (Number(state.shortsBlockedCount) || 0).toLocaleString();

  renderWeeklyBarChart(optionsChartHost, series, {
    compact: false,
    onBarHover: (item, barEl) => {
      const hostRect = optionsChartHost.getBoundingClientRect();
      const barRect = barEl.getBoundingClientRect();
      const leftPx = barRect.left - hostRect.left + barRect.width / 2;
      const topPx = Math.max(24, barRect.top - hostRect.top - 8);

      const strong = document.createElement('strong');
      strong.textContent = `${item.labelDate} (${item.dateKey})`;
      const br = document.createElement('br');
      const summary = document.createTextNode(
        `${item.blocked} intercepted · ${formatMinutes(item.savedMinutes)} saved`
      );
      chartTooltip.replaceChildren(strong, br, summary);
      chartTooltip.style.left = `${leftPx.toFixed(1)}px`;
      chartTooltip.style.top = `${topPx.toFixed(1)}px`;
      chartTooltip.hidden = false;
    },
    onBarLeave: () => {
      chartTooltip.hidden = true;
    },
  });
}

/**
 * Render Scheduled Focus Windows list.
 */
function renderScheduleWindows() {
  const windows = Array.isArray(state.focusSchedules) ? state.focusSchedules : [];
  const now = new Date();
  const fragment = document.createDocumentFragment();

  windows.forEach((win, index) => {
    const isLive = isScheduleWindowActive(win, now);
    const startMin = parseTimeToMinutes(win.startTime);
    const endMin = parseTimeToMinutes(win.endTime);
    const isOvernight = startMin !== null && endMin !== null && startMin > endMin;

    const card = document.createElement('div');
    card.className = `schedule-item${isLive ? ' is-live' : ''}`;

    const top = document.createElement('div');
    top.className = 'schedule-item-top';

    const nameWrap = document.createElement('div');
    nameWrap.className = 'schedule-name-wrap';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'schedule-name-input';
    nameInput.value = win.name || 'Focus Window';
    nameInput.maxLength = 60;
    nameInput.setAttribute('aria-label', 'Focus window name');
    nameInput.addEventListener('change', () => {
      const nextWindows = windows.map((item, idx) =>
        idx === index ? { ...item, name: nameInput.value.trim() || 'Focus Window' } : item
      );
      updateSettings({ focusSchedules: nextWindows });
    });
    nameWrap.appendChild(nameInput);

    if (isLive) {
      const liveBadge = document.createElement('span');
      liveBadge.className = 'live-badge';
      liveBadge.textContent = 'Active now';
      nameWrap.appendChild(liveBadge);
    }

    const rightControls = document.createElement('div');
    rightControls.className = 'schedule-controls-right';

    const switchLabel = document.createElement('label');
    switchLabel.className = 'switch';
    const switchInput = document.createElement('input');
    switchInput.type = 'checkbox';
    switchInput.role = 'switch';
    switchInput.checked = Boolean(win.enabled);
    switchInput.setAttribute('aria-label', `Enable ${win.name}`);
    switchInput.addEventListener('change', () => {
      const nextWindows = windows.map((item, idx) =>
        idx === index ? { ...item, enabled: switchInput.checked } : item
      );
      updateSettings({ focusSchedules: nextWindows });
    });
    const switchTrack = document.createElement('span');
    switchTrack.className = 'switch-track';
    switchLabel.append(switchInput, switchTrack);
    rightControls.appendChild(switchLabel);

    if (windows.length > 1) {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-icon-remove';
      removeBtn.title = 'Remove focus window';
      removeBtn.setAttribute('aria-label', `Remove ${win.name}`);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        const nextWindows = windows.filter((_, idx) => idx !== index);
        updateSettings({ focusSchedules: nextWindows });
      });
      rightControls.appendChild(removeBtn);
    }

    top.append(nameWrap, rightControls);

    const timeRow = document.createElement('div');
    timeRow.className = 'schedule-time-row';

    const timeRange = document.createElement('div');
    timeRange.className = 'time-range';

    const startInput = document.createElement('input');
    startInput.type = 'time';
    startInput.className = 'time-input';
    startInput.value = win.startTime || '09:00';
    startInput.setAttribute('aria-label', 'Start time');
    startInput.addEventListener('change', () => {
      if (parseTimeToMinutes(startInput.value) === null) return;
      const nextWindows = windows.map((item, idx) =>
        idx === index ? { ...item, startTime: startInput.value } : item
      );
      updateSettings({ focusSchedules: nextWindows });
    });

    const sep = document.createElement('span');
    sep.className = 'time-sep';
    sep.textContent = 'to';

    const endInput = document.createElement('input');
    endInput.type = 'time';
    endInput.className = 'time-input';
    endInput.value = win.endTime || '17:00';
    endInput.setAttribute('aria-label', 'End time');
    endInput.addEventListener('change', () => {
      if (parseTimeToMinutes(endInput.value) === null) return;
      const nextWindows = windows.map((item, idx) =>
        idx === index ? { ...item, endTime: endInput.value } : item
      );
      updateSettings({ focusSchedules: nextWindows });
    });

    timeRange.append(startInput, sep, endInput);
    if (isOvernight) {
      const tag = document.createElement('span');
      tag.className = 'overnight-tag';
      tag.textContent = 'Overnight';
      timeRange.appendChild(tag);
    }

    const dayPills = document.createElement('div');
    dayPills.className = 'day-pills';
    dayPills.setAttribute('role', 'group');
    dayPills.setAttribute('aria-label', 'Active days');

    const activeDays = new Set(Array.isArray(win.days) ? win.days : []);
    for (const { day, label, full } of DAY_BUTTONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const selected = activeDays.has(day);
      btn.className = `day-pill${selected ? ' is-selected' : ''}`;
      btn.textContent = label;
      btn.title = full;
      btn.setAttribute('aria-pressed', String(selected));
      btn.addEventListener('click', () => {
        const nextSet = new Set(activeDays);
        if (nextSet.has(day)) {
          nextSet.delete(day);
        } else {
          nextSet.add(day);
        }
        const nextWindows = windows.map((item, idx) =>
          idx === index ? { ...item, days: [...nextSet].sort() } : item
        );
        updateSettings({ focusSchedules: nextWindows });
      });
      dayPills.appendChild(btn);
    }

    timeRow.append(timeRange, dayPills);

    const frictionLabel = document.createElement('label');
    frictionLabel.className = 'schedule-footer-check';
    const frictionCheck = document.createElement('input');
    frictionCheck.type = 'checkbox';
    frictionCheck.checked = Boolean(win.enforceFriction);
    frictionCheck.addEventListener('change', () => {
      const nextWindows = windows.map((item, idx) =>
        idx === index ? { ...item, enforceFriction: frictionCheck.checked } : item
      );
      updateSettings({ focusSchedules: nextWindows });
    });
    const frictionText = document.createElement('span');
    frictionText.textContent = 'Enforce 15s Strict Friction Lock during this window';
    frictionLabel.append(frictionCheck, frictionText);

    card.append(top, timeRow, frictionLabel);
    fragment.appendChild(card);
  });

  scheduleList.replaceChildren(fragment);
}

/**
 * Render Channel Whitelist chips & action mode selector.
 */
function renderWhitelist() {
  const isBypass = state.whitelistBehavior === 'bypass';
  wlModeWatch.classList.toggle('is-selected', !isBypass);
  wlModeWatch.setAttribute('aria-checked', String(!isBypass));
  wlModeBypass.classList.toggle('is-selected', isBypass);
  wlModeBypass.setAttribute('aria-checked', String(isBypass));

  const channels = Array.isArray(state.channelWhitelist) ? state.channelWhitelist : [];
  if (channels.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'chip-empty';
    empty.textContent = 'No channels whitelisted yet.';
    whitelistChips.replaceChildren(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const handle of channels) {
    const chip = document.createElement('span');
    chip.className = 'channel-chip';

    const label = document.createElement('span');
    label.textContent = handle;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'chip-remove';
    removeBtn.setAttribute('aria-label', `Remove ${handle}`);
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => {
      const next = channels.filter((c) => c !== handle);
      updateSettings({ channelWhitelist: next });
    });

    chip.append(label, removeBtn);
    fragment.appendChild(chip);
  }

  whitelistChips.replaceChildren(fragment);
}

/**
 * Render all Options dashboard sections.
 */
function render() {
  const effective = getEffectiveSettings(state);
  const isActive = Boolean(effective.blockShorts);
  const isScheduled = isActive && effective.scheduleState.isActive;

  statusPill.classList.toggle('is-active', isActive && !isScheduled);
  statusPill.classList.toggle('is-scheduled', isScheduled);
  statusText.textContent = !isActive ? 'Paused' : isScheduled ? 'Focus Window' : 'Active';

  const streak = Math.max(0, Math.floor(Number(state.focusStreakDays) || 0));
  streakPillText.textContent = streak === 1 ? '1-day streak' : `${streak}-day streak`;

  toggleBlockShorts.checked = isActive;
  toggleBlockShorts.setAttribute('aria-checked', String(isActive));
  toggleSubsFirst.checked = Boolean(state.subscriptionsFirst);
  toggleSubsFirst.setAttribute('aria-checked', String(Boolean(state.subscriptionsFirst)));
  toggleHideRecs.checked = Boolean(state.hideRecommendations);
  toggleHideRecs.setAttribute('aria-checked', String(Boolean(state.hideRecommendations)));
  toggleStrictFriction.checked = Boolean(state.strictFriction);
  toggleStrictFriction.setAttribute('aria-checked', String(Boolean(state.strictFriction)));

  const isWatch = effective.shortsMode !== 'redirect';
  modeWatch.classList.toggle('is-selected', isWatch);
  modeWatch.setAttribute('aria-checked', String(isWatch));
  modeRedirect.classList.toggle('is-selected', !isWatch);
  modeRedirect.setAttribute('aria-checked', String(!isWatch));

  scheduleOverridePill.hidden = !isScheduled;
  modeSection.classList.toggle('is-disabled', !isActive);

  renderScheduleWindows();
  renderWhitelist();
  renderExpandedChart();
}

/**
 * Clear telemetry via background service worker.
 */
async function executeTelemetryReset() {
  try {
    await chrome.runtime.sendMessage({ type: 'RESET_STATS' });
    showFeedback(backupFeedback, 'Telemetry counters, 7-day history, and streak have been reset.', 'success');
  } catch {
    await chrome.storage.local.set({
      shortsBlockedCount: 0,
      routesInterceptedCount: 0,
      dailyStats: {},
      focusStreakDays: 0,
      streakLastActiveDate: null,
    });
    showFeedback(backupFeedback, 'Telemetry reset locally.', 'success');
  }
}

// Event listeners — Core Controls
toggleBlockShorts.addEventListener('change', () => {
  if (toggleBlockShorts.checked) {
    blockFriction.cancel();
    updateSettings({ blockShorts: true });
    return;
  }

  const effective = getEffectiveSettings(state);
  if (effective.strictFriction && !blockFriction.isUnlocked()) {
    toggleBlockShorts.checked = true;
    blockFriction.start('Pause briefly before disabling Shorts protection.');
    return;
  }

  blockFriction.cancel();
  updateSettings({ blockShorts: false });
});

modeWatch.addEventListener('click', () => updateSettings({ shortsMode: 'watch' }));
modeRedirect.addEventListener('click', () => updateSettings({ shortsMode: 'redirect' }));
toggleSubsFirst.addEventListener('change', () =>
  updateSettings({ subscriptionsFirst: toggleSubsFirst.checked })
);
toggleHideRecs.addEventListener('change', () =>
  updateSettings({ hideRecommendations: toggleHideRecs.checked })
);
toggleStrictFriction.addEventListener('change', () => {
  const next = toggleStrictFriction.checked;
  const effective = getEffectiveSettings({ ...state, strictFriction: next });
  if (!effective.strictFriction) {
    blockFriction.cancel();
    resetFriction.cancel();
  }
  updateSettings({ strictFriction: next });
});

// Add custom Scheduled Focus Window
btnAddWindow.addEventListener('click', () => {
  const current = Array.isArray(state.focusSchedules) ? state.focusSchedules : [];
  const newWin = {
    id: `custom-${Date.now()}`,
    name: `Focus Window ${current.length + 1}`,
    enabled: true,
    startTime: '13:00',
    endTime: '15:00',
    days: [1, 2, 3, 4, 5],
    enforceFriction: true,
  };
  updateSettings({ focusSchedules: [...current, newWin] });
});

// Whitelist controls
wlModeWatch.addEventListener('click', () => updateSettings({ whitelistBehavior: 'watch' }));
wlModeBypass.addEventListener('click', () => updateSettings({ whitelistBehavior: 'bypass' }));

whitelistForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const normalized = normalizeChannelHandle(whitelistInput.value);

  if (!normalized) {
    showFeedback(
      whitelistFeedback,
      'Enter a valid handle (e.g. @JeffNippard) or YouTube channel URL.',
      'error'
    );
    return;
  }

  const current = Array.isArray(state.channelWhitelist) ? state.channelWhitelist : [];
  if (current.includes(normalized)) {
    showFeedback(whitelistFeedback, `${normalized} is already whitelisted.`, 'error');
    return;
  }

  whitelistInput.value = '';
  showFeedback(whitelistFeedback, `Added ${normalized} to your whitelist.`, 'success');
  updateSettings({ channelWhitelist: [...current, normalized] });
});

// Backup Export (JSON)
btnExportJson.addEventListener('click', () => {
  const payload = {
    app: 'FocusTube',
    schemaVersion: 2,
    extensionVersion: EXTENSION_VERSION,
    exportedAt: new Date().toISOString(),
    data: state,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `focustube-backup-${getDateKey()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);

  showFeedback(backupFeedback, 'Exported settings and focus stats to JSON.', 'success');
});

// Backup Import (JSON)
btnImportJson.addEventListener('click', () => {
  fileImportInput.value = '';
  fileImportInput.click();
});

fileImportInput.addEventListener('change', async () => {
  const file = fileImportInput.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const validated = validateBackupPayload(parsed);

    if (!validated.ok) {
      throw new Error(validated.error);
    }

    await chrome.storage.local.set(validated.data);
    try {
      await chrome.runtime.sendMessage({ type: 'SYNC_NOW' });
    } catch {
      // storage.onChanged will still synchronize service worker
    }

    showFeedback(backupFeedback, 'Backup imported and applied successfully.', 'success');
  } catch (err) {
    showFeedback(
      backupFeedback,
      err instanceof Error ? err.message : 'Invalid JSON backup file.',
      'error'
    );
  }
});

// Reset Telemetry (protected by 15s friction lock when Strict Friction is active)
btnResetTelemetry.addEventListener('click', () => {
  const effective = getEffectiveSettings(state);
  if (effective.strictFriction) {
    resetFriction.start('Pause briefly before clearing your 7-day history and Focus Streak.');
    return;
  }
  executeTelemetryReset();
});

// Copy Share Link
optBtnCopyShare.addEventListener('click', async () => {
  const url = CREATOR_LINKS.shareUrl;
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const input = document.createElement('textarea');
    input.value = url;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    input.remove();
  }

  optBtnCopyShare.textContent = 'Copied!';
  optBtnCopyShare.classList.add('is-copied');

  if (copyTimer !== null) window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => {
    optBtnCopyShare.textContent = 'Copy Share Link';
    optBtnCopyShare.classList.remove('is-copied');
    copyTimer = null;
  }, 2000);
});

// Live-sync when storage updates from popup or YouTube tabs
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;

  let changed = false;
  for (const key of Object.keys(DEFAULT_STORAGE)) {
    if (changes[key] !== undefined) {
      state[key] = changes[key].newValue;
      changed = true;
    }
  }

  if (changed) {
    render();
  }
});

// Periodic refresh every 30s so active schedule indicators update live
window.setInterval(() => {
  render();
}, 30000);

// Initial hydrate
chrome.storage.local
  .get(Object.keys(DEFAULT_STORAGE))
  .then((stored) => {
    state = normalizeStorageState(stored);
    render();
  })
  .catch((err) => {
    console.error('[FocusTube] Failed to load options state:', err);
    render();
  });
