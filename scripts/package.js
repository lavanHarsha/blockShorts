#!/usr/bin/env node
/**
 * FocusTube v2.0 — Zero-Dependency Cross-Platform Release Packager
 *
 * Bundles ONLY runtime production assets (`manifest.json`, `rules/`, `src/`, `assets/`)
 * into `dist/focustube-v<version>.zip` using Node's built-in `fs`, `path`, and `zlib`.
 * Strictly excludes `tests/`, `scripts/`, `dist/`, `.git/`, `node_modules/`, and `*.md`.
 *
 * Run via: `node scripts/package.js`
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const INCLUDE_FILES = ['manifest.json'];
const INCLUDE_DIRS = ['rules', 'src', 'assets'];
const EXCLUDED_BASENAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

// Standard IEEE 802.3 CRC-32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function collectFiles(dirAbs, baseRel, list) {
  const entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (EXCLUDED_BASENAMES.has(entry.name) || entry.name.startsWith('.')) continue;
    if (entry.name.toLowerCase().endsWith('.md')) continue;

    const full = path.join(dirAbs, entry.name);
    const rel = `${baseRel}/${entry.name}`;
    if (entry.isDirectory()) {
      collectFiles(full, rel, list);
    } else if (entry.isFile()) {
      list.push({ abs: full, zipPath: rel });
    }
  }
}

/**
 * Create a standard ZIP archive buffer (DEFLATE method 8) with POSIX forward-slash paths.
 * @param {Array<{ abs: string, zipPath: string }>} files
 */
function buildZipBuffer(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file.abs);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const stat = fs.statSync(file.abs);
    const { dosTime, dosDate } = toDosTimeDate(stat.mtime);
    const checksum = crc32(raw);
    const nameBuf = Buffer.from(file.zipPath, 'utf8');

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4);         // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8);          // Compression method: DEFLATE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);         // Extra field length

    localParts.push(localHeader, nameBuf, compressed);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(20, 4);         // Version made by
    centralHeader.writeUInt16LE(20, 6);         // Version needed
    centralHeader.writeUInt16LE(0x0800, 8);     // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10);         // DEFLATE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);         // Extra length
    centralHeader.writeUInt16LE(0, 32);         // Comment length
    centralHeader.writeUInt16LE(0, 34);         // Disk number start
    centralHeader.writeUInt16LE(0, 36);         // Internal file attributes
    centralHeader.writeUInt32LE(0, 38);         // External file attributes
    centralHeader.writeUInt32LE(offset, 42);    // Relative offset of local header

    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);          // End of central directory signature
  eocd.writeUInt16LE(0, 4);                   // Disk number
  eocd.writeUInt16LE(0, 6);                   // Start disk
  eocd.writeUInt16LE(files.length, 8);        // Entries on this disk
  eocd.writeUInt16LE(files.length, 10);       // Total entries
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);             // Offset of central directory
  eocd.writeUInt16LE(0, 20);                  // Archive comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function main() {
  const manifestPath = path.join(ROOT, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const version = manifest.version || '2.0.0';

  const files = [];
  for (const rel of INCLUDE_FILES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Required release file missing: ${rel}`);
    }
    files.push({ abs, zipPath: rel });
  }

  for (const dir of INCLUDE_DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) {
      throw new Error(`Required release directory missing: ${dir}`);
    }
    collectFiles(abs, dir, files);
  }

  const distDir = path.join(ROOT, 'dist');
  fs.mkdirSync(distDir, { recursive: true });

  const outName = `focustube-v${version}.zip`;
  const outPath = path.join(distDir, outName);
  const zipBuf = buildZipBuffer(files);
  fs.writeFileSync(outPath, zipBuf);

  console.log(`Built ${path.relative(ROOT, outPath)} (${zipBuf.length.toLocaleString()} bytes, ${files.length} files):`);
  for (const f of files) {
    console.log(`  + ${f.zipPath}`);
  }
}

main();

