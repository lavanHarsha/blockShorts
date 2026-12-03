#!/usr/bin/env node
/**
 * FocusTube v2.0 — Mocked Chrome Runtime End-to-End Integration Simulator
 *
 * Loads the REAL `src/background/service_worker.js` against a complete mocked
 * `chrome.*` API environment (`storage.local`, `declarativeNetRequest`,
 * `webNavigation`, `runtime`, `tabs`, `action`) and simulates full user journeys.
 *
 * Uses only Node.js built-in modules (`node:assert/strict`).
 * Run via: `node tests/integration_sim.js`
 */

import assert from 'node:assert/strict';

function createEventBus() {
  const listeners = [];
  return {
    addListener(fn) {
      listeners.push(fn);
    },
    async emit(...args) {
      const results = [];
      for (const fn of listeners) {
        results.push(await fn(...args));
      }
      return results;
    },
    get listeners() {
      return listeners;
    },
  };
}

// Construct mocked Chrome Extension MV3 runtime BEFORE importing service_worker.js
const storageData = {};
const enabledStaticRulesets = new Set(['shorts_redirect_ruleset']);
let dynamicRules = [];
const sentTabMessages = [];
const badgeState = {
  text: '',
  bgColor: '',
  textColor: '',
  title: '',
};

const onInstalled = createEventBus();
const onStartup = createEventBus();
const onStorageChanged = createEventBus();
const onBeforeNavigate = createEventBus();
const onHistoryStateUpdated = createEventBus();
const onMessage = createEventBus();

globalThis.chrome = {
  storage: {
    local: {
      async get(keys) {
        if (keys == null) return { ...storageData };
        const result = {};
        if (Array.isArray(keys)) {
          for (const k of keys) {
            if (storageData[k] !== undefined) result[k] = structuredClone(storageData[k]);
          }
        } else if (typeof keys === 'object') {
          for (const [k, defVal] of Object.entries(keys)) {
            result[k] = storageData[k] !== undefined ? structuredClone(storageData[k]) : structuredClone(defVal);
          }
        }
        return result;
      },
      async set(items) {
        const changes = {};
        for (const [key, newValue] of Object.entries(items)) {
          const oldValue = storageData[key];
          storageData[key] = structuredClone(newValue);
          changes[key] = { oldValue, newValue: structuredClone(newValue) };
        }
        await onStorageChanged.emit(changes, 'local');
      },
    },
    onChanged: onStorageChanged,
  },
  declarativeNetRequest: {
    async updateEnabledRulesets({ enableRulesetIds = [], disableRulesetIds = [] }) {
      for (const id of disableRulesetIds) enabledStaticRulesets.delete(id);
      for (const id of enableRulesetIds) enabledStaticRulesets.add(id);
    },
    async updateDynamicRules({ removeRuleIds = [], addRules = [] }) {
      const removeSet = new Set(removeRuleIds);
      dynamicRules = dynamicRules.filter((r) => !removeSet.has(r.id));
      dynamicRules.push(...structuredClone(addRules));
    },
  },
  webNavigation: {
    onBeforeNavigate,
    onHistoryStateUpdated,
  },
  tabs: {
    async sendMessage(tabId, message) {
      sentTabMessages.push({ tabId, message });
      return { ok: true };
    },
  },
  action: {
    async setBadgeText({ text }) {
      badgeState.text = text;
    },
    async setBadgeBackgroundColor({ color }) {
      badgeState.bgColor = color;
    },
    async setBadgeTextColor({ color }) {
      badgeState.textColor = color;
    },
    async setTitle({ title }) {
      badgeState.title = title;
    },
  },
  runtime: {
    id: 'focustube-mock-extension-id',
    onInstalled,
    onStartup,
    onMessage,
  },
};

function sendRuntimeMessage(message, sender = { tab: { id: 101 } }) {
  return new Promise((resolve) => {
    let handled = false;
    for (const listener of onMessage.listeners) {
      const ret = listener(message, sender, (response) => {
        handled = true;
        resolve(response);
      });
      if (ret === true) return;
    }
    if (!handled) resolve(undefined);
  });
}

// Import real MV3 service worker module
await import('../src/background/service_worker.js');

let passed = 0;
let failed = 0;

async function testAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
  }
}

console.log('\nFocusTube v2.0 — End-to-End Chrome Runtime Integration Simulation');
console.log('-----------------------------------------------------------------');

await testAsync('1. Fresh install seeds defaults, initializes 1-day streak, enables static watch ruleset', async () => {
  await onInstalled.emit({ reason: 'install' });
  await new Promise((r) => setTimeout(r, 20));

  assert.strictEqual(storageData.blockShorts, true);
  assert.strictEqual(storageData.shortsMode, 'watch');
  assert.strictEqual(storageData.strictFriction, true);
  assert.strictEqual(storageData.focusStreakDays, 1);
  assert.ok(enabledStaticRulesets.has('shorts_redirect_ruleset'));
  assert.strictEqual(dynamicRules.length, 0);
  assert.strictEqual(badgeState.text, '');
  assert.strictEqual(badgeState.bgColor, '#059669');
});

await testAsync('2. Switching to Hard Redirect + Subscriptions-First updates Layer 3 DNR rules dynamically', async () => {
  await chrome.storage.local.set({
    shortsMode: 'redirect',
    subscriptionsFirst: true,
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(!enabledStaticRulesets.has('shorts_redirect_ruleset'));
  const ids = dynamicRules.map((r) => r.id).sort((a, b) => a - b);
  assert.deepStrictEqual(ids, [1001, 1002, 1003]);
  const videoRule = dynamicRules.find((r) => r.id === 1001);
  assert.strictEqual(videoRule.action.redirect.url, 'https://www.youtube.com/feed/subscriptions');
});

await testAsync('3. Direct /shorts navigation increments stats, updates 7-day dailyStats, deduplicates rapid duplicate', async () => {
  await onBeforeNavigate.emit({
    frameId: 0,
    tabId: 42,
    url: 'https://www.youtube.com/shorts/abc123XYZ?feature=share',
  });
  // Immediate duplicate from Layer 2 for the same tab + videoId within 2s must be deduplicated
  await sendRuntimeMessage(
    { type: 'INCREMENT_ROUTE_INTERCEPTED', routeKey: 'shorts:abc123XYZ' },
    { tab: { id: 42 } }
  );

  assert.strictEqual(storageData.routesInterceptedCount, 1);
  const todayKeys = Object.keys(storageData.dailyStats);
  assert.strictEqual(todayKeys.length, 1);
  assert.strictEqual(storageData.dailyStats[todayKeys[0]].blocked, 1);
  assert.strictEqual(storageData.dailyStats[todayKeys[0]].savedMinutes, 1.5);
  assert.strictEqual(badgeState.text, '1');
});

await testAsync('4. Content script UI hide batch updates shortsBlockedCount and action badge', async () => {
  const res = await sendRuntimeMessage({ type: 'INCREMENT_SHORTS_BLOCKED', count: 5 });
  assert.deepStrictEqual(res, { ok: true });
  assert.strictEqual(storageData.shortsBlockedCount, 5);
  assert.strictEqual(badgeState.text, '6');
});

await testAsync('5. Channel Whitelist in bypass mode defers /shorts/<ID> to Layer 2 and forwards SPA messages', async () => {
  await chrome.storage.local.set({
    shortsMode: 'watch',
    channelWhitelist: ['@jeffnippard'],
    whitelistBehavior: 'bypass',
  });
  await new Promise((r) => setTimeout(r, 20));

  // Static watch ruleset & video hard redirect rule must stand down so content.js can check @handle
  assert.ok(!enabledStaticRulesets.has('shorts_redirect_ruleset'));
  assert.strictEqual(dynamicRules.find((r) => r.id === 1001), undefined);
  assert.ok(dynamicRules.find((r) => r.id === 1002), 'Root /shorts redirect stays active');

  // SPA navigation backstop sends HANDLE_SPA_ROUTE to the tab
  sentTabMessages.length = 0;
  await onHistoryStateUpdated.emit({
    frameId: 0,
    tabId: 77,
    url: 'https://www.youtube.com/shorts/creatorVid99/',
  });
  assert.strictEqual(sentTabMessages.length, 1);
  assert.strictEqual(sentTabMessages[0].tabId, 77);
  assert.strictEqual(sentTabMessages[0].message.type, 'HANDLE_SPA_ROUTE');
});

await testAsync('6. Active Scheduled Focus Window overrides watch mode -> Hard Redirect & indigo badge', async () => {
  // Enable a 24-hour active window (00:00 -> 00:00 all days) with whitelist cleared
  await chrome.storage.local.set({
    channelWhitelist: [],
    shortsMode: 'watch',
    subscriptionsFirst: false,
    focusSchedules: [
      {
        id: 'always-on-test',
        name: 'Deep Focus Test',
        enabled: true,
        startTime: '00:00',
        endTime: '00:00',
        days: [0, 1, 2, 3, 4, 5, 6],
        enforceFriction: true,
      },
    ],
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(!enabledStaticRulesets.has('shorts_redirect_ruleset'));
  assert.ok(dynamicRules.find((r) => r.id === 1001), 'Scheduled window forces Hard Redirect DNR rule 1001');
  assert.strictEqual(badgeState.bgColor, '#4F46E5');
  assert.ok(badgeState.title.includes('Focus Window'));
});

await testAsync('7. Pausing blocker and watching a Short resets Focus Streak to 0 and clears badge', async () => {
  await chrome.storage.local.set({ blockShorts: false, focusSchedules: [] });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(badgeState.text, '');

  await onBeforeNavigate.emit({
    frameId: 0,
    tabId: 55,
    url: 'https://www.youtube.com/shorts/impulseVid1',
  });
  assert.strictEqual(storageData.focusStreakDays, 0);
  assert.strictEqual(storageData.streakLastActiveDate, null);
});

await testAsync('8. MV3 wake-up resilience: corrupted storage recovers safely on SYNC_NOW', async () => {
  // Simulate corrupted storage values directly in backing store
  storageData.blockShorts = 'corrupted';
  storageData.channelWhitelist = 'not-an-array';
  storageData.focusSchedules = null;
  storageData.routesInterceptedCount = -999;

  const res = await sendRuntimeMessage({ type: 'SYNC_NOW' });
  assert.deepStrictEqual(res, { ok: true });
  assert.ok(enabledStaticRulesets.has('shorts_redirect_ruleset'));
  assert.strictEqual(badgeState.bgColor, '#059669');
});

await testAsync('9. IMPORT_BACKUP validates/restores state, rejects malformed input, and RESET_STATS clears all telemetry', async () => {
  const badRes = await sendRuntimeMessage({ type: 'IMPORT_BACKUP', payload: { garbage: true } });
  assert.strictEqual(badRes.ok, false);

  const goodRes = await sendRuntimeMessage({
    type: 'IMPORT_BACKUP',
    payload: {
      app: 'FocusTube',
      schemaVersion: 2,
      data: {
        blockShorts: true,
        shortsMode: 'redirect',
        subscriptionsFirst: true,
        channelWhitelist: ['@ Fireship'],
        whitelistBehavior: 'watch',
        routesInterceptedCount: 10,
        shortsBlockedCount: 25,
        focusStreakDays: 5,
      },
    },
  });
  assert.strictEqual(goodRes.ok, true);
  assert.deepStrictEqual(storageData.channelWhitelist, ['@fireship']);
  assert.strictEqual(storageData.routesInterceptedCount, 10);
  assert.strictEqual(storageData.focusStreakDays, 5);
  assert.strictEqual(badgeState.text, '35');

  const resetRes = await sendRuntimeMessage({ type: 'RESET_STATS' });
  assert.deepStrictEqual(resetRes, { ok: true });
  assert.strictEqual(storageData.routesInterceptedCount, 0);
  assert.strictEqual(storageData.shortsBlockedCount, 0);
  assert.strictEqual(storageData.focusStreakDays, 0);
  assert.deepStrictEqual(storageData.dailyStats, {});
  assert.strictEqual(badgeState.text, '');
});

console.log(`\nIntegration Simulation Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}

