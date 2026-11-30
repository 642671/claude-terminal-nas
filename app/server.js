'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const {
  DATA_DIR, HOME_DIR, WORKSPACES_DIR, BOTS_DIR, ensureLayout, loadConfig, saveConfig,
  publicConfig, verifyPassword, getPassword,
} = require('./lib/config');
const db = require('./lib/db');
const workspaces = require('./lib/workspaces');
const bots = require('./lib/bots');
const providers = require('./lib/providers');
const claudeSessions = require('./lib/claude-sessions');
const { createAdapter } = require('./lib/openai-adapter');
const { runTurn, normalizeEffort, DEFAULT_CONTEXT_LIMIT, EFFORT_THINKING } = require('./lib/claude-runner');
const {
  nowIso, randomToken, parseCookies, redact, trimSlash, clampInt, normalizeBaseUrl,
} = require('./lib/util');

const VERSION = '1.3.0';
const PORT = clampInt(process.env.PORT, 1, 65535, 8080);
const ADAPTER_PORT = clampInt(process.env.ADAPTER_PORT, 1, 65535, 8788);
const TTYD_PORT = clampInt(process.env.TTYD_PORT, 1, 65535, 7681);
const CLAUDE_BIN = process.env.CLAUDE_BIN || '/usr/local/bin/claude';
const CLAUDE_REAL = process.env.CLAUDE_REAL_BINARY || '/usr/local/bin/claude-real';
const TTYD_BIN = process.env.TTYD_BIN || '/usr/local/bin/ttyd';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'cc_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const sessions = new Map();
const loginAttempts = new Map();
const running = new Map();
const modelCache = new Map();
let ttydChild = null;
let shuttingDown = false;
let supportsEffort = false;
let claudeVersion = 'unknown';

function currentSecret() {
  const cfg = loadConfig();
  return cfg ? cfg.api_key : '';
}

function allSecrets() {
  const secrets = [];
  const cfg = loadConfig();
  if (cfg?.api_key) secrets.push(cfg.api_key);
  try {
    for (const provider of db.listProviders()) if (provider.api_key) secrets.push(provider.api_key);
  } catch { /* db may not be open yet */ }
  return [...new Set(secrets)];
}

function formatLog(args) {
  return args.map((value) => {
    if (value instanceof Error) return value.stack || value.message;
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }).join(' ');
}

function log(...args) {
  console.log(`[${nowIso()}] ${redact(formatLog(args), allSecrets())}`);
}

function logError(...args) {
  console.error(`[${nowIso()}] ERROR ${redact(formatLog(args), allSecrets())}`);
}

function sendJson(res, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  });
  res.end(text);
}

async function readBody(req, limit = 2 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(raw); } catch { throw new Error('请求格式不是有效 JSON'); }
}

function clientIp(req) {
  return req.socket.remoteAddress || 'unknown';
}

function createSession(res) {
  const token = randomToken(24);
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
  return token;
}

function destroySession(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE]) sessions.delete(cookies[SESSION_COOKIE]);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function isAuthed(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return false;
  const expiry = sessions.get(token);
  if (!expiry) return false;
  if (expiry < Date.now()) { sessions.delete(token); return false; }
  return true;
}

function requireAuth(req, res) {
  if (isAuthed(req)) return true;
  sendJson(res, 401, { error: '未登录或会话已过期', code: 'unauthorized' });
  return false;
}

function loginAllowed(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip) || { count: 0, reset: now + 60000 };
  if (now > entry.reset) { entry.count = 0; entry.reset = now + 60000; }
  return entry.count < 8;
}

function recordLoginFailure(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip) || { count: 0, reset: now + 60000 };
  if (now > entry.reset) { entry.count = 0; entry.reset = now + 60000; }
  entry.count += 1;
  loginAttempts.set(ip, entry);
}

function detectCapabilities() {
  try {
    const help = execFileSync(CLAUDE_REAL, ['--help'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
    supportsEffort = /--effort\b/.test(help);
  } catch { supportsEffort = false; }
  try {
    claudeVersion = execFileSync(CLAUDE_BIN, ['--version'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0];
  } catch { claudeVersion = 'unknown'; }
  log('claude version:', claudeVersion, 'effort flag:', supportsEffort);
}

function startTtyd() {
  if (shuttingDown || !fs.existsSync(TTYD_BIN)) {
    if (!fs.existsSync(TTYD_BIN)) logError('ttyd binary missing at', TTYD_BIN);
    return;
  }
  const args = [
    '--port', String(TTYD_PORT),
    '--interface', '127.0.0.1',
    '--base-path', '/ttyd',
    '--writable',
    '--client-option', 'disableLeaveAlert=true',
    '--client-option', 'fontSize=14',
    '--client-option', 'titleFixed=Claude Code 终端',
    '--', CLAUDE_BIN,
  ];
  ttydChild = spawn(TTYD_BIN, args, {
    cwd: path.join(WORKSPACES_DIR, 'default'),
    env: { ...process.env, HOME: HOME_DIR, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  ttydChild.stdout.on('data', (chunk) => log('ttyd:', chunk.toString().trim()));
  ttydChild.stderr.on('data', (chunk) => {
    const line = chunk.toString().trim();
    if (line) logError('ttyd:', line);
  });
  ttydChild.on('exit', (code) => {
    log('ttyd exited with code', code);
    ttydChild = null;
    if (!shuttingDown) setTimeout(startTtyd, 1500).unref();
  });
}

function claudeEnv() {
  return {
    HOME: HOME_DIR,
    XDG_CACHE_HOME: path.join(HOME_DIR, '.cache'),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_BUG_COMMAND: '1',
    DISABLE_NON_ESSENTIAL_MODEL_CALLS: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: '200000',
    DO_NOT_TRACK: '1',
  };
}

// Env for one chat turn. The CLI is launched directly (not through the
// config.json wrapper) so each conversation can use a different provider.
function modelEnv(provider, model, effort) {
  const baseUrl = provider.type === 'openai'
    ? `http://127.0.0.1:${ADAPTER_PORT}`
    : normalizeBaseUrl(provider.base_url);
  const env = {
    ...claudeEnv(),
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: provider.api_key,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    API_TIMEOUT_MS: '600000',
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: '200000',
    MAX_THINKING_TOKENS: String(EFFORT_THINKING[effort] || EFFORT_THINKING.medium),
  };
  return env;
}

async function fetchModels() {
  const groups = providers.listPublic()
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      id: provider.id,
      name: provider.name,
      type: provider.type,
      status: provider.status,
      models: provider.models.map((model) => ({ id: model.id, context: Number(model.context) || 0 })),
    }))
    .filter((group) => group.models.length);
  const flat = [];
  for (const group of groups) {
    for (const model of group.models) if (!flat.includes(model.id)) flat.push(model.id);
  }
  if (!flat.length) {
    const cfg = loadConfig();
    if (cfg) {
      flat.push(cfg.model);
      groups.push({ id: 'default', name: '默认供给方', type: cfg.style, status: 'unknown', models: [{ id: cfg.model, context: 0 }] });
    }
  }
  return { data: flat, groups, source: groups.length ? 'providers' : 'unconfigured' };
}

async function testProvider(input) {
  const saved = loadConfig();
  const base = trimSlash(String(input.base_url || saved?.base_url || '')).replace(/\/v1$/i, '');
  const key = String(input.api_key || saved?.api_key || '').trim();
  const model = String(input.model || saved?.model || '').trim();
  const style = String(input.style || saved?.style || 'anthropic').toLowerCase();
  if (!base || !key || !model) return { ok: false, detail: '请先填写模型地址、API Key 和模型名' };
  try {
    if (style === 'openai') {
      const response = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
        signal: AbortSignal.timeout(20000),
      });
      const text = (await response.text()).slice(0, 400);
      return { ok: response.ok, status: response.status, detail: redact(response.ok ? '连接成功' : text, [key]) };
    }
    const response = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        Authorization: `Bearer ${key}`,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(20000),
    });
    const text = (await response.text()).slice(0, 400);
    return { ok: response.ok, status: response.status, detail: redact(response.ok ? '连接成功' : text, [key]) };
  } catch (error) {
    return { ok: false, detail: redact(`连接失败: ${error.message}`, [key]) };
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function serveStatic(res, filename) {
  const full = path.join(PUBLIC_DIR, filename);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
  const data = fs.readFileSync(full);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
    'Cache-Control': filename === 'index.html' ? 'no-store' : 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(data);
  return true;
}

function proxyTtyd(req, res) {
  const upstream = http.request({
    host: '127.0.0.1',
    port: TTYD_PORT,
    method: req.method,
    path: req.url,
    headers: { ...req.headers, host: `127.0.0.1:${TTYD_PORT}`, 'accept-encoding': 'identity' },
  }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });
  upstream.on('error', (error) => {
    sendText(res, 502, `终端服务不可用: ${error.message}`);
  });
  req.pipe(upstream);
}

function handleUpgrade(req, socket, head) {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (!pathname.startsWith('/ttyd/')) { socket.destroy(); return; }
  if (!isAuthed(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const upstream = net.connect(TTYD_PORT, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const key = req.rawHeaders[i];
      const value = req.rawHeaders[i + 1];
      if (key.toLowerCase() === 'host') continue;
      lines.push(`${key}: ${value}`);
    }
    lines.push(`Host: 127.0.0.1:${TTYD_PORT}`);
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

function conversationIdFromPath(pathname) {
  const match = pathname.match(/^\/api\/conversations\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function handleChat(req, res, body) {
  const conversationId = String(body.conversation_id || '');
  const conversation = db.getConversation(conversationId);
  if (!conversation) return sendJson(res, 404, { error: '会话不存在' });
  if (running.has(conversationId)) return sendJson(res, 409, { error: '这个会话正在生成回复，请先停止' });
  const cfg = loadConfig();
  const requestedModel = String(body.model || conversation.last_model || cfg?.model || '').trim();
  const provider = providers.resolve({ providerId: body.provider_id || conversation.provider_id, model: requestedModel });
  if (!provider) return sendJson(res, 400, { error: '模型尚未配置' });
  const message = String(body.message || '').trim();
  if (!message) return sendJson(res, 400, { error: '消息不能为空' });
  if (message.length > 60000) return sendJson(res, 400, { error: '单条消息过长（上限 60000 字符）' });
  const workspace = db.getWorkspace(conversation.workspace_id) || db.getWorkspace(db.defaultWorkspaceId());
  if (!workspace) return sendJson(res, 500, { error: '没有可用的工作区' });
  let workspaceDir;
  try {
    workspaceDir = workspaces.ensureWorkspaceDir(workspace);
  } catch (error) {
    return sendJson(res, 500, { error: '工作区目录不可用：' + error.message });
  }
  const bot = conversation.bot_id ? db.getBot(conversation.bot_id) : null;
  const botPrompt = bot ? bots.systemPrompt(bot) : '';
  // Claude Code caches the system prompt inside a session, so --append-system-prompt
  // is not re-read on --resume. Re-inject the current Bot files into the prompt on
  // resumed turns so SOUL / AGENTS / MEMORY edits take effect immediately.
  const promptForCli = botPrompt && conversation.claude_session_id
    ? `<bot-context>\n${botPrompt}\n</bot-context>\n\n${message}`
    : message;
  const model = requestedModel || String(provider.models[0]?.id || '').trim();
  const effort = normalizeEffort(body.effort || conversation.last_effort || 'medium');
  log('chat', conversationId, 'workspace=' + workspace.slug, 'bot=' + (bot ? bot.slug : 'none'), 'provider=' + provider.name);

  db.maybeTitle(conversationId, message);
  const userMessage = db.addMessage(conversationId, { role: 'user', content: message, model, effort, provider_id: provider.id, meta: { sent_at: nowIso() } });
  db.updateConversationState(conversationId, { last_model: model, last_effort: effort, provider_id: provider.id });

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'keep-alive',
  });
  let closed = false;
  const send = (event) => {
    if (closed) return;
    try { res.write(JSON.stringify(event) + '\n'); } catch { closed = true; }
  };

  send({ t: 'conversation', conversation: db.getConversation(conversationId) });
  send({ t: 'user', message: userMessage });

  // Give every new conversation its own Claude session so two chats can never
  // inherit each other's context. Later turns resume that same session.
  let resumeSession = conversation.claude_session_id;
  let newSessionId = null;
  if (!resumeSession) {
    newSessionId = crypto.randomUUID();
    db.updateConversationState(conversationId, { claude_session_id: newSessionId });
  }

  const turn = runTurn({
    prompt: promptForCli,
    model,
    effort,
    sessionId: resumeSession,
    newSessionId,
    claudeBinary: CLAUDE_REAL,
    cwd: workspaceDir,
    env: modelEnv(provider, model, effort),
    supportsEffort,
    appendSystemPrompt: botPrompt,
    onEvent: (event) => {
      if (event.t === 'session' && event.id) db.updateConversationState(conversationId, { claude_session_id: event.id });
      send(event);
    },
  });
  running.set(conversationId, { stop: () => turn.child.stopTurn(), startedAt: Date.now() });

  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
      const active = running.get(conversationId);
      if (active) active.stop();
    }
  });

  try {
    const result = await turn.done;
    const assistantText = result.text || (result.stopped ? '（已停止）' : '（没有返回内容）');
    const assistantMessage = db.addMessage(conversationId, {
      role: 'assistant',
      content: assistantText,
      model: result.model || model,
      effort,
      tools: result.tools || [],
      usage: result.usage || null,
      meta: {
        stopped: Boolean(result.stopped),
        session_id: result.sessionId || null,
        duration_ms: result.duration || 0,
        cost_usd: result.cost || 0,
        exit_code: result.code,
        error: result.error ? redact(result.error) : null,
      },
    });
    const finalSession = result.sessionId || newSessionId || resumeSession;
    const updated = db.updateConversationState(conversationId, {
      claude_session_id: result.error && !result.sessionId ? null : finalSession,
      last_model: result.model || model,
      last_effort: effort,
      last_usage: result.usage || null,
    });
    send({ t: 'saved', message: assistantMessage, conversation: updated });
    send({ t: 'done', stopped: Boolean(result.stopped), usage: result.usage || null, error: result.error ? redact(result.error) : null });
  } catch (error) {
    logError('chat failed:', error);
    send({ t: 'error', message: redact(error.message) });
  } finally {
    running.delete(conversationId);
    if (!closed) res.end();
  }
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', version: VERSION, configured: Boolean(loadConfig()), uptime: Math.round(process.uptime()) });
  }

  if (method === 'GET' && pathname === '/api/state') {
    const configured = Boolean(loadConfig());
    const authed = isAuthed(req);
    const payload = {
      configured,
      authenticated: authed,
      version: VERSION,
      claude_version: claudeVersion,
      supports_effort: supportsEffort,
      context_limit: DEFAULT_CONTEXT_LIMIT,
      config: publicConfig(),
      terminal_path: '/ttyd/',
      workspaces: workspaces.listWorkspaces(),
      bots: bots.listBots(),
      providers: providers.listPublic(),
      default_workspace_id: db.defaultWorkspaceId(),
      workspaces_root: WORKSPACES_DIR,
    };
    if (!configured || authed) payload.terminal_password = getPassword();
    return sendJson(res, 200, payload);
  }

  if (method === 'POST' && pathname === '/api/login') {
    const ip = clientIp(req);
    if (!loginAllowed(ip)) return sendJson(res, 429, { error: '尝试次数过多，请稍后再试' });
    const body = await readBody(req);
    if (!verifyPassword(String(body.password || ''))) {
      recordLoginFailure(ip);
      log('login failed from', ip);
      return sendJson(res, 401, { error: '访问密码不正确' });
    }
    createSession(res);
    log('login ok from', ip);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/logout') {
    destroySession(req, res);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/setup') {
    if (loadConfig()) return sendJson(res, 409, { error: '模型已经配置过了' });
    const body = await readBody(req);
    try {
      const cfg = saveConfig(body);
      db.open();
      providers.migrateFromConfig();
      providers.syncDefaultToConfig();
      createSession(res);
      log('model configured:', cfg.base_url, cfg.model, 'style=' + cfg.style);
      return sendJson(res, 200, { ok: true, config: publicConfig() });
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  if (method === 'GET' && pathname === '/api/config') {
    if (!requireAuth(req, res)) return;
    return sendJson(res, 200, publicConfig());
  }

  if (method === 'POST' && pathname === '/api/config') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    try {
      const cfg = saveConfig(body, { keepKey: true });
      const def = db.defaultProvider();
      if (def) {
        providers.update(def.id, {
          base_url: cfg.base_url,
          type: cfg.style,
          models: [{ id: cfg.model }],
          api_key: String(body.api_key || '').trim(),
        });
      }
      modelCache.clear();
      log('model config updated:', cfg.base_url, cfg.model, 'style=' + cfg.style);
      return sendJson(res, 200, { ok: true, config: publicConfig() });
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  if (method === 'POST' && pathname === '/api/config/test') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    const result = await testProvider(body);
    log('provider test:', result.ok ? 'ok' : 'failed', result.status || '');
    return sendJson(res, 200, result);
  }

  if (method === 'GET' && pathname === '/api/models') {
    if (!requireAuth(req, res)) return;
    const result = await fetchModels();
    return sendJson(res, 200, result);
  }

  if (method === 'GET' && pathname === '/api/providers') {
    if (!requireAuth(req, res)) return;
    return sendJson(res, 200, { data: providers.listPublic() });
  }

  if (method === 'POST' && pathname === '/api/providers') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    try {
      const provider = providers.create(body);
      log('provider created:', provider.name, 'models=' + provider.models.length);
      return sendJson(res, 201, { provider: providers.toPublic(provider) });
    } catch (error) { return sendJson(res, 400, { error: error.message }); }
  }

  if (method === 'POST' && pathname === '/api/providers/test') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    let existing = null;
    if (body.id) existing = providers.get(String(body.id));
    const result = await providers.test(body, existing);
    if (existing && body.id) providers.recordTest(existing.id, result);
    log('provider test:', result.ok ? 'ok' : 'failed', result.status || '');
    return sendJson(res, 200, result);
  }

  const providerMatch = pathname.match(/^\/api\/providers\/([^/]+)(\/test)?$/);
  if (providerMatch) {
    if (!requireAuth(req, res)) return;
    const id = decodeURIComponent(providerMatch[1]);
    const isTest = Boolean(providerMatch[2]);
    if (isTest && method === 'POST') {
      const existing = providers.get(id);
      if (!existing) return sendJson(res, 404, { error: '供给方不存在' });
      const result = await providers.test({}, existing);
      providers.recordTest(id, result);
      return sendJson(res, 200, result);
    }
    if (method === 'PATCH') {
      const body = await readBody(req);
      try {
        const provider = providers.update(id, body);
        return sendJson(res, 200, { provider: providers.toPublic(provider) });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (method === 'DELETE') {
      try {
        const removed = providers.remove(id);
        return sendJson(res, 200, { ok: true, id: removed.id });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
  }

  if (method === 'GET' && pathname === '/api/workspaces') {
    if (!requireAuth(req, res)) return;
    return sendJson(res, 200, { data: workspaces.listWorkspaces(), default_id: db.defaultWorkspaceId() });
  }

  if (method === 'POST' && pathname === '/api/workspaces') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    try {
      const workspace = await workspaces.createWorkspace({ name: body.name, git_url: body.git_url });
      log('workspace created:', workspace.slug, 'git=' + Boolean(workspace.git_url));
      return sendJson(res, 201, { workspace });
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  const workspaceMatch = pathname.match(/^\/api\/workspaces\/([^/]+)$/);
  if (workspaceMatch && method === 'PATCH') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    try { return sendJson(res, 200, { workspace: workspaces.renameWorkspace(decodeURIComponent(workspaceMatch[1]), body.name) }); }
    catch (error) { return sendJson(res, 400, { error: error.message }); }
  }
  if (workspaceMatch && method === 'DELETE') {
    if (!requireAuth(req, res)) return;
    try {
      const result = workspaces.deleteWorkspace(decodeURIComponent(workspaceMatch[1]));
      log('workspace deleted, archived conversations:', result.archived);
      return sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  if (method === 'GET' && pathname === '/api/bots') {
    if (!requireAuth(req, res)) return;
    return sendJson(res, 200, { data: bots.listBots() });
  }

  if (method === 'POST' && pathname === '/api/bots') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    try {
      const bot = bots.createBot(body);
      log('bot created:', bot.slug);
      return sendJson(res, 201, { bot, files: bots.botFiles(bot) });
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  const botFilesMatch = pathname.match(/^\/api\/bots\/([^/]+)\/files(?:\/([^/]+))?$/);
  if (botFilesMatch) {
    if (!requireAuth(req, res)) return;
    const id = decodeURIComponent(botFilesMatch[1]);
    const bot = db.getBot(id);
    if (!bot) return sendJson(res, 404, { error: 'Bot 不存在' });
    const file = botFilesMatch[2] ? decodeURIComponent(botFilesMatch[2]) : null;
    if (method === 'GET') return sendJson(res, 200, { files: bots.botFiles(bot) });
    if (method === 'PUT' && file) {
      const body = await readBody(req);
      try {
        bots.writeFile(bot, file, body.content);
        return sendJson(res, 200, { ok: true, files: bots.botFiles(bot) });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
  }

  const botMatch = pathname.match(/^\/api\/bots\/([^/]+)$/);
  if (botMatch) {
    if (!requireAuth(req, res)) return;
    const id = decodeURIComponent(botMatch[1]);
    const bot = db.getBot(id);
    if (!bot) return sendJson(res, 404, { error: 'Bot 不存在' });
    if (method === 'GET') {
      return sendJson(res, 200, {
        bot: bots.getBot(id),
        files: bots.botFiles(bot),
        conversations: db.listConversations({ botId: id, sort: 'group' }),
      });
    }
    if (method === 'PATCH') {
      const body = await readBody(req);
      try { return sendJson(res, 200, { bot: bots.updateBot(id, body) }); }
      catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (method === 'DELETE') {
      try {
        const kept = bots.deleteBot(id);
        return sendJson(res, 200, { ok: true, kept });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
  }

  if (method === 'GET' && pathname === '/api/conversations') {
    if (!requireAuth(req, res)) return;
    const options = {
      workspaceId: url.searchParams.get('workspace_id') || undefined,
      botId: url.searchParams.get('bot_id') || undefined,
      sort: url.searchParams.get('sort') || 'recent',
      archived: url.searchParams.get('archived') === '1',
    };
    if (options.workspaceId === 'all') delete options.workspaceId;
    if (options.botId === 'all') delete options.botId;
    return sendJson(res, 200, { data: db.listConversations(options) });
  }

  if (method === 'POST' && pathname === '/api/conversations') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    const cfg = loadConfig();
    const bot = body.bot_id ? db.getBot(String(body.bot_id)) : null;
    if (body.bot_id && !bot) return sendJson(res, 400, { error: 'Bot 不存在' });
    const workspace = (body.workspace_id && db.getWorkspace(String(body.workspace_id))) || db.getWorkspace(db.defaultWorkspaceId());
    if (!workspace) return sendJson(res, 400, { error: '工作区不存在' });
    const conversation = db.createConversation('新对话', {
      workspaceId: workspace.id,
      botId: bot ? bot.id : null,
      model: bot?.default_model || cfg?.model || null,
      effort: bot?.default_effort || 'medium',
    });
    return sendJson(res, 201, conversation);
  }

  const conversationId = conversationIdFromPath(pathname);
  if (conversationId && method === 'PATCH') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    try {
      let conversation = db.getConversation(conversationId);
      if (!conversation) return sendJson(res, 404, { error: '会话不存在' });
      if (body.workspace_id !== undefined && body.workspace_id !== conversation.workspace_id) {
        const target = db.getWorkspace(String(body.workspace_id));
        if (!target) return sendJson(res, 400, { error: '目标工作区不存在' });
        const oldCwd = path.join(WORKSPACES_DIR, conversation.workspace_slug || 'default');
        const newCwd = path.join(WORKSPACES_DIR, target.slug);
        db.moveConversation(conversationId, target.id);
        claudeSessions.migrateSession(conversation.claude_session_id, oldCwd, newCwd);
        db.addMessage(conversationId, {
          role: 'system',
          content: `会话已移动到工作区「${target.name}」，后续消息将在这个工作区的目录里运行。`,
          meta: { moved_to: target.id },
        });
        conversation = db.getConversation(conversationId);
      }
      if (body.bot_id !== undefined) {
        const targetBot = body.bot_id ? db.getBot(String(body.bot_id)) : null;
        if (body.bot_id && !targetBot) return sendJson(res, 400, { error: 'Bot 不存在' });
        if ((conversation.bot_id || null) !== (targetBot ? targetBot.id : null)) {
          db.setConversationBot(conversationId, targetBot ? targetBot.id : null);
          db.addMessage(conversationId, {
            role: 'system',
            content: targetBot
              ? `这个会话已指派给 Bot「${targetBot.name}」，从下一条消息起按它的 SOUL / AGENTS / MEMORY 执行，历史保留。`
              : '这个会话已切回「无 Bot」的直接对话，后续消息不再注入 Bot 指令。',
            meta: { bot_id: targetBot ? targetBot.id : null },
          });
          conversation = db.getConversation(conversationId);
        }
      }
      if (body.title !== undefined) conversation = db.renameConversation(conversationId, body.title);
      if (body.archived !== undefined) conversation = db.archiveConversation(conversationId, Boolean(body.archived));
      return sendJson(res, 200, conversation);
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }
  if (conversationId && method === 'DELETE') {
    if (!requireAuth(req, res)) return;
    const conversation = db.getConversation(conversationId);
    if (!conversation) return sendJson(res, 404, { error: '会话不存在' });
    const active = running.get(conversationId);
    if (active) active.stop();
    db.deleteConversation(conversationId);
    return sendJson(res, 200, { ok: true });
  }
  const messagesMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
  if (messagesMatch && method === 'GET') {
    if (!requireAuth(req, res)) return;
    const id = decodeURIComponent(messagesMatch[1]);
    return sendJson(res, 200, { conversation: db.getConversation(id), data: db.listMessages(id) });
  }

  if (method === 'POST' && pathname === '/api/chat') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    return handleChat(req, res, body);
  }

  if (method === 'POST' && pathname === '/api/chat/stop') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req);
    const active = running.get(String(body.conversation_id || ''));
    if (!active) return sendJson(res, 200, { ok: true, stopped: false });
    active.stop();
    return sendJson(res, 200, { ok: true, stopped: true });
  }

  if (method === 'GET' && pathname === '/api/running') {
    if (!requireAuth(req, res)) return;
    const data = Array.from(running.entries()).map(([conversationId, entry]) => ({
      conversation_id: conversationId,
      started_at: new Date(entry.startedAt).toISOString(),
      elapsed_ms: Date.now() - entry.startedAt,
    }));
    return sendJson(res, 200, { data });
  }

  if (method === 'GET' && (pathname === '/ttyd' || pathname === '/ttyd/')) {
    if (!requireAuth(req, res)) return sendText(res, 401, '请先登录');
    return proxyTtyd(req, res);
  }

  if (method === 'GET' && pathname.startsWith('/ttyd/')) {
    if (!requireAuth(req, res)) return sendText(res, 401, '请先登录');
    return proxyTtyd(req, res);
  }

  if (method === 'GET' && pathname === '/') {
    if (!serveStatic(res, 'index.html')) return sendText(res, 500, '界面文件缺失');
    return;
  }

  if (method === 'GET' && /^\/(app\.js|style\.css|logo\.svg|favicon\.svg)$/.test(pathname)) {
    if (!serveStatic(res, pathname.slice(1))) return sendText(res, 404, 'not found');
    return;
  }

  return sendJson(res, 404, { error: 'not found' });
}

async function main() {
  ensureLayout();
  db.open();
  providers.migrateFromConfig();
  workspaces.ensureDefaultWorkspace();
  detectCapabilities();
  startTtyd();

  const adapter = createAdapter({ getConfig: (model) => providers.resolveForAdapter(model), logger: { error: (...args) => logError('adapter:', ...args) } });
  adapter.listen(ADAPTER_PORT, '127.0.0.1', () => log(`openai adapter listening on 127.0.0.1:${ADAPTER_PORT}`));

  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      logError('request failed:', error);
      if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误' });
      else res.end();
    });
  });
  server.on('upgrade', handleUpgrade);
  server.listen(PORT, '0.0.0.0', () => log(`Claude Code 终端 listening on 0.0.0.0:${PORT}`));

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('shutting down');
    for (const entry of running.values()) { try { entry.stop(); } catch { /* ignore */ } }
    if (ttydChild) { try { ttydChild.kill('SIGTERM'); } catch { /* ignore */ } }
    adapter.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
