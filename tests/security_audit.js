#!/usr/bin/env node
/**
 * FocusTube v2.0 — Static Security & Manifest V3 Policy Scanner
 *
 * Uses only Node.js built-in modules (`node:assert/strict`, `node:fs`, `node:path`).
 * Run via: `node tests/security_audit.js`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function audit(name, fn) {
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

function walkFiles(dir, exts, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, acc);
    } else if (exts.includes(path.extname(entry.name).toLowerCase())) {
      acc.push(full);
    }
  }
  return acc;
}

const relPath = (abs) => path.relative(ROOT, abs).replace(/\\/g, '/');

const srcJsFiles = walkFiles(path.join(ROOT, 'src'), ['.js']);
const srcHtmlFiles = walkFiles(path.join(ROOT, 'src'), ['.html']);
const srcCssFiles = walkFiles(path.join(ROOT, 'src'), ['.css']);
const ruleJsonFiles = walkFiles(path.join(ROOT, 'rules'), ['.json']);

console.log('\nFocusTube v2.0 — Static Security & MV3 Compliance Audit');
console.log('-------------------------------------------------------');

audit('manifest.json declares strict MV3 CSP (script-src \'self\'; object-src \'self\')', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.strictEqual(manifest.manifest_version, 3);
  const csp = manifest.content_security_policy?.extension_pages;
  assert.strictEqual(csp, "script-src 'self'; object-src 'self'");
});

audit('manifest.json follows strict least-privilege permissions and host scope', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const expectedPerms = ['declarativeNetRequest', 'storage', 'webNavigation'];
  const actualPerms = [...(manifest.permissions || [])].sort();
  assert.deepStrictEqual(actualPerms, expectedPerms, `Unexpected permissions: ${actualPerms.join(', ')}`);
  assert.deepStrictEqual(manifest.host_permissions, ['*://*.youtube.com/*']);
  assert.strictEqual(manifest.optional_permissions, undefined);
  assert.strictEqual(manifest.externally_connectable, undefined);
});

audit('zero dynamic code execution (eval, Function, string timers) across all JS files', () => {
  const forbiddenPatterns = [
    { label: 'eval()', regex: /\beval\s*\(/ },
    { label: 'new Function()', regex: /\bnew\s+Function\s*\(/ },
    { label: 'Function()', regex: /(?<!\w)Function\s*\(/ },
    { label: 'setTimeout(string)', regex: /\bsetTimeout\s*\(\s*['"`]/ },
    { label: 'setInterval(string)', regex: /\bsetInterval\s*\(\s*['"`]/ },
  ];

  for (const file of srcJsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const { label, regex } of forbiddenPatterns) {
      assert.ok(!regex.test(content), `Found forbidden ${label} in ${relPath(file)}`);
    }
  }
});

audit('zero unsafe DOM HTML sinks (innerHTML, outerHTML, insertAdjacentHTML, document.write)', () => {
  const unsafeDomPatterns = [
    { label: '.innerHTML', regex: /\.innerHTML\b/ },
    { label: '.outerHTML', regex: /\.outerHTML\b/ },
    { label: '.insertAdjacentHTML', regex: /\.insertAdjacentHTML\b/ },
    { label: 'document.write', regex: /\bdocument\.write(ln)?\s*\(/ },
  ];

  for (const file of srcJsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const { label, regex } of unsafeDomPatterns) {
      assert.ok(!regex.test(content), `Found unsafe DOM sink ${label} in ${relPath(file)}`);
    }
  }
});

audit('zero inline <script> bodies, inline event handlers, or remote CDN resources in HTML', () => {
  assert.ok(srcHtmlFiles.length >= 2, 'Expected popup.html and options.html');
  for (const file of srcHtmlFiles) {
    const html = fs.readFileSync(file, 'utf8');
    const rel = relPath(file);

    // Inline script tags (any <script> without src= or with non-whitespace body)
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const [, attrs, body] of scriptTags) {
      assert.ok(/\bsrc\s*=\s*['"][^'"]+['"]/i.test(attrs), `Inline <script> without src in ${rel}`);
      assert.strictEqual(body.trim(), '', `Non-empty inline <script> body in ${rel}`);
      assert.ok(!/\bsrc\s*=\s*['"]https?:\/\//i.test(attrs), `Remote script URL in ${rel}`);
    }

    // Remote stylesheets or fonts
    assert.ok(!/<link\b[^>]*href\s*=\s*['"]https?:\/\//i.test(html), `Remote <link> in ${rel}`);
    // Inline event handlers (onclick=, onchange=, onload=, onerror=, etc.)
    assert.ok(!/\bon[a-z]+\s*=\s*['"]/i.test(html), `Inline HTML event handler found in ${rel}`);
    // javascript: hrefs
    assert.ok(!/href\s*=\s*['"]\s*javascript:/i.test(html), `javascript: URI found in ${rel}`);
  }
});

audit('zero remote @import or url(http...) imports in CSS files', () => {
  for (const file of srcCssFiles) {
    const css = fs.readFileSync(file, 'utf8');
    const rel = relPath(file);
    assert.ok(!/@import\s+/i.test(css), `@import found in ${rel}`);
    assert.ok(!/url\(\s*['"]?https?:\/\//i.test(css), `Remote url() found in ${rel}`);
  }
});

audit('zero external network APIs (fetch, XHR, WebSocket, sendBeacon) in runtime JS', () => {
  const networkPatterns = [
    { label: 'fetch()', regex: /\bfetch\s*\(/ },
    { label: 'XMLHttpRequest', regex: /\bXMLHttpRequest\b/ },
    { label: 'WebSocket', regex: /\bnew\s+WebSocket\b/ },
    { label: 'sendBeacon', regex: /\bsendBeacon\s*\(/ },
  ];

  for (const file of srcJsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const { label, regex } of networkPatterns) {
      assert.ok(!regex.test(content), `Network API ${label} found in ${relPath(file)}`);
    }
  }
});

audit('production hygiene: zero console.log/warn/debug, debugger, or TODO/FIXME placeholders', () => {
  const allRuntimeFiles = [...srcJsFiles, ...srcHtmlFiles, ...srcCssFiles, ...ruleJsonFiles];
  for (const file of allRuntimeFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = relPath(file);
    assert.ok(!/\bconsole\.(log|debug|warn|info)\s*\(/.test(content), `Debug console call in ${rel}`);
    assert.ok(!/\bdebugger\s*;/.test(content), `debugger statement in ${rel}`);
    assert.ok(!/\b(TODO|FIXME|XXX|HACK)\b/.test(content), `Unresolved placeholder marker in ${rel}`);
  }
});

audit('no external scripts or links outside allowed YouTube/creator domains in JS', () => {
  const allowedHosts = new Set([
    'www.youtube.com',
    'm.youtube.com',
    'youtube.com',
    'www.w3.org',
    'buymeacoffee.com',
    'github.com',
  ]);
  for (const file of srcJsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const urls = [...content.matchAll(/https?:\/\/([a-zA-Z0-9.-]+)/g)].map((m) => m[1].toLowerCase());
    for (const host of urls) {
      assert.ok(allowedHosts.has(host), `Unexpected external host "${host}" in ${relPath(file)}`);
    }
  }
});

console.log(`\nSecurity Audit Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}

