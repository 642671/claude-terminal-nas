'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function nowIso() {
  return new Date().toISOString();
}

function trimSlash(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

// Claude Code appends /v1/messages to ANTHROPIC_BASE_URL. Users commonly paste
// either the bare host or a URL that already ends in /v1; normalise both.
function normalizeBaseUrl(input) {
  let url = trimSlash(input);
  if (!url) throw new Error('模型地址不能为空');
  if (!/^https?:\/\//i.test(url)) throw new Error('模型地址必须以 http:// 或 https:// 开头');
  url = url.replace(/\/v1\/messages$/i, '').replace(/\/v1$/i, '');
  return trimSlash(url);
}

function maskKey(key) {
  const value = String(key || '');
  if (!value) return '';
  if (value.length <= 8) return '****';
  return value.slice(0, 3) + '****' + value.slice(-4);
}

function redact(text, secrets = []) {
  let out = String(text == null ? '' : text);
  for (const secret of secrets) {
    const value = String(secret || '');
    if (value.length >= 4) out = out.split(value).join('[REDACTED]');
  }
  out = out.replace(/\b(sk|rk|pk)-[A-Za-z0-9_-]{8,}/g, (m) => m.slice(0, 3) + '****' + m.slice(-4));
  out = out.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]');
  out = out.replace(/(x-api-key\s*[:=]\s*)[^\s,;"']{6,}/gi, '$1[REDACTED]');
  return out;
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function atomicWrite(file, data, mode = 0o600) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.' + path.basename(file) + '.tmp-' + crypto.randomBytes(4).toString('hex'));
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, mode); } catch { /* best effort */ }
}

function writeJson(file, value, mode = 0o600) {
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n', mode);
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    out[key] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

module.exports = {
  nowIso,
  trimSlash,
  normalizeBaseUrl,
  maskKey,
  redact,
  readJson,
  atomicWrite,
  writeJson,
  randomToken,
  safeEqual,
  parseCookies,
  escapeHtml,
  clampInt: (value, min, max, fallback) => {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  },
};
