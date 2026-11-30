'use strict';

const db = require('./db');
const { loadConfig, saveConfig } = require('./config');
const { maskKey, nowIso, normalizeBaseUrl, redact, trimSlash } = require('./util');

const TYPES = new Set(['anthropic', 'openai', 'custom']);

function normalizeModels(models) {
  const list = Array.isArray(models) ? models : [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const raw = typeof entry === 'string' ? { id: entry } : (entry || {});
    const id = String(raw.id || raw.name || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const model = { id };
    const context = Number(raw.context || raw.context_length || 0);
    if (context > 0) model.context = context;
    out.push(model);
  }
  return out;
}

function toPublic(provider) {
  if (!provider) return null;
  return {
    id: provider.id,
    name: provider.name,
    type: provider.type,
    base_url: provider.base_url,
    enabled: provider.enabled,
    is_default: provider.is_default,
    models: provider.models,
    model_count: provider.models.length,
    key_masked: maskKey(provider.api_key),
    status: provider.last_status || (provider.last_checked_at ? 'error' : 'unknown'),
    last_checked_at: provider.last_checked_at || null,
    updated_at: provider.updated_at,
  };
}

function listPublic() {
  return db.listProviders().map(toPublic);
}

function get(id) {
  return db.getProvider(id);
}

function validate(input) {
  const name = String(input.name || '').trim();
  const baseUrl = normalizeBaseUrl(input.base_url || '');
  const models = normalizeModels(input.models);
  const type = TYPES.has(input.type) ? input.type : 'anthropic';
  if (!name) throw new Error('供给方名称不能为空');
  if (!baseUrl) throw new Error('接口地址不能为空');
  if (!models.length) throw new Error('至少填写一个模型名');
  return { name, base_url: baseUrl, models, type };
}

function create(input) {
  const clean = validate(input);
  const apiKey = String(input.api_key || '').trim();
  if (!apiKey) throw new Error('API Key 不能为空');
  const provider = db.createProvider({ ...clean, api_key: apiKey, enabled: input.enabled !== false, is_default: input.is_default });
  syncDefaultToConfig();
  return provider;
}

function update(id, input) {
  const existing = db.getProvider(id);
  if (!existing) throw new Error('供给方不存在');
  const merged = {
    name: input.name !== undefined ? input.name : existing.name,
    base_url: input.base_url !== undefined ? input.base_url : existing.base_url,
    models: input.models !== undefined ? input.models : existing.models,
    type: input.type !== undefined ? input.type : existing.type,
  };
  const clean = validate(merged);
  if (String(input.api_key || '').trim() === '' && !existing.api_key) throw new Error('API Key 不能为空');
  const provider = db.updateProvider(id, {
    ...clean,
    api_key: String(input.api_key || '').trim(),
    enabled: input.enabled,
    is_default: input.is_default,
    last_status: input.last_status,
    last_checked_at: input.last_checked_at,
  });
  syncDefaultToConfig();
  return provider;
}

function remove(id) {
  const provider = db.getProvider(id);
  if (!provider) throw new Error('供给方不存在');
  if (provider.is_default) {
    const fallback = db.listProviders().find((item) => item.id !== id && item.enabled);
    if (!fallback) throw new Error('至少保留一个供给方');
    db.setDefaultProvider(fallback.id);
  }
  const removed = db.deleteProvider(id);
  syncDefaultToConfig();
  return removed;
}

function setDefault(id) {
  const provider = db.setDefaultProvider(id);
  syncDefaultToConfig();
  return provider;
}

// The terminal (SSH / ttyd) still goes through /data/config.json, so keep that
// file pointed at the default provider whenever providers change.
function syncDefaultToConfig() {
  const provider = db.defaultProvider();
  if (!provider) return;
  try {
    saveConfig({
      base_url: provider.base_url,
      api_key: provider.api_key,
      model: provider.models[0]?.id || '',
      style: provider.type === 'openai' ? 'openai' : 'anthropic',
    });
  } catch { /* keep web app usable even if the mirror fails */ }
}

function migrateFromConfig() {
  if (db.listProviders().length) { syncDefaultToConfig(); return; }
  const cfg = loadConfig();
  if (!cfg) return;
  db.createProvider({
    name: '默认供给方',
    type: cfg.style,
    base_url: cfg.base_url,
    api_key: cfg.api_key,
    models: [{ id: cfg.model }],
    enabled: true,
    is_default: true,
  });
  syncDefaultToConfig();
}

// Resolve the provider used for one chat turn. Prefer the conversation's
// provider, then any enabled provider that lists the requested model, then the
// default provider.
function resolve({ providerId, model } = {}) {
  const providers = db.listProviders();
  if (providerId) {
    const exact = providers.find((item) => item.id === providerId && item.enabled);
    if (exact) return exact;
  }
  if (model) {
    const byModel = providers.find((item) => item.enabled && item.models.some((entry) => entry.id === model));
    if (byModel) return byModel;
  }
  return db.defaultProvider() || providers.find((item) => item.enabled) || null;
}

function resolveForAdapter(model) {
  const providers = db.listProviders().filter((item) => item.enabled && item.type !== 'anthropic');
  if (model) {
    const match = providers.find((item) => item.models.some((entry) => entry.id === model));
    if (match) return match;
  }
  const fallback = db.defaultProvider();
  if (fallback && fallback.type !== 'anthropic') return fallback;
  return providers[0] || null;
}

async function test(input, existing) {
  const saved = existing || null;
  const base = trimSlash(String(input.base_url || saved?.base_url || '')).replace(/\/v1$/i, '');
  const key = String(input.api_key || saved?.api_key || '').trim();
  const models = normalizeModels(input.models !== undefined ? input.models : saved?.models);
  const model = String(input.model || models[0]?.id || '').trim();
  const type = TYPES.has(input.type) ? input.type : (saved?.type || 'anthropic');
  if (!base || !key || !model) return { ok: false, detail: '请先填写接口地址、API Key 和模型名' };
  const anthropicCall = async () => fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, Authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
    signal: AbortSignal.timeout(20000),
  });
  const openaiCall = async () => fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
    signal: AbortSignal.timeout(20000),
  });
  try {
    let response;
    if (type === 'openai') response = await openaiCall();
    else if (type === 'custom') {
      response = await anthropicCall();
      if (!response.ok) response = await openaiCall();
    } else response = await anthropicCall();
    const text = (await response.text()).slice(0, 300);
    return {
      ok: response.ok,
      status: response.status,
      detail: redact(response.ok ? '连接成功' : text, [key]),
      checked_at: nowIso(),
    };
  } catch (error) {
    return { ok: false, detail: redact(`连接失败: ${error.message}`, [key]), checked_at: nowIso() };
  }
}

function recordTest(id, result) {
  try {
    db.updateProvider(id, {
      last_status: result.ok ? 'ok' : 'error',
      last_checked_at: result.checked_at || nowIso(),
    });
  } catch { /* ignore */ }
}

module.exports = {
  toPublic, listPublic, get, create, update, remove, setDefault,
  migrateFromConfig, syncDefaultToConfig, resolve, resolveForAdapter, test, recordTest,
};
