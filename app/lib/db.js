'use strict';

const crypto = require('crypto');
const { nowIso } = require('./util');
const { DB_FILE } = require('./config');

const { DatabaseSync } = require('node:sqlite');

const DEFAULT_WORKSPACE_ID = 'ws_default';
const DEFAULT_WORKSPACE_NAME = '默认工作区';

let db = null;

function open() {
  if (db) return db;
  db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '新对话',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_summary TEXT NOT NULL DEFAULT '',
      claude_session_id TEXT,
      last_model TEXT,
      last_effort TEXT,
      last_usage_json TEXT,
      workspace_id TEXT,
      bot_id TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      model TEXT,
      effort TEXT,
      tools_json TEXT,
      usage_json TEXT,
      meta_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      git_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      color TEXT NOT NULL DEFAULT '#d97757',
      default_model TEXT,
      default_effort TEXT NOT NULL DEFAULT 'medium',
      default_workspace_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'anthropic',
      base_url TEXT NOT NULL,
      api_key TEXT NOT NULL,
      models_json TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      last_status TEXT,
      last_checked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const columns = new Set(db.prepare('PRAGMA table_info(conversations)').all().map((row) => row.name));
  if (!columns.has('workspace_id')) db.exec('ALTER TABLE conversations ADD COLUMN workspace_id TEXT');
  if (!columns.has('bot_id')) db.exec('ALTER TABLE conversations ADD COLUMN bot_id TEXT');
  if (!columns.has('archived_at')) db.exec('ALTER TABLE conversations ADD COLUMN archived_at TEXT');
  if (!columns.has('provider_id')) db.exec('ALTER TABLE conversations ADD COLUMN provider_id TEXT');
  const messageColumns = new Set(db.prepare('PRAGMA table_info(messages)').all().map((row) => row.name));
  if (!messageColumns.has('provider_id')) db.exec('ALTER TABLE messages ADD COLUMN provider_id TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_conversations_workspace ON conversations(workspace_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_conversations_bot ON conversations(bot_id, updated_at DESC);
  `);

  const ts = nowIso();
  db.prepare('INSERT OR IGNORE INTO workspaces(id, name, slug, git_url, created_at, updated_at) VALUES(?,?,?,?,?,?)')
    .run(DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME, 'default', null, ts, ts);
  const defaultRow = db.prepare("SELECT id FROM workspaces WHERE slug = 'default' ORDER BY created_at LIMIT 1").get();
  const defaultId = defaultRow ? defaultRow.id : DEFAULT_WORKSPACE_ID;
  db.prepare('UPDATE conversations SET workspace_id = ? WHERE workspace_id IS NULL OR workspace_id = \'\'').run(defaultId);

  try { require('fs').chmodSync(DB_FILE, 0o600); } catch { /* best effort */ }
  return db;
}

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
}

function safeJson(value) {
  try { return JSON.parse(value); } catch { return null; }
}

function rowToWorkspace(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    git_url: row.git_url || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    conversation_count: Number(row.conversation_count) || 0,
  };
}

function rowToBot(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    color: row.color || '#d97757',
    default_model: row.default_model || null,
    default_effort: row.default_effort || 'medium',
    default_workspace_id: row.default_workspace_id || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    conversation_count: Number(row.conversation_count) || 0,
  };
}

function rowToConversation(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_summary: row.last_summary || '',
    claude_session_id: row.claude_session_id || null,
    last_model: row.last_model || null,
    last_effort: row.last_effort || null,
    last_usage: row.last_usage_json ? safeJson(row.last_usage_json) : null,
    workspace_id: row.workspace_id || DEFAULT_WORKSPACE_ID,
    workspace_name: row.workspace_name || null,
    workspace_slug: row.workspace_slug || null,
    bot_id: row.bot_id || null,
    bot_name: row.bot_name || null,
    bot_color: row.bot_color || null,
    archived_at: row.archived_at || null,
    provider_id: row.provider_id || null,
    message_count: Number(row.message_count) || 0,
  };
}

function rowToMessage(row) {
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    role: row.role,
    content: row.content || '',
    model: row.model || null,
    effort: row.effort || null,
    tools: row.tools_json ? safeJson(row.tools_json) : [],
    usage: row.usage_json ? safeJson(row.usage_json) : null,
    meta: row.meta_json ? safeJson(row.meta_json) : null,
    provider_id: row.provider_id || null,
    created_at: row.created_at,
  };
}

function conversationSelect() {
  return `SELECT c.*, w.name AS workspace_name, w.slug AS workspace_slug,
      b.name AS bot_name, b.color AS bot_color,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
    FROM conversations c
    LEFT JOIN workspaces w ON w.id = c.workspace_id
    LEFT JOIN bots b ON b.id = c.bot_id`;
}

function listConversations(options = {}) {
  const where = [];
  const params = [];
  if (options.workspaceId) { where.push('c.workspace_id = ?'); params.push(options.workspaceId); }
  if (options.botId) { where.push('c.bot_id = ?'); params.push(options.botId); }
  if (options.unassigned) where.push('c.bot_id IS NULL');
  if (options.archived) where.push('c.archived_at IS NOT NULL');
  else if (!options.includeArchived) where.push('c.archived_at IS NULL');
  const order = options.sort === 'created'
    ? 'c.created_at DESC'
    : options.sort === 'group'
      ? 'w.name ASC, c.updated_at DESC'
      : 'c.updated_at DESC';
  const sql = `${conversationSelect()}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY ${order}`;
  return open().prepare(sql).all(...params).map(rowToConversation);
}

function getConversation(id) {
  const row = open().prepare(`${conversationSelect()} WHERE c.id = ?`).get(id);
  return rowToConversation(row);
}

function createConversation(title = '新对话', options = {}) {
  const id = newId('conv');
  const ts = nowIso();
  const workspaceId = options.workspaceId || defaultWorkspaceId();
  const botId = options.botId || null;
  open().prepare(`INSERT INTO conversations(id, title, created_at, updated_at, workspace_id, bot_id, last_model, last_effort)
    VALUES(?,?,?,?,?,?,?,?)`).run(
    id, title || '新对话', ts, ts, workspaceId, botId,
    options.model || null, options.effort || null,
  );
  return getConversation(id);
}

function renameConversation(id, title) {
  const clean = String(title || '').trim().slice(0, 120);
  if (!clean) throw new Error('标题不能为空');
  open().prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(clean, nowIso(), id);
  return getConversation(id);
}

function deleteConversation(id) {
  open().prepare('DELETE FROM conversations WHERE id = ?').run(id);
}

function archiveConversation(id, archived = true) {
  open().prepare('UPDATE conversations SET archived_at = ? WHERE id = ?').run(archived ? nowIso() : null, id);
  return getConversation(id);
}

function maybeTitle(conversationId, text) {
  const conv = getConversation(conversationId);
  if (!conv) return;
  if (conv.title && conv.title !== '新对话') return;
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  const title = clean.length > 36 ? clean.slice(0, 36) + '…' : clean;
  open().prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, conversationId);
}

function addMessage(conversationId, message) {
  const id = message.id || newId('msg');
  const ts = message.created_at || nowIso();
  open().prepare(`INSERT INTO messages(id, conversation_id, role, content, model, effort, tools_json, usage_json, meta_json, provider_id, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, conversationId, message.role, message.content || '', message.model || null,
    message.effort || null,
    message.tools ? JSON.stringify(message.tools) : null,
    message.usage ? JSON.stringify(message.usage) : null,
    message.meta ? JSON.stringify(message.meta) : null,
    message.provider_id || null,
    ts,
  );
  const summary = String(message.content || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  open().prepare('UPDATE conversations SET updated_at = ?, last_summary = ? WHERE id = ?')
    .run(nowIso(), summary, conversationId);
  return getMessage(id);
}

function getMessage(id) {
  const row = open().prepare('SELECT * FROM messages WHERE id = ?').get(id);
  return row ? rowToMessage(row) : null;
}

function listMessages(conversationId) {
  const rows = open().prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC').all(conversationId);
  return rows.map(rowToMessage);
}

function updateConversationState(id, state = {}) {
  const conv = getConversation(id);
  if (!conv) return null;
  const sets = [];
  const values = [];
  if (state.claude_session_id !== undefined) { sets.push('claude_session_id = ?'); values.push(state.claude_session_id); }
  if (state.last_model !== undefined) { sets.push('last_model = ?'); values.push(state.last_model); }
  if (state.last_effort !== undefined) { sets.push('last_effort = ?'); values.push(state.last_effort); }
  if (state.last_usage !== undefined) { sets.push('last_usage_json = ?'); values.push(state.last_usage ? JSON.stringify(state.last_usage) : null); }
  if (state.last_summary !== undefined) { sets.push('last_summary = ?'); values.push(state.last_summary); }
  if (state.workspace_id !== undefined) { sets.push('workspace_id = ?'); values.push(state.workspace_id); }
  if (state.bot_id !== undefined) { sets.push('bot_id = ?'); values.push(state.bot_id); }
  if (state.provider_id !== undefined) { sets.push('provider_id = ?'); values.push(state.provider_id); }
  sets.push('updated_at = ?'); values.push(nowIso());
  values.push(id);
  open().prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  return getConversation(id);
}

/* ---------------- workspaces ---------------- */

function listWorkspaces() {
  const rows = open().prepare(`SELECT w.*, (SELECT COUNT(*) FROM conversations c WHERE c.workspace_id = w.id) AS conversation_count
    FROM workspaces w ORDER BY w.created_at ASC, w.name ASC`).all();
  return rows.map(rowToWorkspace);
}

function getWorkspace(id) {
  const row = open().prepare(`SELECT w.*, (SELECT COUNT(*) FROM conversations c WHERE c.workspace_id = w.id) AS conversation_count
    FROM workspaces w WHERE w.id = ?`).get(id);
  return rowToWorkspace(row);
}

function getWorkspaceBySlug(slug) {
  const row = open().prepare(`SELECT w.*, (SELECT COUNT(*) FROM conversations c WHERE c.workspace_id = w.id) AS conversation_count
    FROM workspaces w WHERE w.slug = ?`).get(slug);
  return rowToWorkspace(row);
}

function defaultWorkspaceId() {
  const row = open().prepare("SELECT id FROM workspaces WHERE slug = 'default' LIMIT 1").get();
  if (row) return row.id;
  const first = open().prepare('SELECT id FROM workspaces ORDER BY created_at LIMIT 1').get();
  return first ? first.id : DEFAULT_WORKSPACE_ID;
}

function createWorkspace(name, slug, gitUrl = null) {
  const id = newId('ws');
  const ts = nowIso();
  open().prepare('INSERT INTO workspaces(id, name, slug, git_url, created_at, updated_at) VALUES(?,?,?,?,?,?)')
    .run(id, name, slug, gitUrl, ts, ts);
  return getWorkspace(id);
}

function renameWorkspace(id, name) {
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) throw new Error('工作区名字不能为空');
  open().prepare('UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?').run(clean, nowIso(), id);
  return getWorkspace(id);
}

function deleteWorkspaceRow(id) {
  open().prepare('DELETE FROM workspaces WHERE id = ?').run(id);
}

function archiveWorkspaceConversations(workspaceId, targetId, targetName) {
  const convs = listConversations({ workspaceId });
  const ts = nowIso();
  for (const conv of convs) {
    open().prepare('UPDATE conversations SET workspace_id = ?, updated_at = ? WHERE id = ?').run(targetId, ts, conv.id);
    addMessage(conv.id, {
      role: 'system',
      content: `原工作区「${conv.workspace_name || '已删除工作区'}」已删除，这个会话已归档到「${targetName}」。`,
      meta: { archived: true },
    });
  }
  return convs.length;
}

/* ---------------- bots ---------------- */

function listBots() {
  const rows = open().prepare(`SELECT b.*, (SELECT COUNT(*) FROM conversations c WHERE c.bot_id = b.id) AS conversation_count
    FROM bots b ORDER BY b.created_at ASC, b.name ASC`).all();
  return rows.map(rowToBot);
}

function getBot(id) {
  const row = open().prepare(`SELECT b.*, (SELECT COUNT(*) FROM conversations c WHERE c.bot_id = b.id) AS conversation_count
    FROM bots b WHERE b.id = ?`).get(id);
  return rowToBot(row);
}

function getBotBySlug(slug) {
  const row = open().prepare("SELECT * FROM bots WHERE slug = ?").get(slug);
  return rowToBot(row);
}

function createBot(input) {
  const id = newId('bot');
  const ts = nowIso();
  open().prepare(`INSERT INTO bots(id, name, slug, color, default_model, default_effort, default_workspace_id, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(
    id, input.name, input.slug, input.color || '#d97757', input.default_model || null,
    input.default_effort || 'medium', input.default_workspace_id || null, ts, ts,
  );
  return getBot(id);
}

function updateBot(id, input) {
  const bot = getBot(id);
  if (!bot) return null;
  const name = input.name !== undefined ? String(input.name).trim().slice(0, 60) : bot.name;
  if (!name) throw new Error('Bot 名字不能为空');
  const fields = {
    name,
    color: input.color !== undefined ? input.color : bot.color,
    default_model: input.default_model !== undefined ? input.default_model : bot.default_model,
    default_effort: input.default_effort !== undefined ? input.default_effort : bot.default_effort,
    default_workspace_id: input.default_workspace_id !== undefined ? input.default_workspace_id : bot.default_workspace_id,
  };
  open().prepare(`UPDATE bots SET name = ?, color = ?, default_model = ?, default_effort = ?, default_workspace_id = ?, updated_at = ? WHERE id = ?`)
    .run(fields.name, fields.color, fields.default_model, fields.default_effort, fields.default_workspace_id, nowIso(), id);
  return getBot(id);
}

function deleteBot(id) {
  const convs = listConversations({ botId: id });
  for (const conv of convs) {
    open().prepare('UPDATE conversations SET bot_id = NULL WHERE id = ?').run(conv.id);
    addMessage(conv.id, { role: 'system', content: `Bot「${conv.bot_name || ''}」已删除，这个会话已转为「无 Bot」的直接对话。`, meta: { bot_deleted: true } });
  }
  open().prepare('DELETE FROM bots WHERE id = ?').run(id);
  return convs.length;
}

function setConversationBot(id, botId) {
  open().prepare('UPDATE conversations SET bot_id = ?, updated_at = ? WHERE id = ?').run(botId, nowIso(), id);
  return getConversation(id);
}

function moveConversation(id, workspaceId) {
  open().prepare('UPDATE conversations SET workspace_id = ?, updated_at = ? WHERE id = ?').run(workspaceId, nowIso(), id);
  return getConversation(id);
}

/* ---------------- providers ---------------- */

function rowToProvider(row) {
  if (!row) return null;
  let models = [];
  if (row.models_json) {
    try {
      const parsed = JSON.parse(row.models_json);
      if (Array.isArray(parsed)) models = parsed;
    } catch { models = []; }
  }
  return {
    id: row.id,
    name: row.name,
    type: row.type || 'anthropic',
    base_url: row.base_url,
    api_key: row.api_key,
    models,
    enabled: Boolean(row.enabled),
    is_default: Boolean(row.is_default),
    last_status: row.last_status || null,
    last_checked_at: row.last_checked_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function listProviders() {
  return open().prepare('SELECT * FROM providers ORDER BY is_default DESC, created_at ASC').all().map(rowToProvider);
}

function getProvider(id) {
  return rowToProvider(open().prepare('SELECT * FROM providers WHERE id = ?').get(id));
}

function createProvider(input) {
  const id = input.id || newId('prov');
  const ts = nowIso();
  const count = open().prepare('SELECT COUNT(*) AS n FROM providers').get().n || 0;
  const isDefault = input.is_default !== undefined ? Boolean(input.is_default) : count === 0;
  if (isDefault) open().exec('UPDATE providers SET is_default = 0');
  open().prepare(`INSERT INTO providers(id, name, type, base_url, api_key, models_json, enabled, is_default, last_status, last_checked_at, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, input.name, input.type || 'anthropic', input.base_url, input.api_key,
    JSON.stringify((input.models || []).map((model) => (typeof model === 'string' ? { id: model } : model))),
    input.enabled === false ? 0 : 1, isDefault ? 1 : 0,
    input.last_status || null, input.last_checked_at || null, ts, ts,
  );
  return getProvider(id);
}

function updateProvider(id, input) {
  const provider = getProvider(id);
  if (!provider) return null;
  const fields = {
    name: input.name !== undefined ? String(input.name).trim().slice(0, 60) : provider.name,
    type: input.type !== undefined ? input.type : provider.type,
    base_url: input.base_url !== undefined ? input.base_url : provider.base_url,
    api_key: input.api_key !== undefined && input.api_key !== '' ? input.api_key : provider.api_key,
    models: input.models !== undefined ? input.models : provider.models,
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : provider.enabled,
    last_status: input.last_status !== undefined ? input.last_status : provider.last_status,
    last_checked_at: input.last_checked_at !== undefined ? input.last_checked_at : provider.last_checked_at,
  };
  if (input.is_default) open().exec('UPDATE providers SET is_default = 0');
  const isDefault = input.is_default !== undefined ? Boolean(input.is_default) : provider.is_default;
  open().prepare(`UPDATE providers SET name = ?, type = ?, base_url = ?, api_key = ?, models_json = ?, enabled = ?, is_default = ?, last_status = ?, last_checked_at = ?, updated_at = ? WHERE id = ?`)
    .run(fields.name, fields.type, fields.base_url, fields.api_key,
      JSON.stringify(fields.models.map((model) => (typeof model === 'string' ? { id: model } : model))),
      fields.enabled ? 1 : 0, isDefault ? 1 : 0, fields.last_status, fields.last_checked_at, nowIso(), id);
  return getProvider(id);
}

function deleteProvider(id) {
  const provider = getProvider(id);
  if (!provider) return null;
  if (provider.is_default) throw new Error('默认供给方不能删除，请先把另一个供给方设为默认');
  open().prepare('DELETE FROM providers WHERE id = ?').run(id);
  open().prepare('UPDATE conversations SET provider_id = NULL WHERE provider_id = ?').run(id);
  return provider;
}

function setDefaultProvider(id) {
  open().exec('UPDATE providers SET is_default = 0');
  open().prepare('UPDATE providers SET is_default = 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
  return getProvider(id);
}

function defaultProvider() {
  return rowToProvider(open().prepare('SELECT * FROM providers WHERE is_default = 1 AND enabled = 1 ORDER BY created_at LIMIT 1').get())
    || rowToProvider(open().prepare('SELECT * FROM providers WHERE enabled = 1 ORDER BY created_at LIMIT 1').get());
}

function close() {
  if (db) { try { db.close(); } catch { /* ignore */ } db = null; }
}

module.exports = {
  DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME,
  open, listConversations, getConversation, createConversation, renameConversation,
  deleteConversation, maybeTitle, addMessage, getMessage, listMessages,
  updateConversationState, close,
  listWorkspaces, getWorkspace, getWorkspaceBySlug, defaultWorkspaceId,
  createWorkspace, renameWorkspace, deleteWorkspaceRow, archiveWorkspaceConversations,
  listBots, getBot, getBotBySlug, createBot, updateBot, deleteBot,
  setConversationBot, moveConversation,
  archiveConversation,
  listProviders, getProvider, createProvider, updateProvider, deleteProvider, setDefaultProvider, defaultProvider,
};
