#!/usr/bin/env node
/**
 * FocusTube v2.0 — Automated Zero-Dependency Unit & Edge-Case Verification Suite
 *
 * Uses only Node.js built-in modules (`node:assert/strict`, `node:fs`, `node:path`, `node:child_process`).
 * Run via: `node tests/verify.js`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { CREATOR_LINKS, DEFAULT_SETTINGS, DEFAULT_STORAGE } from '../src/shared/config.js';
import {
  classifyYouTubeUrl,
  getShortsRedirectTarget,
  normalizeChannelHandle,
  extractChannelHandleFromUrl,
  isChannelWhitelisted,
  isScheduleWindowActive,
  getEffectiveSettings,
  pruneDailyStats,
  applyTelemetryUpdate,
  buildWeeklySeries,
  formatMinutes,
  validateBackupPayload,
  normalizeStorageState,
} from '../src/shared/logic.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
  console.log('-'.repeat(title.length));
}

function makeLocalDate(dayOfWeek, hour, minute) {
  return new Date(2026, 11, 6 + dayOfWeek, hour, minute, 0, 0);
}

function simulateRouteDecision(url, settings, { channelHandle = null, now = new Date() } = {}) {
  const effective = getEffectiveSettings(settings, now);
  const route = classifyYouTubeUrl(url);
  if (!route.isYouTube || !route.url) {
    return { action: 'allow', targetUrl: null, reason: 'non-youtube' };
  }

  if (effective.blockShorts && route.isShorts) {
    const isWhitelisted = isChannelWhitelisted(channelHandle, effective.channelWhitelist);
    if (isWhitelisted && effective.whitelistBehavior === 'bypass') {
      return { action: 'allow', targetUrl: null, reason: 'whitelisted-bypass' };
    }
    const forceWatch = isWhitelisted && effective.whitelistBehavior === 'watch' && Boolean(route.videoId);
    const targetUrl = getShortsRedirectTarget(route, effective, { forceWatch });
    return {
      action: targetUrl ? 'redirect' : 'allow',
      targetUrl,
      reason: forceWatch
        ? 'whitelisted-watch'
        : effective.scheduleState.isActive
          ? 'schedule-hard-redirect'
          : effective.shortsMode,
    };
  }

  if (effective.subscriptionsFirst && route.isExactHome) {
    return {
      action: 'redirect',
      targetUrl: `${route.url.origin}/feed/subscriptions`,
      reason: 'subscriptions-first',
    };
  }

  return { action: 'allow', targetUrl: null, reason: 'normal-route' };
}

// ============================================================================
// 1. Manifest V3 Schema, File Integrity & Static Analysis
// ============================================================================
section('1. Manifest V3 Schema & Asset Integrity');

test('manifest.json is valid MV3 v2.0.0 with least-privilege permissions, CSP, and options_page', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.strictEqual(manifest.manifest_version, 3);
  assert.strictEqual(manifest.version, '2.0.0');
  assert.strictEqual(manifest.options_page, 'src/options/options.html');
  assert.deepStrictEqual([...manifest.permissions].sort(), ['declarativeNetRequest', 'storage', 'webNavigation']);
  assert.deepStrictEqual(manifest.host_permissions, ['*://*.youtube.com/*']);
  assert.strictEqual(
    manifest.content_security_policy?.extension_pages,
    "script-src 'self'; object-src 'self'"
  );
  assert.strictEqual(manifest.background.type, 'module');
  assert.strictEqual(manifest.content_scripts[0].run_at, 'document_start');
});

test('every script, CSS, rule, popup, options page, and icon in manifest.json exists on disk', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const refs = new Set([
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_page,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.declarative_net_request.rule_resources.map((r) => r.path),
    ...manifest.content_scripts.flatMap((cs) => [...(cs.css || []), ...(cs.js || [])]),
  ]);

  assert.ok(refs.size >= 10, `Expected at least 10 referenced assets, got ${refs.size}`);
  for (const rel of refs) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Referenced file missing: ${rel}`);
    assert.ok(fs.statSync(abs).size > 0, `Referenced file is empty: ${rel}`);
  }
});

test('PNG icons have valid signatures and exact dimensions (16, 48, 128)', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  for (const [sizeStr, rel] of Object.entries(manifest.icons)) {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    assert.strictEqual(buf.toString('hex', 0, 8), '89504e470d0a1a0a', `Bad PNG magic: ${rel}`);
    assert.strictEqual(buf.readUInt32BE(16), Number(sizeStr), `${rel} width mismatch`);
    assert.strictEqual(buf.readUInt32BE(20), Number(sizeStr), `${rel} height mismatch`);
  }
});

test('all JS files pass Node syntax check', () => {
  const jsFiles = [
    'src/shared/config.js',
    'src/shared/core.js',
    'src/shared/logic.js',
    'src/shared/chart.js',
    'src/background/service_worker.js',
    'src/content/content.js',
    'src/popup/popup.js',
    'src/options/options.js',
  ];

  for (const rel of jsFiles) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
  }
});

test('popup.js and options.js DOM ID bindings all exist in their HTML templates', () => {
  const pairs = [
    ['src/popup/popup.html', 'src/popup/popup.js'],
    ['src/options/options.html', 'src/options/options.js'],
  ];
  for (const [htmlRel, jsRel] of pairs) {
    const html = fs.readFileSync(path.join(ROOT, htmlRel), 'utf8');
    const js = fs.readFileSync(path.join(ROOT, jsRel), 'utf8');
    const ids = [...js.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
    assert.ok(ids.length >= 15, `Expected >= 15 DOM bindings in ${jsRel}`);
    for (const id of ids) {
      assert.ok(html.includes(`id="${id}"`), `Missing id="${id}" in ${htmlRel}`);
    }
  }
});

test('centralized creator support links are defined in src/shared/config.js', () => {
  assert.strictEqual(CREATOR_LINKS.buyMeACoffee, 'https://buymeacoffee.com/lavanharsha');
  assert.strictEqual(CREATOR_LINKS.githubRepo, 'https://github.com/lavanHarsha');
  assert.ok(CREATOR_LINKS.reportIssue.startsWith('https://'));
  assert.ok(CREATOR_LINKS.shareUrl.startsWith('https://'));
});

// ============================================================================
// 2. URL Rewrite & DNR Regex Redirect Edge Cases (23 cases + DNR parity)
// ============================================================================
section('2. URL Rewrite & DNR Regex Redirect Logic');

const watchSettings = {
  ...DEFAULT_SETTINGS,
  blockShorts: true,
  shortsMode: 'watch',
  subscriptionsFirst: false,
  focusSchedules: [],
};

const hardRedirectSettings = {
  ...watchSettings,
  shortsMode: 'redirect',
};

const urlCases = [
  {
    name: 'standard desktop Shorts URL -> /watch',
    url: 'https://www.youtube.com/shorts/abc123XYZ',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/watch?v=abc123XYZ',
  },
  {
    name: 'desktop Shorts URL with trailing slash -> /watch',
    url: 'https://www.youtube.com/shorts/abc123XYZ/',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/watch?v=abc123XYZ',
  },
  {
    name: 'desktop Shorts URL with ?feature=share -> /watch',
    url: 'https://www.youtube.com/shorts/abc123XYZ?feature=share',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/watch?v=abc123XYZ',
  },
  {
    name: 'desktop Shorts URL with ?feature=share&t=12s preserves validated timestamp',
    url: 'https://www.youtube.com/shorts/abc123XYZ?feature=share&t=12s',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/watch?v=abc123XYZ&t=12s',
  },
  {
    name: 'desktop Shorts URL rejects invalid XSS-like ?t= payload cleanly',
    url: 'https://www.youtube.com/shorts/abc123XYZ?t=12s<script>',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/watch?v=abc123XYZ',
  },
  {
    name: 'desktop Shorts URL with trailing slash & multiple query params -> /watch',
    url: 'https://www.youtube.com/shorts/abc_123-XYZ/?feature=share&si=token123',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/watch?v=abc_123-XYZ',
  },
  {
    name: 'desktop Shorts URL with hash fragment -> /watch',
    url: 'https://www.youtube.com/shorts/abc123XYZ#t=10',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/watch?v=abc123XYZ',
  },
  {
    name: 'mobile m.youtube.com Shorts URL with ?feature=share&t=8s -> m.youtube.com/watch',
    url: 'https://m.youtube.com/shorts/Mob_99-Id?feature=share&t=8s',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://m.youtube.com/watch?v=Mob_99-Id&t=8s',
  },
  {
    name: 'bare youtube.com Shorts URL normalizes to www.youtube.com/watch',
    url: 'https://youtube.com/shorts/dQw4w9WgXcQ/',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  },
  {
    name: 'root /shorts feed (no ID) redirects to home when subsFirst=false',
    url: 'https://www.youtube.com/shorts',
    settings: watchSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/',
  },
  {
    name: 'root /shorts/ feed with query redirects to Subscriptions when subsFirst=true',
    url: 'https://www.youtube.com/shorts/?bp=123',
    settings: { ...watchSettings, subscriptionsFirst: true },
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/feed/subscriptions',
  },
  {
    name: 'Hard Redirect mode with subsFirst=false redirects to /',
    url: 'https://www.youtube.com/shorts/abc123XYZ?feature=share',
    settings: hardRedirectSettings,
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/',
  },
  {
    name: 'Hard Redirect mode with subsFirst=true redirects to /feed/subscriptions',
    url: 'https://www.youtube.com/shorts/abc123XYZ/',
    settings: { ...hardRedirectSettings, subscriptionsFirst: true },
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/feed/subscriptions',
  },
  {
    name: 'Subscriptions-First redirects exact root https://www.youtube.com/',
    url: 'https://www.youtube.com/',
    settings: { ...watchSettings, subscriptionsFirst: true },
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/feed/subscriptions',
  },
  {
    name: 'Subscriptions-First redirects root with query https://www.youtube.com/?themeRefresh=1',
    url: 'https://www.youtube.com/?themeRefresh=1',
    settings: { ...watchSettings, subscriptionsFirst: true },
    expectedAction: 'redirect',
    expectedTarget: 'https://www.youtube.com/feed/subscriptions',
  },
  {
    name: 'Subscriptions-First preserves /watch?v=... untouched',
    url: 'https://www.youtube.com/watch?v=abc123XYZ',
    settings: { ...watchSettings, subscriptionsFirst: true },
    expectedAction: 'allow',
    expectedTarget: null,
  },
  {
    name: 'Subscriptions-First preserves /results search page untouched',
    url: 'https://www.youtube.com/results?search_query=shorts+tutorial',
    settings: { ...watchSettings, subscriptionsFirst: true },
    expectedAction: 'allow',
    expectedTarget: null,
  },
  {
    name: 'Subscriptions-First preserves /playlist?list=... untouched',
    url: 'https://www.youtube.com/playlist?list=PL123456',
    settings: { ...watchSettings, subscriptionsFirst: true },
    expectedAction: 'allow',
    expectedTarget: null,
  },
  {
    name: 'Channel handle page /@JeffNippard is preserved',
    url: 'https://www.youtube.com/@JeffNippard',
    settings: { ...watchSettings, subscriptionsFirst: true },
    expectedAction: 'allow',
    expectedTarget: null,
  },
  {
    name: 'Channel Shorts tab /@JeffNippard/shorts does not trigger /shorts/<ID>',
    url: 'https://www.youtube.com/@JeffNippard/shorts',
    settings: watchSettings,
    expectedAction: 'allow',
    expectedTarget: null,
  },
  {
    name: 'studio.youtube.com root is never redirected by Subscriptions-First',
    url: 'https://studio.youtube.com/',
    settings: { ...watchSettings, subscriptionsFirst: true },
    expectedAction: 'allow',
    expectedTarget: null,
  },
  {
    name: 'lookalike domain evil-youtube.com/shorts/abc is ignored',
    url: 'https://evil-youtube.com/shorts/abc123XYZ',
    settings: watchSettings,
    expectedAction: 'allow',
    expectedTarget: null,
  },
  {
    name: 'when blockShorts=false, Shorts URLs are allowed',
    url: 'https://www.youtube.com/shorts/abc123XYZ',
    settings: { ...watchSettings, blockShorts: false },
    expectedAction: 'allow',
    expectedTarget: null,
  },
];

for (const tc of urlCases) {
  test(`URL case: ${tc.name}`, () => {
    const res = simulateRouteDecision(tc.url, tc.settings);
    assert.strictEqual(res.action, tc.expectedAction);
    assert.strictEqual(res.targetUrl, tc.expectedTarget);

    if (res.action === 'redirect' && res.targetUrl) {
      const secondPass = simulateRouteDecision(res.targetUrl, tc.settings);
      assert.strictEqual(
        secondPass.action,
        'allow',
        `Redirect loop detected: ${tc.url} -> ${res.targetUrl} -> ${secondPass.targetUrl}`
      );
    }
  });
}

test('static DNR rules/shorts_redirect.json regexes rewrite desktop, mobile, trailing-slash & query Shorts cleanly', () => {
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'rules', 'shorts_redirect.json'), 'utf8'));
  const videoRule = rules.find((r) => r.id === 1);
  const rootRule = rules.find((r) => r.id === 2);
  assert.ok(videoRule && rootRule);

  const vRe = new RegExp(videoRule.condition.regexFilter);
  const rRe = new RegExp(rootRule.condition.regexFilter);
  const sub = videoRule.action.redirect.regexSubstitution.replace(/\\(\d)/g, '$$$1');

  assert.strictEqual(
    'https://www.youtube.com/shorts/abc123XYZ?feature=share&t=12s'.replace(vRe, sub),
    'https://www.youtube.com/watch?v=abc123XYZ'
  );
  assert.strictEqual(
    'https://www.youtube.com/shorts/abc123XYZ/'.replace(vRe, sub),
    'https://www.youtube.com/watch?v=abc123XYZ'
  );
  assert.strictEqual(
    'https://m.youtube.com/shorts/abc_123-XYZ?feature=share'.replace(vRe, sub),
    'https://www.youtube.com/watch?v=abc_123-XYZ'
  );
  assert.strictEqual(
    'https://youtube.com/shorts/dQw4w9WgXcQ#t=5'.replace(vRe, sub),
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  );
  assert.ok(rRe.test('https://www.youtube.com/shorts'));
  assert.ok(rRe.test('https://www.youtube.com/shorts/?bp=1'));
  assert.ok(!rRe.test('https://www.youtube.com/shorts/abc123XYZ'));
  assert.ok(!vRe.test('https://www.youtube.com/@JeffNippard/shorts'));
});

// ============================================================================
// 3. Scheduled Focus Window Boundary Evaluation
// ============================================================================
section('3. Scheduled Focus Windows & Overnight Boundaries');

const deepWorkWin = {
  id: 'deep-work',
  name: 'Deep Work / Study Hours',
  enabled: true,
  startTime: '09:00',
  endTime: '17:00',
  days: [1, 2, 3, 4, 5],
  enforceFriction: true,
};

const overnightWeekdaysWin = {
  id: 'late-night',
  name: 'Late-Night Anti-Doomscroll',
  enabled: true,
  startTime: '22:30',
  endTime: '06:30',
  days: [1, 2, 3, 4, 5],
  enforceFriction: true,
};

test('same-day window (09:00–17:00 Mon–Fri) respects inclusive start and exclusive end', () => {
  assert.strictEqual(isScheduleWindowActive(deepWorkWin, makeLocalDate(1, 8, 59)), false);
  assert.strictEqual(isScheduleWindowActive(deepWorkWin, makeLocalDate(1, 9, 0)), true);
  assert.strictEqual(isScheduleWindowActive(deepWorkWin, makeLocalDate(3, 14, 15)), true);
  assert.strictEqual(isScheduleWindowActive(deepWorkWin, makeLocalDate(5, 16, 59)), true);
  assert.strictEqual(isScheduleWindowActive(deepWorkWin, makeLocalDate(5, 17, 0)), false);
  assert.strictEqual(isScheduleWindowActive(deepWorkWin, makeLocalDate(6, 12, 0)), false);
  assert.strictEqual(isScheduleWindowActive({ ...deepWorkWin, enabled: false }, makeLocalDate(2, 12, 0)), false);
});

test('overnight window crossing midnight (22:30–06:30) evaluates pre- and post-midnight days accurately', () => {
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(5, 22, 29)), false);
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(5, 22, 30)), true);
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(5, 23, 59)), true);
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(6, 0, 0)), true);
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(6, 6, 29)), true);
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(6, 6, 30)), false);
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(6, 23, 0)), false);
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(1, 2, 0)), false);
  assert.strictEqual(isScheduleWindowActive(overnightWeekdaysWin, makeLocalDate(2, 2, 0)), true);
});

test('active schedule window overrides Standard Player to Hard Redirect and enforces Strict Friction', () => {
  const scheduledSettings = {
    ...watchSettings,
    strictFriction: false,
    subscriptionsFirst: true,
    focusSchedules: [overnightWeekdaysWin],
  };

  const insideTime = makeLocalDate(2, 1, 15);
  const effInside = getEffectiveSettings(scheduledSettings, insideTime);
  assert.strictEqual(effInside.shortsMode, 'redirect');
  assert.strictEqual(effInside.strictFriction, true);

  const nav = simulateRouteDecision('https://www.youtube.com/shorts/abc123XYZ', scheduledSettings, {
    now: insideTime,
  });
  assert.strictEqual(nav.action, 'redirect');
  assert.strictEqual(nav.reason, 'schedule-hard-redirect');
  assert.strictEqual(nav.targetUrl, 'https://www.youtube.com/feed/subscriptions');

  const outsideTime = makeLocalDate(2, 14, 0);
  const effOutside = getEffectiveSettings(scheduledSettings, outsideTime);
  assert.strictEqual(effOutside.shortsMode, 'watch');
  assert.strictEqual(effOutside.strictFriction, false);
});

// ============================================================================
// 4. Channel Whitelist, Telemetry, Storage Recovery & Malformed Backup Rejection
// ============================================================================
section('4. Channel Whitelist, Telemetry & Backup Resilience');

test('normalizeChannelHandle normalizes raw handles, spaced handles, and full YouTube URLs', () => {
  assert.strictEqual(normalizeChannelHandle('@JeffNippard'), '@jeffnippard');
  assert.strictEqual(normalizeChannelHandle('@ JeffNippard'), '@jeffnippard');
  assert.strictEqual(normalizeChannelHandle('  Fireship  '), '@fireship');
  assert.strictEqual(normalizeChannelHandle('https://www.youtube.com/@JeffNippard'), '@jeffnippard');
  assert.strictEqual(normalizeChannelHandle('https://www.youtube.com/@Fireship/shorts'), '@fireship');
  assert.strictEqual(normalizeChannelHandle('https://m.youtube.com/@Veritasium/videos?sort=p'), '@veritasium');
  assert.strictEqual(normalizeChannelHandle('youtube.com/@3Blue1Brown'), '@3blue1brown');
  assert.strictEqual(extractChannelHandleFromUrl('https://www.youtube.com/@JeffNippard/shorts'), '@jeffnippard');

  assert.strictEqual(normalizeChannelHandle(''), null);
  assert.strictEqual(normalizeChannelHandle('@'), null);
  assert.strictEqual(normalizeChannelHandle('<img src=x onerror=alert(1)>'), null);
  assert.strictEqual(normalizeChannelHandle('https://www.youtube.com/watch?v=abc123'), null);
  assert.strictEqual(normalizeChannelHandle('https://example.com/@notyoutube'), null);
});

test('whitelisted creators bypass blocking or convert to watch according to whitelistBehavior', () => {
  const wl = ['@jeffnippard', '@fireship'];

  assert.strictEqual(isChannelWhitelisted('@ JeffNippard', wl), true);
  assert.strictEqual(isChannelWhitelisted('https://youtube.com/@Fireship/shorts', wl), true);
  assert.strictEqual(isChannelWhitelisted('@randomCreator', wl), false);

  const bypassSettings = {
    ...hardRedirectSettings,
    channelWhitelist: wl,
    whitelistBehavior: 'bypass',
  };
  const allowRes = simulateRouteDecision('https://www.youtube.com/shorts/abc123XYZ', bypassSettings, {
    channelHandle: '@JeffNippard',
  });
  assert.strictEqual(allowRes.action, 'allow');
  assert.strictEqual(allowRes.reason, 'whitelisted-bypass');

  const blockedRes = simulateRouteDecision('https://www.youtube.com/shorts/abc123XYZ', bypassSettings, {
    channelHandle: '@someoneElse',
  });
  assert.strictEqual(blockedRes.action, 'redirect');
  assert.strictEqual(blockedRes.targetUrl, 'https://www.youtube.com/');

  const wlWatchSettings = {
    ...hardRedirectSettings,
    channelWhitelist: wl,
    whitelistBehavior: 'watch',
  };
  const watchRes = simulateRouteDecision('https://www.youtube.com/shorts/abc123XYZ', wlWatchSettings, {
    channelHandle: '@Fireship',
  });
  assert.strictEqual(watchRes.action, 'redirect');
  assert.strictEqual(watchRes.reason, 'whitelisted-watch');
  assert.strictEqual(watchRes.targetUrl, 'https://www.youtube.com/watch?v=abc123XYZ');
});

test('7-day rolling rollover, streak tracking, and malformed JSON backup rejection work cleanly', () => {
  const fixedNow = new Date(2026, 11, 10, 12, 0, 0);
  const stats = {
    '2026-11-01': { blocked: 99, savedMinutes: 148.5 },
    '2026-12-09': { blocked: 4, savedMinutes: 6 },
    '2026-12-10': { blocked: 2, savedMinutes: 3 },
  };
  const pruned = pruneDailyStats(stats, fixedNow);
  assert.strictEqual(pruned['2026-11-01'], undefined);
  assert.strictEqual(pruned['2026-12-09'].blocked, 4);

  const series = buildWeeklySeries(pruned, fixedNow);
  assert.strictEqual(series.length, 7);
  assert.strictEqual(series[6].dateKey, '2026-12-10');
  assert.strictEqual(series[6].isToday, true);
  assert.strictEqual(formatMinutes(75), '1h 15m');

  const nextDay = applyTelemetryUpdate(
    {
      ...DEFAULT_STORAGE,
      blockShorts: true,
      focusStreakDays: 3,
      streakLastActiveDate: '2026-12-09',
      dailyStats: pruned,
    },
    { blockedDelta: 1 },
    fixedNow
  );
  assert.strictEqual(nextDay.focusStreakDays, 4);
  assert.strictEqual(nextDay.streakLastActiveDate, '2026-12-10');

  const broken = applyTelemetryUpdate(
    {
      ...DEFAULT_STORAGE,
      blockShorts: false,
      focusStreakDays: 4,
      streakLastActiveDate: '2026-12-10',
      dailyStats: nextDay.dailyStats,
    },
    { shortWatched: true },
    fixedNow
  );
  assert.strictEqual(broken.focusStreakDays, 0);
  assert.strictEqual(broken.streakLastActiveDate, null);

  // Valid backup sanitization
  const validated = validateBackupPayload({
    schemaVersion: 2,
    data: {
      blockShorts: true,
      shortsMode: 'redirect',
      channelWhitelist: ['@ JeffNippard', 'https://youtube.com/@JeffNippard', '<script>evil</script>'],
      routesInterceptedCount: 12,
    },
  });
  assert.strictEqual(validated.ok, true);
  assert.deepStrictEqual(validated.data.channelWhitelist, ['@jeffnippard']);

  // Malformed backup payloads MUST be rejected
  assert.strictEqual(validateBackupPayload(null).ok, false);
  assert.strictEqual(validateBackupPayload([]).ok, false);
  assert.strictEqual(validateBackupPayload('corrupted').ok, false);
  assert.strictEqual(validateBackupPayload({ unrelated: 123 }).ok, false);

  // Corrupted storage recovery via normalizeStorageState
  const recovered = normalizeStorageState(
    {
      blockShorts: 'yes',
      shortsMode: 'invalid',
      channelWhitelist: 'corrupted-not-array',
      focusSchedules: 'corrupted',
      routesInterceptedCount: -50,
      focusStreakDays: Number.NaN,
      streakLastActiveDate: 'not-a-date',
    },
    fixedNow
  );
  assert.strictEqual(recovered.blockShorts, true);
  assert.strictEqual(recovered.shortsMode, 'watch');
  assert.deepStrictEqual(recovered.channelWhitelist, []);
  assert.strictEqual(recovered.focusSchedules.length, 2);
  assert.strictEqual(recovered.routesInterceptedCount, 0);
  assert.strictEqual(recovered.focusStreakDays, 0);
  assert.strictEqual(recovered.streakLastActiveDate, null);
});

// ============================================================================
// Summary
// ============================================================================
console.log(`\nUnit & Edge-Case Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
