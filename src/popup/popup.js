/**
 * FocusTube v2.0 — Popup Controller (ES Module)
 *
 * Manages settings persistence, active Scheduled Focus Window feedback,
 * pure-SVG 7-day activity bar chart, Focus Streak badge, 15-second
 * anti-impulse friction lock, and the inline Creator Support drawer.
 */

import {
  CREATOR_LINKS,
  DEFAULT_STORAGE,
  FRICTION_DURATION_MS,
  MINUTES_PER_INTERCEPT,
} from '../shared/config.js';
import {
  getEffectiveSettings,
  buildWeeklySeries,
  formatMinutes,
  normalizeStorageState,
} from '../shared/logic.js';
import { renderWeeklyBarChart } from '../shared/chart.js';

// DOM references
const statusPill = document.getElementById('statusPill');
const statusText = document.getElementById('statusText');
const scheduleBanner = document.getElementById('scheduleBanner');
const scheduleBannerText = document.getElementById('scheduleBannerText');

const statIntercepted = document.getElementById('statIntercepted');
const statTimeSaved = document.getElementById('statTimeSaved');
const chartCaption = document.getElementById('chartCaption');
const streakBadge = document.getElementById('streakBadge');
const popupChartHost = document.getElementById('popupChartHost');

const toggleBlockShorts = document.getElementById('toggleBlockShorts');
const toggleSubsFirst = document.getElementById('toggleSubsFirst');
const toggleHideRecs = document.getElementById('toggleHideRecs');
const toggleStrictFriction = document.getElementById('toggleStrictFriction');

const modeSection = document.getElementById('modeSection');
const modeOverrideTag = document.getElementById('modeOverrideTag');
const modeWatchBtn = document.getElementById('modeWatch');
const modeRedirectBtn = document.getElementById('modeRedirect');
const modeHint = document.getElementById('modeHint');

const frictionPanel = document.getElementById('frictionPanel');
const frictionCountdown = document.getElementById('frictionCountdown');
const frictionCopy = document.getElementById('frictionCopy');
const frictionBarFill = document.getElementById('frictionBarFill');
const btnFrictionCancel = document.getElementById('btnFrictionCancel');
const btnFrictionConfirm = document.getElementById('btnFrictionConfirm');

const supportDrawer = document.getElementById('supportDrawer');
const btnToggleSupport = document.getElementById('btnToggleSupport');
const btnCloseSupport = document.getElementById('btnCloseSupport');
const btnOpenOptions = document.getElementById('btnOpenOptions');
const linkBuyCoffee = document.getElementById('linkBuyCoffee');
const linkGitHub = document.getElementById('linkGitHub');
const linkReportIssue = document.getElementById('linkReportIssue');
const btnCopyShare = document.getElementById('btnCopyShare');

let state = { ...DEFAULT_STORAGE };

// Friction lock state
let frictionActive = false;
let frictionUnlocked = false;
let frictionStartTs = 0;
let frictionRafId = null;

// Copy button reset timer
let copyResetTimer = null;

// Hydrate centralized creator links from src/shared/config.js
linkBuyCoffee.href = CREATOR_LINKS.buyMeACoffee;
linkGitHub.href = CREATOR_LINKS.githubRepo;
linkReportIssue.href = CREATOR_LINKS.reportIssue;

function formatInteger(value) {
  return (Number(value) || 0).toLocaleString();
}

function renderCompactChart() {
  const series = buildWeeklySeries(state.dailyStats);
  renderWeeklyBarChart(popupChartHost, series, {
    compact: true,
    onBarHover: (item) => {
      chartCaption.textContent = `${item.shortDay} · ${item.blocked} blocked (${formatMinutes(item.savedMinutes)})`;
    },
    onBarLeave: () => {
      chartCaption.textContent = '7-day activity';
    },
  });
}

function render() {
  const effective = getEffectiveSettings(state);
  const isActive = Boolean(effective.blockShorts);
  const isScheduled = isActive && effective.scheduleState.isActive;

  // Header status pill
  statusPill.classList.toggle('is-active', isActive && !isScheduled);
  statusPill.classList.toggle('is-scheduled', isScheduled);
  statusText.textContent = !isActive ? 'Paused' : isScheduled ? 'Focus Window' : 'Active';

  // Active Focus Window banner
  if (isScheduled) {
    const names = effective.scheduleState.activeWindows.map((w) => w.name).join(', ');
    scheduleBannerText.textContent = `${names} · Hard Redirect active`;
    scheduleBanner.hidden = false;
  } else {
    scheduleBanner.hidden = true;
  }

  // Hero stats & Focus Streak
  statIntercepted.textContent = formatInteger(state.routesInterceptedCount);
  statTimeSaved.textContent = formatMinutes(state.routesInterceptedCount * MINUTES_PER_INTERCEPT);

  const streak = Math.max(0, Math.floor(Number(state.focusStreakDays) || 0));
  streakBadge.textContent = streak === 1 ? '1-day streak' : `${streak}-day streak`;
  streakBadge.classList.toggle('is-zero', streak === 0);

  renderCompactChart();

  // Switches
  toggleBlockShorts.checked = isActive;
  toggleBlockShorts.setAttribute('aria-checked', String(isActive));

  toggleSubsFirst.checked = Boolean(state.subscriptionsFirst);
  toggleSubsFirst.setAttribute('aria-checked', String(Boolean(state.subscriptionsFirst)));

  toggleHideRecs.checked = Boolean(state.hideRecommendations);
  toggleHideRecs.setAttribute('aria-checked', String(Boolean(state.hideRecommendations)));

  toggleStrictFriction.checked = Boolean(state.strictFriction);
  toggleStrictFriction.setAttribute('aria-checked', String(Boolean(state.strictFriction)));

  // Segmented mode selector
  const effectiveWatch = effective.shortsMode !== 'redirect';
  modeWatchBtn.classList.toggle('is-selected', effectiveWatch);
  modeWatchBtn.setAttribute('aria-checked', String(effectiveWatch));

  modeRedirectBtn.classList.toggle('is-selected', !effectiveWatch);
  modeRedirectBtn.setAttribute('aria-checked', String(!effectiveWatch));

  modeOverrideTag.hidden = !isScheduled;
  modeSection.classList.toggle('is-disabled', !isActive);

  if (isScheduled) {
    const dest = state.subscriptionsFirst ? 'Subscriptions' : 'YouTube Home';
    modeHint.textContent = `Scheduled window forces Hard Redirect to ${dest}.`;
  } else if (state.shortsMode === 'redirect') {
    const dest = state.subscriptionsFirst ? 'Subscriptions' : 'YouTube Home';
    modeHint.textContent = `Redirects /shorts/ links immediately to ${dest}.`;
  } else {
    modeHint.textContent = 'Rewrites /shorts/ links to the horizontal /watch player.';
  }
}

async function updateSettings(patch) {
  state = { ...state, ...patch };
  render();
  await chrome.storage.local.set(patch);
}

function cancelFrictionLock() {
  if (frictionRafId !== null) {
    window.cancelAnimationFrame(frictionRafId);
    frictionRafId = null;
  }
  frictionActive = false;
  frictionUnlocked = false;
  frictionPanel.hidden = true;
  frictionBarFill.style.width = '0%';
  toggleBlockShorts.checked = Boolean(state.blockShorts);
  toggleBlockShorts.setAttribute('aria-checked', String(Boolean(state.blockShorts)));
}

function stepFrictionCountdown(now) {
  if (!frictionActive) return;

  const elapsed = Math.max(0, now - frictionStartTs);
  const progress = Math.min(1, elapsed / FRICTION_DURATION_MS);
  const remainingMs = Math.max(0, FRICTION_DURATION_MS - elapsed);
  const remainingSeconds = Math.ceil(remainingMs / 1000);

  frictionBarFill.style.width = `${(progress * 100).toFixed(2)}%`;

  if (remainingMs > 0) {
    frictionCountdown.textContent = `${remainingSeconds}s`;
    btnFrictionConfirm.textContent = `Wait ${remainingSeconds}s`;
    btnFrictionConfirm.disabled = true;
    frictionRafId = window.requestAnimationFrame(stepFrictionCountdown);
  } else {
    frictionUnlocked = true;
    frictionRafId = null;
    frictionCountdown.textContent = 'Unlocked';
    frictionCopy.textContent = 'Cooldown complete. Confirm to pause Shorts blocking.';
    btnFrictionConfirm.textContent = 'Disable Blocker';
    btnFrictionConfirm.disabled = false;
  }
}

function startFrictionLock() {
  toggleBlockShorts.checked = true;
  toggleBlockShorts.setAttribute('aria-checked', 'true');

  if (frictionActive) return;

  frictionActive = true;
  frictionUnlocked = false;
  frictionStartTs = performance.now();

  frictionCopy.textContent = 'Pause briefly before disabling Shorts protection.';
  frictionCountdown.textContent = '15s';
  btnFrictionConfirm.textContent = 'Wait 15s';
  btnFrictionConfirm.disabled = true;
  frictionBarFill.style.width = '0%';
  frictionPanel.hidden = false;

  frictionRafId = window.requestAnimationFrame(stepFrictionCountdown);
}

function setSupportDrawerOpen(open) {
  supportDrawer.hidden = !open;
  btnToggleSupport.setAttribute('aria-expanded', String(open));
}

toggleBlockShorts.addEventListener('change', () => {
  const wantsEnabled = toggleBlockShorts.checked;
  if (wantsEnabled) {
    cancelFrictionLock();
    updateSettings({ blockShorts: true });
    return;
  }

  const effective = getEffectiveSettings(state);
  if (effective.strictFriction && !frictionUnlocked) {
    startFrictionLock();
    return;
  }

  cancelFrictionLock();
  updateSettings({ blockShorts: false });
});

btnFrictionCancel.addEventListener('click', cancelFrictionLock);

btnFrictionConfirm.addEventListener('click', () => {
  if (!frictionUnlocked) return;
  cancelFrictionLock();
  updateSettings({ blockShorts: false });
});

modeWatchBtn.addEventListener('click', () => {
  if (state.shortsMode === 'watch') return;
  updateSettings({ shortsMode: 'watch' });
});

modeRedirectBtn.addEventListener('click', () => {
  if (state.shortsMode === 'redirect') return;
  updateSettings({ shortsMode: 'redirect' });
});

toggleSubsFirst.addEventListener('change', () => {
  updateSettings({ subscriptionsFirst: toggleSubsFirst.checked });
});

toggleHideRecs.addEventListener('change', () => {
  updateSettings({ hideRecommendations: toggleHideRecs.checked });
});

toggleStrictFriction.addEventListener('change', () => {
  const nextValue = toggleStrictFriction.checked;
  const effective = getEffectiveSettings({ ...state, strictFriction: nextValue });
  if (!effective.strictFriction && frictionActive) {
    cancelFrictionLock();
  }
  updateSettings({ strictFriction: nextValue });
});

btnToggleSupport.addEventListener('click', () => {
  setSupportDrawerOpen(supportDrawer.hidden);
});

btnCloseSupport.addEventListener('click', () => {
  setSupportDrawerOpen(false);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !supportDrawer.hidden) {
    setSupportDrawerOpen(false);
  }
});

btnOpenOptions.addEventListener('click', () => {
  if (chrome.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  }
});

btnCopyShare.addEventListener('click', async () => {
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

  btnCopyShare.textContent = 'Copied!';
  btnCopyShare.classList.add('is-copied');

  if (copyResetTimer !== null) {
    window.clearTimeout(copyResetTimer);
  }
  copyResetTimer = window.setTimeout(() => {
    btnCopyShare.textContent = 'Copy Share Link';
    btnCopyShare.classList.remove('is-copied');
    copyResetTimer = null;
  }, 2000);
});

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

chrome.storage.local
  .get(Object.keys(DEFAULT_STORAGE))
  .then((stored) => {
    state = normalizeStorageState(stored);
    render();
  })
  .catch((err) => {
    console.error('[FocusTube] Failed to load popup state:', err);
    render();
  });
