'use strict';

const fs = require('fs');
const path = require('path');
const {
  nowIso, normalizeBaseUrl, maskKey, readJson, writeJson, atomicWrite,
  randomToken, safeEqual,
} = require('./util');

const DATA_DIR = process.env.DATA_DIR || '/data';
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const PASSWORD_FILE = path.join(DATA_DIR, '.access_password');
const HOME_DIR = path.join(DATA_DIR, 'home');
const WORKSPACE_DIR = path.join(DATA_DIR, 'workspace');
const WORKSPACES_DIR = path.join(DATA_DIR, 'workspaces');
const BOTS_DIR = path.join(DATA_DIR, 'bots');
const DB_FILE = path.join(DATA_DIR, 'app.db');
const LOG_DIR = path.join(DATA_DIR, 'logs');

function chmodQuiet(file, mode) {
  try { fs.chmodSync(file, mode); } catch { /* best effort */ }
}

function seedClaudeHome() {
  const file = path.join(HOME_DIR, '.claude.json');
  const current = readJson(file, {}) || {};
  current.hasCompletedOnboarding = true;
  current.theme = current.theme || 'dark';
  current.autoUpdates = false;
  current.hasTrustDialogAccepted = true;
  current.bypassPermissionsModeAccepted = true;
  current.numStartups = Math.max(Number(current.numStartups) || 0, 3);
  current.customApiKeyResponses = current.customApiKeyResponses || { approved: [], rejected: [] };
  current.projects = current.projects || {};
  const existing = current.projects[WORKSPACE_DIR] || {};
  current.projects[WORKSPACE_DIR] = {
    ...existing,
    hasTrustDialogAccepted: true,
    hasCompletedProjectOnboarding: true,
    allowedTools: Array.isArray(existing.allowedTools) ? existing.allowedTools : [],
  };
  writeJson(file, current, 0o600);
}

function ensureLayout() {
  for (const dir of [DATA_DIR, HOME_DIR, path.join(HOME_DIR, '.claude'), path.join(HOME_DIR, '.cache'), WORKSPACE_DIR, LOG_DIR, BOTS_DIR]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodQuiet(dir, 0o700);
  }
  fs.mkdirSync(WORKSPACES_DIR, { recursive: true, mode: 0o755 });
  chmodQuiet(WORKSPACES_DIR, 0o755);
  if (!fs.existsSync(PASSWORD_FILE) || !fs.readFileSync(PASSWORD_FILE, 'utf8').trim()) {
    atomicWrite(PASSWORD_FILE, randomToken(12) + '\n', 0o600);
  }
  chmodQuiet(PASSWORD_FILE, 0o600);
  seedClaudeHome();
}

function getPassword() {
  try { return fs.readFileSync(PASSWORD_FILE, 'utf8').trim(); } catch { return ''; }
}

function verifyPassword(candidate) {
  const actual = getPassword();
  return Boolean(actual) && safeEqual(candidate, actual);
}

function loadConfig() {
  const raw = readJson(CONFIG_FILE, null);
  if (!raw || typeof raw !== 'object') return null;
  if (!raw.base_url || !raw.api_key || !raw.model) return null;
  return {
    base_url: raw.base_url,
    api_key: raw.api_key,
    model: raw.model,
    style: raw.style === 'openai' ? 'openai' : 'anthropic',
    updated_at: raw.updated_at || null,
  };
}

function saveConfig(input, options = {}) {
  const previous = loadConfig();
  const baseUrl = normalizeBaseUrl(input.base_url);
  const apiKey = String(input.api_key || '').trim() || (options.keepKey ? previous?.api_key : '');
  const model = String(input.model || '').trim();
  const style = String(input.style || previous?.style || 'anthropic').toLowerCase();
  if (!apiKey) throw new Error('API Key 不能为空');
  if (!model) throw new Error('模型名不能为空');
  if (!['anthropic', 'openai'].includes(style)) throw new Error('协议风格只能是 anthropic 或 openai');
  const cfg = { base_url: baseUrl, api_key: apiKey, model, style, updated_at: nowIso() };
  writeJson(CONFIG_FILE, cfg, 0o600);
  return cfg;
}

function publicConfig() {
  const cfg = loadConfig();
  if (!cfg) return { configured: false };
  return {
    configured: true,
    base_url: cfg.base_url,
    model: cfg.model,
    style: cfg.style,
    key_masked: maskKey(cfg.api_key),
    updated_at: cfg.updated_at,
  };
}

function trustProject(dir) {
  const current = readJson(path.join(HOME_DIR, '.claude.json'), {}) || {};
  current.projects = current.projects || {};
  current.projects[dir] = {
    ...(current.projects[dir] || {}),
    hasTrustDialogAccepted: true,
    hasCompletedProjectOnboarding: true,
    allowedTools: Array.isArray(current.projects[dir]?.allowedTools) ? current.projects[dir].allowedTools : [],
  };
  writeJson(path.join(HOME_DIR, '.claude.json'), current, 0o600);
}

function claudeConfigDir() {
  return HOME_DIR;
}

function claudeJsonPath() {
  return path.join(HOME_DIR, '.claude.json');
}

module.exports = {
  DATA_DIR, CONFIG_FILE, PASSWORD_FILE, HOME_DIR, WORKSPACE_DIR, WORKSPACES_DIR, BOTS_DIR, DB_FILE, LOG_DIR,
  ensureLayout, seedClaudeHome, getPassword, verifyPassword, loadConfig, saveConfig,
  publicConfig, claudeConfigDir, claudeJsonPath, trustProject,
};
