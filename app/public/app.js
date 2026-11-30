'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const state = {
  info: null,
  conversations: [],
  currentId: null,
  messages: [],
  models: [],
  model: '',
  effort: 'medium',
  streaming: false,
  streamConvId: null,
  lastUsage: null,
  openTools: new Set(),
  renderQueued: false,
  stopRequested: false,
  workspaces: [],
  bots: [],
  defaultWorkspaceId: '',
  workspaceFilter: 'all',
  sort: 'recent',
  lastWorkspaceId: '',
  botDetail: null,
  botFiles: {},
  botFile: 'SOUL.md',
  botTab: 'chat',
  providers: [],
  providerId: '',
  modelGroups: [],
  archived: [],
  archivedOpen: false,
  running: new Map(),
  unread: new Set(),
  runTimer: null,
  sidebarCollapsed: false,
  moveConvId: null,
  botTemplate: null,
  providerEditing: null,
  modelSearch: '',
};

const EFFORT_LABEL = { low: '低', medium: '中', high: '高', xhigh: '超高', max: '最大' };

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

async function api(path, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  const response = await fetch(path, { credentials: 'same-origin', ...options, headers });
  const type = response.headers.get('content-type') || '';
  let data;
  if (type.includes('application/json')) data = await response.json().catch(() => ({}));
  else data = await response.text();
  if (!response.ok) {
    const message = (data && data.error) || `请求失败（${response.status}）`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

function toast(message, ms = 2200) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.add('hidden'), ms);
}

function showPhase(name) {
  for (const id of ['boot', 'setup', 'login', 'app']) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', id !== name);
  }
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return '昨天';
  return `${date.getMonth() + 1}-${date.getDate()}`;
}

function formatNum(value) {
  const n = Number(value) || 0;
  return n.toLocaleString('zh-CN');
}

/* ---------------- custom selects (no native <select> anywhere) ---------------- */

const selectRegistry = new Map();

function normalizeOptions(options) {
  return (options || []).map((option) => {
    if (typeof option === 'string') return { value: option, label: option };
    return { value: String(option.value), label: option.label || option.value, note: option.note || '', icon: option.icon || '', desc: option.desc || '' };
  });
}

function enhanceSelect(el) {
  if (!el || el.dataset.csReady) return el;
  el.dataset.csReady = '1';
  el.classList.add('cselect');
  el.innerHTML = '<button class="cs-trigger" type="button" aria-haspopup="listbox" aria-expanded="false"><span class="cs-label"></span><i class="caret">▾</i></button><div class="cs-menu" role="listbox"></div>';
  const trigger = el.querySelector('.cs-trigger');
  const menu = el.querySelector('.cs-menu');
  const label = el.querySelector('.cs-label');
  const cs = { el, trigger, menu, label, options: [], value: '', placeholder: el.dataset.placeholder || '请选择' };
  try { cs.options = normalizeOptions(JSON.parse(el.dataset.options || '[]')); } catch { cs.options = []; }
  cs.value = el.dataset.value || '';
  el._cs = cs;
  selectRegistry.set(el.id || (`cs_${selectRegistry.size}`), cs);

  const renderOptions = () => {
    menu.innerHTML = cs.options.length
      ? cs.options.map((option) => `<button type="button" class="cs-option${option.value === cs.value ? ' selected' : ''}" data-value="${escapeAttr(option.value)}" role="option" aria-selected="${option.value === cs.value}">
          <span class="cs-opt-main">${option.icon ? `<span class="cs-opt-icon">${escapeHtml(option.icon)}</span>` : ''}<span class="cs-opt-text"><b>${escapeHtml(option.label)}</b>${option.note ? `<small>${escapeHtml(option.note)}</small>` : ''}</span></span>
          <span class="cs-check">✓</span>
        </button>`).join('')
      : '<div class="cs-empty">暂无可选项</div>';
    const current = cs.options.find((option) => option.value === cs.value);
    label.textContent = current ? current.label : cs.placeholder;
    el.classList.toggle('is-empty', !current);
  };

  const close = () => {
    el.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
  };
  const open = (focus = false) => {
    closeAllSelects(el);
    el.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    const selected = menu.querySelector('.cs-option.selected') || menu.querySelector('.cs-option');
    if (focus && selected) setTimeout(() => selected.focus(), 0);
  };

  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    if (el.classList.contains('open')) close(); else open(false);
  });
  trigger.addEventListener('keydown', (event) => {
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); open(true); }
    else if (event.key === 'Escape') close();
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (el.classList.contains('open')) { const item = menu.querySelector('.cs-option.selected') || menu.querySelector('.cs-option'); item?.click(); } else open(true); }
  });
  menu.addEventListener('click', (event) => {
    const option = event.target.closest('.cs-option');
    if (!option) return;
    event.stopPropagation();
    cs.value = option.dataset.value;
    renderOptions();
    close();
    trigger.focus();
    el.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { value: cs.value } }));
  });
  menu.addEventListener('keydown', (event) => {
    const items = Array.from(menu.querySelectorAll('.cs-option'));
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? Math.min(items.length - 1, index + 1) : Math.max(0, index - 1);
      items[next]?.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      (document.activeElement.closest('.cs-option') || items[index])?.click();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
      trigger.focus();
    } else if (event.key === 'Tab') {
      close();
    }
  });

  cs.render = renderOptions;
  renderOptions();
  return el;
}

function initSelects(root = document) {
  $$('.cselect', root).forEach(enhanceSelect);
}

function closeAllSelects(except = null) {
  for (const cs of selectRegistry.values()) {
    if (cs.el === except) continue;
    cs.el.classList.remove('open');
    cs.trigger.setAttribute('aria-expanded', 'false');
  }
}

function setSelectOptions(target, options, value) {
  const el = typeof target === 'string' ? document.getElementById(target) : target;
  if (!el) return null;
  const cs = enhanceSelect(el)._cs;
  cs.options = normalizeOptions(options);
  if (value !== undefined) cs.value = String(value);
  if (!cs.options.some((option) => option.value === cs.value)) cs.value = cs.options[0]?.value || '';
  cs.render();
  return cs.value;
}

function setSelectValue(target, value) {
  const el = typeof target === 'string' ? document.getElementById(target) : target;
  if (!el) return;
  const cs = enhanceSelect(el)._cs;
  cs.value = String(value == null ? '' : value);
  if (!cs.options.some((option) => option.value === cs.value)) cs.value = cs.options[0]?.value || '';
  cs.render();
}

function selectValue(target) {
  const el = typeof target === 'string' ? document.getElementById(target) : target;
  return el?._cs ? el._cs.value : '';
}

/* ---------------- markdown ---------------- */

const KEYWORDS = {
  js: new Set('const let var function return if else for while class new import export from async await try catch finally throw typeof instanceof of in this null undefined true false switch case break continue default delete void yield static extends super'.split(' ')),
  ts: new Set('const let var function return if else for while class new import export from async await try catch finally throw typeof instanceof of in this null undefined true false interface type enum implements public private protected readonly as extends'.split(' ')),
  py: new Set('def class return if elif else for while import from as try except finally raise with lambda pass break continue and or not in is None True False yield async await global nonlocal assert del print'.split(' ')),
  bash: new Set('if then else elif fi for while do done case esac function echo export local return exit set unset cd sudo docker curl grep sed awk cat mkdir rm cp mv chmod chown'.split(' ')),
  sh: new Set('if then else elif fi for while do done case esac function echo export local return exit set unset cd sudo docker curl grep sed awk cat mkdir rm cp mv chmod chown'.split(' ')),
  json: new Set(['true', 'false', 'null']),
  sql: new Set('select from where insert into values update set delete create table drop alter index join left right inner outer on group by order limit offset and or not null as'.split(' ')),
  go: new Set('package import func var const type struct interface return if else for range switch case break continue defer go map chan nil true false'.split(' ')),
  rust: new Set('fn let mut const struct enum impl trait use mod pub return if else match for while loop in as self Self true false None Some Ok Err'.split(' ')),
  default: new Set('const let var function return if else for while class new true false null undefined import export from async await'.split(' ')),
};

function normalizeLang(lang) {
  const value = String(lang || '').toLowerCase();
  if (['javascript', 'jsx', 'mjs', 'cjs'].includes(value)) return 'js';
  if (['typescript', 'tsx'].includes(value)) return 'ts';
  if (['python', 'py3'].includes(value)) return 'py';
  if (['shell', 'zsh', 'console'].includes(value)) return 'bash';
  return value || 'default';
}

function highlight(code, lang) {
  const keywords = KEYWORDS[normalizeLang(lang)] || KEYWORDS.default;
  const regex = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_$][\w$]*\b)/g;
  let out = '';
  let last = 0;
  let match;
  while ((match = regex.exec(code))) {
    out += escapeHtml(code.slice(last, match.index));
    if (match[1]) out += `<span class="cm">${escapeHtml(match[1])}</span>`;
    else if (match[2]) out += `<span class="st">${escapeHtml(match[2])}</span>`;
    else if (match[3]) out += `<span class="nu">${escapeHtml(match[3])}</span>`;
    else out += keywords.has(match[4]) ? `<span class="kw">${escapeHtml(match[4])}</span>` : escapeHtml(match[4]);
    last = regex.lastIndex;
  }
  out += escapeHtml(code.slice(last));
  return out;
}

function inlineMarkdown(text) {
  const pieces = String(text).split('`');
  return pieces.map((piece, index) => {
    if (index % 2 === 1) return `<code>${escapeHtml(piece)}</code>`;
    let html = escapeHtml(piece);
    html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    html = html.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    return html;
  }).join('');
}

function codeBlock(lang, code) {
  const label = lang || 'text';
  const clean = code.replace(/\n$/, '');
  const long = clean.split('\n').length > 24;
  return `<div class="code-block${long ? ' long' : ''}"><div class="code-head"><span>${escapeHtml(label)}</span><div class="code-tools"><button class="copy" type="button">复制</button>${long ? '<button class="code-toggle" type="button">展开</button>' : ''}</div></div><pre><code>${highlight(clean, lang)}</code></pre></div>`;
}

function renderPlainMarkdown(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let paragraph = [];
  let list = null;
  let quote = [];
  const flushParagraph = () => {
    if (paragraph.length) { out.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`); paragraph = []; }
  };
  const flushList = () => {
    if (list) { out.push(`<${list.type}>${list.items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join('')}</${list.type}>`); list = null; }
  };
  const flushQuote = () => {
    if (quote.length) { out.push(`<blockquote>${quote.map(inlineMarkdown).join('<br>')}</blockquote>`); quote = []; }
  };
  const flushAll = () => { flushParagraph(); flushList(); flushQuote(); };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { flushAll(); continue; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) { flushAll(); out.push(`<h${heading[1].length}>${inlineMarkdown(heading[2])}</h${heading[1].length}>`); continue; }
    if (/^---+$/.test(line.trim())) { flushAll(); out.push('<hr>'); continue; }
    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) { flushParagraph(); flushList(); quote.push(quoteMatch[1]); continue; }
    flushQuote();
    const ul = line.match(/^[-*+]\s+(.*)$/);
    if (ul) { flushParagraph(); if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; } list.items.push(ul[1]); continue; }
    const ol = line.match(/^\d+\.\s+(.*)$/);
    if (ol) { flushParagraph(); if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', items: [] }; } list.items.push(ol[1]); continue; }
    flushList();
    paragraph.push(line);
  }
  flushAll();
  return out.join('');
}

function renderMarkdown(text) {
  const source = String(text || '');
  const regex = /```([A-Za-z0-9_+.#-]*)\n([\s\S]*?)```/g;
  const parts = [];
  let last = 0;
  let match;
  while ((match = regex.exec(source))) {
    if (match.index > last) parts.push({ type: 'text', value: source.slice(last, match.index) });
    parts.push({ type: 'code', lang: match[1], value: match[2] });
    last = regex.lastIndex;
  }
  if (last < source.length) parts.push({ type: 'text', value: source.slice(last) });
  return parts.map((part) => (part.type === 'code' ? codeBlock(part.lang, part.value) : renderPlainMarkdown(part.value))).join('');
}

/* ---------------- messages ---------------- */

function toolHtml(tool) {
  const open = state.openTools.has(tool.id) ? ' open' : '';
  const hasResult = tool.result !== null && tool.result !== undefined;
  const inputText = JSON.stringify(tool.input || {}, null, 2);
  const resultText = hasResult ? String(tool.result || '（空）') : '';
  const snippet = String(tool.input?.command || tool.input?.file_path || tool.input?.path || tool.input?.pattern || tool.input?.query || '').replace(/\s+/g, ' ').slice(0, 80);
  const stateHtml = hasResult
    ? `<span class="t-state${tool.is_error ? ' bad' : ''}">${tool.is_error ? '失败' : '完成'}</span>`
    : '<span class="t-state running"><span class="t-spinner"></span>运行中</span>';
  return `<details class="tool" data-tool-id="${escapeAttr(tool.id || '')}"${open} data-error="${tool.is_error ? 1 : 0}">
    <summary><span class="t-icon">⌘</span><span class="t-name">${escapeHtml(tool.name || 'tool')}</span><span class="t-snippet">${escapeHtml(snippet)}</span>${stateHtml}</summary>
    <div class="tool-body"><div class="t-label">输入</div><pre>${escapeHtml(inputText)}</pre>${hasResult ? `<div class="t-label">结果</div><pre>${escapeHtml(resultText.slice(0, 6000))}</pre>` : ''}</div>
  </details>`;
}

function messageHtml(message) {
  if (message.role === 'system') {
    return `<div class="msg system"><div class="system-note">${escapeHtml(message.content)}</div></div>`;
  }
  const role = message.role === 'user' ? 'user' : 'assistant';
  const metaBits = [];
  if (role === 'assistant') metaBits.push('<span>Claude</span>');
  else metaBits.push('<span>你</span>');
  if (message.model) metaBits.push(`<span class="meta-model">${escapeHtml(message.model)}</span>`);
  if (message.effort) metaBits.push(`<span>思考 ${escapeHtml(EFFORT_LABEL[message.effort] || message.effort)}</span>`);
  metaBits.push(`<span>${escapeHtml(formatTime(message.created_at))}</span>`);
  if (message.meta && message.meta.stopped) metaBits.push('<span style="color:var(--red)">已停止</span>');
  if (message.usage && message.usage.used) metaBits.push(`<span>${formatNum(message.usage.used)} tok</span>`);

  let body;
  if (role === 'user') {
    body = `<div class="bubble">${renderMarkdown(message.content)}</div>`;
  } else {
    const tools = Array.isArray(message.tools) && message.tools.length
      ? `<div class="tool-group">${message.tools.map(toolHtml).join('')}</div>` : '';
    const notices = Array.isArray(message.notices) && message.notices.length
      ? `<div class="msg-meta">${message.notices.map((n) => `<span>${escapeHtml(n)}</span>`).join('')}</div>` : '';
    const content = message.content ? `<div class="bubble">${renderMarkdown(message.content)}</div>` : (message.streaming ? '<div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div>' : '<div class="bubble"><p>（没有返回内容）</p></div>');
    body = `${notices}${tools}${content}${message.error ? `<div class="msg-error">${escapeHtml(message.error)}</div>` : ''}`;
  }
  const avatar = role === 'assistant' ? '<img class="avatar" src="/logo.svg" alt="">' : '';
  return `<div class="msg ${role}${message.streaming ? ' streaming' : ''}" data-mid="${escapeAttr(message.id || '')}">${body}<div class="msg-meta">${avatar}${metaBits.join('')}</div></div>`;
}

function renderMessages() {
  const container = $('#messages');
  if (!state.messages.length) {
    container.innerHTML = '';
    $('#empty-state').classList.remove('hidden');
    return;
  }
  $('#empty-state').classList.add('hidden');
  const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 160;
  container.innerHTML = `<div class="messages-inner">${state.messages.map(messageHtml).join('')}</div>`;
  if (nearBottom || state.streaming) scrollBottom();
}

function scheduleRender() {
  if (state.renderQueued) return;
  state.renderQueued = true;
  setTimeout(() => {
    state.renderQueued = false;
    renderMessages();
  }, 60);
}

function scrollBottom(force = false) {
  const container = $('#messages');
  if (force) container.scrollTop = container.scrollHeight;
  else container.scrollTop = container.scrollHeight;
}

/* ---------------- context bar ---------------- */

function updateContext(usage) {
  const bar = $('#ctxbar');
  const fill = $('#ctxbar-fill');
  const text = $('#ctxbar-text');
  state.lastUsage = usage || null;
  if (!usage) {
    fill.style.width = '0%';
    text.textContent = '上下文 —';
    bar.classList.remove('warn');
    bar.classList.remove('danger');
    return;
  }
  const used = Number(usage.used) || 0;
  const limit = Number(usage.limit) || state.info?.context_limit || 200000;
  const pct = Math.min(100, (used / limit) * 100);
  fill.style.width = `${pct}%`;
  text.textContent = `上下文 ${formatNum(used)} / ${formatNum(limit)} tokens · ${pct.toFixed(1)}%`;
  bar.classList.toggle('warn', pct >= 70 && pct < 90);
  bar.classList.toggle('danger', pct >= 90);
  if (pct >= 90) text.textContent += ' · 接近上限';
}

/* ---------------- conversations ---------------- */

function conversationById(id) {
  return state.conversations.find((item) => item.id === id) || null;
}

function mergeConversation(conversation) {
  if (!conversation) return;
  const index = state.conversations.findIndex((item) => item.id === conversation.id);
  if (index >= 0) state.conversations[index] = { ...state.conversations[index], ...conversation };
  else state.conversations.unshift(conversation);
  if (state.sort === 'created') {
    state.conversations.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  } else if (state.sort === 'group') {
    state.conversations.sort((a, b) => String(a.workspace_name || '').localeCompare(String(b.workspace_name || '')) || String(b.updated_at).localeCompare(String(a.updated_at)));
  } else {
    state.conversations.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function convItemHtml(conversation, options = {}) {
  const archived = Boolean(options.archived);
  const running = state.running.has(conversation.id);
  const entry = state.running.get(conversation.id);
  const unread = state.unread.has(conversation.id) && conversation.id !== state.currentId;
  const elapsed = entry ? formatElapsed(Date.now() - new Date(entry.started_at).getTime()) : '';
  return `
    <div class="conv-item${conversation.id === state.currentId ? ' active' : ''}${running ? ' is-running' : ''}${archived ? ' archived-item' : ''}" data-id="${escapeAttr(conversation.id)}">
      <div class="conv-title-row">
        ${running ? '<span class="run-pulse mini" title="执行中"></span>' : ''}${unread ? '<span class="unread-dot" title="未查看的新回复"></span>' : ''}
        <div class="conv-title">${escapeHtml(conversation.title || '新对话')}</div>
        <div class="conv-time">${escapeHtml(formatTime(conversation.updated_at))}</div>
        ${archived ? '' : '<button class="conv-menu-btn" type="button" data-conv-menu title="更多">⋯</button>'}
      </div>
      <div class="conv-summary">${escapeHtml(conversation.last_summary || '（暂无消息）')}</div>
      <div class="conv-meta"><span class="conv-ws">${escapeHtml(conversation.workspace_name || '默认工作区')}</span><span>${escapeHtml(conversation.last_model || '—')}</span><span>${conversation.message_count || 0} 条</span>${conversation.bot_name ? `<span class="conv-bot">Bot ${escapeHtml(conversation.bot_name)}</span>` : ''}</div>
      <div class="conv-running${running ? '' : ' hidden'}" data-run-timer="${escapeAttr(conversation.id)}">执行中 ${elapsed}</div>
      ${archived
        ? '<div class="conv-actions archived-actions"><button type="button" data-action="restore">恢复</button><button type="button" data-action="destroy" class="danger-text">彻底删除</button></div>'
        : '<div class="conv-menu hidden" data-conv-menu-panel><button type="button" data-action="archive">归档</button><button type="button" data-action="rename">重命名</button><button type="button" data-action="move">移动到工作区</button></div>'}
    </div>`;
}

function dateBucket(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'earlier';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? 'yesterday' : 'earlier';
}

function renderConversations() {
  const list = $('#conv-list');
  if (!state.conversations.length) {
    list.innerHTML = '<div class="empty-list">还没有会话，点「新对话」开始。</div>';
    return;
  }
  if (state.sort === 'group') {
    const groups = new Map();
    for (const conversation of state.conversations) {
      const key = conversation.workspace_id || 'all';
      if (!groups.has(key)) groups.set(key, { name: conversation.workspace_name || '默认工作区', items: [] });
      groups.get(key).items.push(conversation);
    }
    list.innerHTML = Array.from(groups.values()).map((group) => `
      <div class="conv-group-head"><span>${escapeHtml(group.name)}</span><span>${group.items.length}</span></div>
      ${group.items.map(convItemHtml).join('')}`).join('');
    return;
  }
  if (state.sort === 'recent') {
    const buckets = [
      { key: 'today', label: '今天', items: [] },
      { key: 'yesterday', label: '昨天', items: [] },
      { key: 'earlier', label: '更早', items: [] },
    ];
    for (const conversation of state.conversations) {
      const bucket = buckets.find((item) => item.key === dateBucket(conversation.updated_at)) || buckets[2];
      bucket.items.push(conversation);
    }
    list.innerHTML = buckets.filter((bucket) => bucket.items.length).map((bucket) => `
      <div class="conv-group-head"><span>${bucket.label}</span><span>${bucket.items.length}</span></div>
      ${bucket.items.map(convItemHtml).join('')}`).join('');
    return;
  }
  list.innerHTML = state.conversations.map(convItemHtml).join('');
}

async function loadConversations() {
  const params = new URLSearchParams({ sort: state.sort });
  if (state.workspaceFilter !== 'all') params.set('workspace_id', state.workspaceFilter);
  const result = await api('/api/conversations?' + params.toString());
  state.conversations = result.data || [];
  renderConversations();
  updateRunningUI();
}

function renderArchived() {
  const list = $('#archived-list');
  if (!list) return;
  $('#archive-count').textContent = String(state.archived.length);
  list.classList.toggle('hidden', !state.archivedOpen);
  $('#archive-toggle').setAttribute('aria-expanded', String(state.archivedOpen));
  $('#archive-toggle').classList.toggle('open', state.archivedOpen);
  if (!state.archived.length) {
    list.innerHTML = '<div class="empty-list">没有已归档的会话。</div>';
    return;
  }
  list.innerHTML = state.archived.map((conversation) => convItemHtml(conversation, { archived: true })).join('');
}

async function loadArchived() {
  try {
    const result = await api('/api/conversations?archived=1&sort=recent');
    state.archived = result.data || [];
    renderArchived();
  } catch { /* keep previous list */ }
}

function updateRunningUI() {
  for (const item of $$('.conv-item')) {
    const id = item.dataset.id;
    const entry = state.running.get(id);
    item.classList.toggle('is-running', Boolean(entry));
    const timer = item.querySelector('[data-run-timer]');
    if (timer) {
      timer.classList.toggle('hidden', !entry);
      if (entry) timer.textContent = `执行中 ${formatElapsed(Date.now() - new Date(entry.started_at).getTime())}`;
    }
  }
  const current = state.running.get(state.currentId);
  const banner = $('#run-banner');
  if (banner) {
    banner.classList.toggle('hidden', !current);
    if (current) $('#run-timer').textContent = formatElapsed(Date.now() - new Date(current.started_at).getTime());
  }
}

async function pollRunning() {
  try {
    const result = await api('/api/running');
    // The NAS and the browser clock can differ, so anchor the server's
    // elapsed_ms to the local clock instead of trusting started_at directly.
    const next = new Map((result.data || []).map((entry) => {
      const previous = state.running.get(entry.conversation_id);
      const startedAt = previous?.started_at
        || new Date(Date.now() - (Number(entry.elapsed_ms) || 0)).toISOString();
      return [entry.conversation_id, { ...entry, started_at: startedAt }];
    }));
    let changed = next.size !== state.running.size;
    for (const id of next.keys()) if (!state.running.has(id)) changed = true;
    for (const id of state.running.keys()) {
      if (!next.has(id) && id !== state.currentId) state.unread.add(id);
    }
    state.running = next;
    if (changed) renderConversations();
    updateRunningUI();
  } catch { /* offline poll is harmless */ }
}

function archiveConversation(id) {
  return api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) })
    .then(async () => {
      state.conversations = state.conversations.filter((item) => item.id !== id);
      state.unread.delete(id);
      if (state.currentId === id) {
        const next = state.conversations[0];
        state.currentId = next ? next.id : null;
        if (next) await selectConversation(next.id, { force: true });
        else { state.messages = []; renderMessages(); updateHeader(); updateContext(null); }
      }
      renderConversations();
      await loadArchived();
      await loadWorkspaces().catch(() => {});
      toast('已归档，可在「已归档」里恢复');
    })
    .catch((error) => toast(error.message));
}

async function restoreConversation(id) {
  try {
    await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ archived: false }) });
    await loadArchived();
    await loadConversations();
    await loadWorkspaces().catch(() => {});
    toast('已恢复到历史记录');
  } catch (error) { toast(error.message); }
}

async function destroyConversation(id) {
  const conversation = state.archived.find((item) => item.id === id);
  if (!conversation) return;
  if (!confirm(`彻底删除会话「${conversation.title || '新对话'}」？\n\n对话历史会永久删除，无法恢复。`)) return;
  if (!confirm('再确认一次：这一步不可撤销。确定彻底删除？')) return;
  try {
    await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.archived = state.archived.filter((item) => item.id !== id);
    renderArchived();
    await loadWorkspaces().catch(() => {});
    toast('已彻底删除');
  } catch (error) { toast(error.message); }
}

function openMoveModal(id) {
  state.moveConvId = id;
  setSelectOptions('move-workspace', state.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name, note: workspace.slug })), state.workspaces.find((workspace) => workspace.id === conversationById(id)?.workspace_id)?.id);
  openModal('move-modal');
}

async function confirmMove() {
  const id = state.moveConvId;
  const workspaceId = selectValue('move-workspace');
  if (!id || !workspaceId) return;
  try {
    await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ workspace_id: workspaceId }) });
    closeModal('move-modal');
    state.moveConvId = null;
    toast(`已移动到「${workspaceById(workspaceId)?.name || '工作区'}」，历史保留`);
    await loadConversations();
    await loadWorkspaces().catch(() => {});
    await refreshBotIfOpen();
  } catch (error) { toast(error.message); }
}

function safeColor(value) {
  return /^#[0-9a-fA-F]{3,8}$/.test(String(value || '')) ? value : '#d97757';
}

function updateHeader() {
  const conversation = conversationById(state.currentId);
  $('#conv-title').textContent = conversation ? conversation.title : '新对话';
  const effort = EFFORT_LABEL[state.effort] || state.effort;
  const workspaceName = conversation?.workspace_name || state.workspaces.find((item) => item.id === conversation?.workspace_id)?.name || '默认工作区';
  const bits = [workspaceName];
  if (state.model) bits.push(state.model, `思考 ${effort}`);
  if (conversation?.bot_name) bits.push(`Bot ${conversation.bot_name}`);
  $('#conv-sub').textContent = bits.join(' · ');
  $('#model-pill').textContent = state.model || '未选择模型';
  $('#model-pill').title = state.model || '';
  const pill = $('#bot-pill');
  if (conversation && conversation.bot_id) {
    pill.classList.add('has-bot');
    pill.innerHTML = `<i style="background:${escapeAttr(safeColor(conversation.bot_color))}"></i>${escapeHtml(conversation.bot_name || 'Bot')}`;
  } else {
    pill.classList.remove('has-bot');
    pill.innerHTML = '<i></i>无 Bot';
  }
}

async function selectConversation(id, { force = false } = {}) {
  if (!id) return;
  if (state.streaming && !force) { toast('请先停止当前回复，或等它完成'); return; }
  state.currentId = id;
  try { localStorage.setItem('cc_current', id); } catch { /* ignore */ }
  const conversation = conversationById(id);
  if (conversation) {
    state.model = conversation.last_model || state.model;
    state.providerId = conversation.provider_id || state.providerId;
    state.effort = conversation.last_effort || 'medium';
    state.lastUsage = conversation.last_usage || null;
    if (conversation.workspace_id) {
      state.lastWorkspaceId = conversation.workspace_id;
      try { localStorage.setItem('cc_last_workspace', conversation.workspace_id); } catch { /* ignore */ }
    }
  }
  syncEffortLabel();
  renderModelPanel();
  state.unread.delete(id);
  renderConversations();
  updateHeader();
  updateContext(state.lastUsage);
  closeSidebar();
  try {
    const result = await api(`/api/conversations/${encodeURIComponent(id)}/messages`);
    if (result.conversation) mergeConversation(result.conversation);
    state.messages = (result.data || []).map((message) => ({ ...message, notices: [] }));
    if (!state.lastUsage) {
      const last = [...state.messages].reverse().find((message) => message.usage);
      if (last) updateContext(last.usage);
    }
    renderMessages();
    scrollBottom(true);
  } catch (error) {
    if (error.status === 401) return boot();
    toast(error.message);
  }
}

async function newConversation(options = {}) {
  if (state.streaming) { toast('请先停止当前回复'); return null; }
  try {
    const workspaceId = options.workspaceId
      || (state.workspaceFilter !== 'all' ? state.workspaceFilter : '')
      || state.lastWorkspaceId
      || state.defaultWorkspaceId;
    const payload = { workspace_id: workspaceId };
    if (options.botId) payload.bot_id = options.botId;
    const conversation = await api('/api/conversations', { method: 'POST', body: JSON.stringify(payload) });
    state.currentId = conversation.id;
    state.messages = [];
    state.lastUsage = null;
    state.model = conversation.last_model || state.info?.config?.model || state.model;
    state.providerId = conversation.provider_id || state.providerId;
    state.effort = conversation.last_effort || 'medium';
    state.lastWorkspaceId = conversation.workspace_id || workspaceId;
    try { localStorage.setItem('cc_last_workspace', state.lastWorkspaceId); } catch { /* ignore */ }
    syncEffortLabel();
    renderModelPanel();
    await loadConversations();
    await loadWorkspaces();
    updateHeader();
    updateContext(null);
    renderMessages();
    closeSidebar();
    $('#input').focus();
    return conversation;
  } catch (error) {
    if (error.status === 401) return boot();
    toast(error.message);
    return null;
  }
}

async function renameConversation(id, title) {
  try {
    const updated = await api(`/api/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify({ title }),
    });
    mergeConversation(updated);
    renderConversations();
    if (id === state.currentId) updateHeader();
    toast('已重命名');
  } catch (error) { toast(error.message); }
}

async function deleteConversation(id) {
  if (!confirm('删除这个会话？对话历史会一起删除。')) return;
  try {
    await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.conversations = state.conversations.filter((item) => item.id !== id);
    if (state.currentId === id) {
      state.currentId = state.conversations[0]?.id || null;
      state.messages = [];
      if (state.currentId) await selectConversation(state.currentId, { force: true });
      else { renderMessages(); updateHeader(); updateContext(null); }
    }
    renderConversations();
    await loadWorkspaces().catch(() => {});
    toast('已删除');
  } catch (error) { toast(error.message); }
}

/* ---------------- models ---------------- */

function providerById(id) {
  return state.providers.find((provider) => provider.id === id) || null;
}

function statusDot(status) {
  const kind = status === 'ok' ? 'ok' : status === 'error' ? 'error' : 'unknown';
  return `<span class="prov-status ${kind}" title="${kind === 'ok' ? '已连接' : kind === 'error' ? '未连接' : '未测试'}"></span>`;
}

function renderModelPanel() {
  const groups = state.modelGroups.length
    ? state.modelGroups
    : state.providers.filter((provider) => provider.enabled).map((provider) => ({ id: provider.id, name: provider.name, status: provider.status, models: provider.models.map((model) => ({ id: model.id, context: model.context })) }));
  const filter = state.modelSearch.trim().toLowerCase();
  const container = $('#model-groups');
  if (!container) return;
  const html = groups.map((group) => {
    const models = group.models.filter((model) => !filter || String(model.id).toLowerCase().includes(filter));
    if (!models.length) return '';
    return `<div class="model-group">
      <div class="model-group-head">${statusDot(group.status)}<span>${escapeHtml(group.name)}</span><small>${group.models.length} 个模型</small></div>
      ${models.map((model) => `<button type="button" class="model-option${model.id === state.model ? ' selected' : ''}" data-model="${escapeAttr(model.id)}" data-provider="${escapeAttr(group.id)}" role="option" aria-selected="${model.id === state.model}">
        <span class="model-option-main"><b>${escapeHtml(model.id)}</b>${model.context ? `<small>${formatNum(model.context)} 上下文</small>` : ''}</span><span class="cs-check">✓</span>
      </button>`).join('')}
    </div>`;
  }).join('');
  container.innerHTML = html || `<div class="model-empty">${filter ? '没有匹配的模型' : '还没有配置模型，点下面「配置自定义模型…」添加'}</div>`;
  $('#model-label').textContent = state.model || '未配置';
  const datalist = $('#model-datalist');
  if (datalist) datalist.innerHTML = state.models.map((model) => `<option value="${escapeAttr(model)}"></option>`).join('');
}

function selectModel(model, providerId) {
  if (!model) return;
  state.model = model;
  state.providerId = providerId || providerById(providerId)?.id || '';
  renderModelPanel();
  updateHeader();
  $('#composer-hint').textContent = '模型已切换，从下一条消息生效';
}

function setEffort(value) {
  state.effort = EFFORT_LABEL[value] ? value : 'medium';
  syncEffortLabel();
  updateHeader();
  $('#composer-hint').textContent = '思考强度已切换，从下一条消息生效';
}

const EFFORT_OPTIONS = [
  { value: 'low', label: '低', note: 'low · 最快' },
  { value: 'medium', label: '中', note: 'medium · 默认' },
  { value: 'high', label: '高', note: 'high' },
  { value: 'xhigh', label: '超高', note: 'xhigh' },
  { value: 'max', label: '最大', note: 'max · 最慢' },
];

function renderEffortMenu() {
  const menu = $('#effort-menu');
  if (!menu) return;
  menu.innerHTML = EFFORT_OPTIONS.map((option) => `<button type="button" class="cs-option${option.value === state.effort ? ' selected' : ''}" data-value="${option.value}" role="option" aria-selected="${option.value === state.effort}">
    <span class="cs-opt-main"><span class="cs-opt-text"><b>${option.label}</b><small>${option.note}</small></span></span><span class="cs-check">✓</span>
  </button>`).join('');
  $('#effort-label').textContent = EFFORT_LABEL[state.effort] || state.effort;
}

function syncEffortLabel() {
  renderEffortMenu();
}

async function loadModels() {
  try {
    const result = await api('/api/models');
    state.models = result.data || [];
    state.modelGroups = result.groups || [];
  } catch {
    state.models = state.info?.config?.model ? [state.info.config.model] : [];
    state.modelGroups = [];
  }
  if (!state.model) state.model = state.info?.config?.model || state.models[0] || '';
  if (!state.providerId) {
    const group = state.modelGroups.find((item) => item.models.some((model) => model.id === state.model));
    state.providerId = group?.id || '';
  }
  renderModelPanel();
  renderEffortMenu();
}

/* ---------------- chat ---------------- */

function setStreaming(value) {
  state.streaming = value;
  $('#messages').classList.toggle('streaming', value);
  $('#send-btn').classList.toggle('hidden', value);
  $('#stop-btn').classList.toggle('hidden', !value);
  $('#send-btn').disabled = value;
  if (value) { $('#stop-btn').textContent = '停止'; state.stopRequested = false; }
}

function handleStreamEvent(event, assistant) {
  switch (event.t) {
    case 'conversation':
      mergeConversation(event.conversation);
      renderConversations();
      if (event.conversation?.id === state.currentId) updateHeader();
      break;
    case 'user':
      if (event.message?.id) {
        const local = state.messages.find((message) => message.role === 'user' && message.id === 'local_u');
        if (local) local.id = event.message.id;
      }
      break;
    case 'session':
      break;
    case 'init':
      if (event.model) assistant.model = event.model;
      break;
    case 'text':
      assistant.content += event.v || '';
      if (state.currentId === state.streamConvId) scheduleRender();
      break;
    case 'tool_start':
      assistant.tools.push({ id: event.id, name: event.name, input: event.input || {}, result: null, is_error: false });
      if (state.currentId === state.streamConvId) scheduleRender();
      break;
    case 'tool_delta':
      break;
    case 'tool_end': {
      const tool = assistant.tools.find((item) => item.id === event.id);
      if (tool) tool.input = event.input || tool.input;
      if (state.currentId === state.streamConvId) scheduleRender();
      break;
    }
    case 'tool_result': {
      const tool = assistant.tools.find((item) => item.id === event.id);
      if (tool) { tool.result = event.content; tool.is_error = Boolean(event.is_error); }
      if (state.currentId === state.streamConvId) scheduleRender();
      break;
    }
    case 'usage':
      assistant.usage = { used: event.used, limit: event.limit, input_tokens: event.input_tokens, output_tokens: event.output_tokens, cost_usd: event.cost_usd };
      updateContext(assistant.usage);
      break;
    case 'notice':
      assistant.notices = assistant.notices || [];
      assistant.notices.push(event.message);
      if (state.currentId === state.streamConvId) scheduleRender();
      break;
    case 'saved':
      if (event.message) Object.assign(assistant, event.message, { notices: assistant.notices, streaming: false });
      mergeConversation(event.conversation);
      if (event.message?.usage) updateContext(event.message.usage);
      renderConversations();
      if (event.conversation?.id === state.currentId) updateHeader();
      if (state.currentId === state.streamConvId) scheduleRender();
      break;
    case 'done':
      assistant.streaming = false;
      if (event.stopped) assistant.meta = { ...(assistant.meta || {}), stopped: true };
      if (event.error) assistant.error = event.error;
      if (state.currentId === state.streamConvId) scheduleRender();
      break;
    case 'error':
      assistant.error = event.message || '生成失败';
      assistant.streaming = false;
      if (state.currentId === state.streamConvId) scheduleRender();
      break;
    default:
      break;
  }
}

async function sendMessage() {
  if (state.streaming) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text) return;
  if (!state.currentId) {
    const conversation = await newConversation();
    if (!conversation) return;
  }
  const conversationId = state.currentId;
  const model = state.model;
  const effort = state.effort;
  state.model = model;
  state.effort = effort;
  input.value = '';
  input.style.height = 'auto';

  const userMessage = { id: 'local_u', role: 'user', content: text, model, effort, created_at: new Date().toISOString(), tools: [], notices: [] };
  const assistant = { id: 'local_a', role: 'assistant', content: '', model, effort, tools: [], notices: [], usage: null, created_at: new Date().toISOString(), streaming: true };
  state.messages.push(userMessage, assistant);
  state.streamConvId = conversationId;
  state.running.set(conversationId, { started_at: new Date().toISOString() });
  setStreaming(true);
  updateRunningUI();
  renderConversations();
  updateHeader();
  renderMessages();
  scrollBottom(true);

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_id: conversationId, message: text, model, effort, provider_id: state.providerId || undefined }),
    });
    if (response.status === 401) { setStreaming(false); return boot(); }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `发送失败（${response.status}）`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        handleStreamEvent(event, assistant);
      }
    }
    if (buffer.trim()) {
      try { handleStreamEvent(JSON.parse(buffer.trim()), assistant); } catch { /* ignore */ }
    }
  } catch (error) {
    assistant.error = error.message;
    assistant.streaming = false;
    if (state.currentId === conversationId) scheduleRender();
  } finally {
    assistant.streaming = false;
    setStreaming(false);
    state.streamConvId = null;
    state.running.delete(conversationId);
    updateRunningUI();
    await loadConversations().catch(() => {});
    await loadWorkspaces().catch(() => {});
    if (state.currentId === conversationId) {
      updateHeader();
      scheduleRender();
    }
  }
}

async function stopGeneration() {
  if (!state.streaming || !state.streamConvId) return;
  state.stopRequested = true;
  $('#stop-btn').textContent = '停止中…';
  try { await api('/api/chat/stop', { method: 'POST', body: JSON.stringify({ conversation_id: state.streamConvId }) }); }
  catch (error) { toast(error.message); }
}

/* ---------------- sidebar / modals ---------------- */

function openSidebar() { $('#sidebar').classList.add('open'); $('#overlay').classList.add('show'); }
function closeSidebar() { $('#sidebar').classList.remove('open'); $('#overlay').classList.remove('show'); }

function applySidebarCollapse() {
  document.body.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  const button = $('#collapse-sidebar');
  if (button) {
    button.textContent = state.sidebarCollapsed ? '»' : '«';
    button.title = state.sidebarCollapsed ? '展开侧栏' : '收起侧栏';
  }
}

function toggleSidebarCollapse() {
  if (window.innerWidth <= 900) {
    if ($('#sidebar').classList.contains('open')) closeSidebar(); else openSidebar();
    return;
  }
  state.sidebarCollapsed = !state.sidebarCollapsed;
  try { localStorage.setItem('cc_sidebar_collapsed', state.sidebarCollapsed ? '1' : '0'); } catch { /* ignore */ }
  applySidebarCollapse();
}

function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) {
  const modal = document.getElementById(id);
  modal.classList.add('hidden');
  if (id === 'terminal-modal') $('#terminal-frame').src = 'about:blank';
}

const PROVIDER_TYPES = [
  { value: 'anthropic', label: 'Anthropic 兼容', note: '/v1/messages' },
  { value: 'openai', label: 'OpenAI 兼容', note: '/v1/chat/completions' },
  { value: 'custom', label: '自定义', note: '先试 Anthropic，再试 OpenAI' },
];

function providerTypeLabel(type) {
  return PROVIDER_TYPES.find((item) => item.value === type)?.label || type;
}

async function loadProviders() {
  try {
    const result = await api('/api/providers');
    state.providers = result.data || [];
  } catch (error) {
    if (error.status === 401) { boot(); return; }
    throw error;
  }
}

function renderProviderList() {
  const list = $('#provider-list');
  if (!list) return;
  if (!state.providers.length) {
    list.innerHTML = '<div class="empty-list">还没有供给方，点「新增供给方」添加你的模型。</div>';
    return;
  }
  list.innerHTML = state.providers.map((provider) => `
    <div class="provider-card" data-provider="${escapeAttr(provider.id)}">
      <div class="provider-card-head">
        ${statusDot(provider.status)}
        <b>${escapeHtml(provider.name)}</b>
        ${provider.is_default ? '<span class="badge">默认</span>' : ''}
        <span class="provider-type">${escapeHtml(providerTypeLabel(provider.type))}</span>
        <button type="button" class="switch${provider.enabled ? ' on' : ''}" data-provider-toggle title="${provider.enabled ? '已启用' : '已停用'}" aria-pressed="${provider.enabled}"><i></i></button>
      </div>
      <div class="provider-url">${escapeHtml(provider.base_url)}</div>
      <div class="provider-meta">
        <span>${provider.model_count} 个模型</span>
        <span>${escapeHtml(provider.key_masked || '未保存 Key')}</span>
        <span>${provider.status === 'ok' ? '已连接' : provider.status === 'error' ? '未连接' : '未测试'}</span>
      </div>
      <div class="provider-models">${provider.models.map((model) => `<span class="model-chip">${escapeHtml(model.id)}</span>`).join('')}</div>
      <div class="provider-actions">
        <button type="button" class="ghost small" data-provider-action="test">测试连接</button>
        <button type="button" class="ghost small" data-provider-action="edit">编辑</button>
        ${provider.is_default ? '' : `<button type="button" class="ghost small" data-provider-action="default">设为默认</button>`}
        <button type="button" class="ghost small danger-text" data-provider-action="delete">删除</button>
      </div>
    </div>`).join('');
}

async function openSettings() {
  closeSidebar();
  try {
    await loadProviders();
    if (!state.info) state.info = await api('/api/state');
    const passwordEl = $('#settings-password');
    const password = state.info?.terminal_password || '';
    passwordEl.textContent = password ? '••••••••' : '—';
    passwordEl.dataset.copy = password;
    renderProviderList();
    openModal('models-modal');
  } catch (error) {
    toast(error.message);
  }
}

function openProviderModal(id = null) {
  const provider = id ? providerById(id) : null;
  state.providerEditing = provider;
  const form = $('#provider-form');
  form.reset();
  form.elements.id.value = provider?.id || '';
  form.elements.name.value = provider?.name || '';
  form.elements.base_url.value = provider?.base_url || '';
  form.elements.api_key.value = '';
  form.elements.api_key.placeholder = provider?.key_masked ? `已保存 ${provider.key_masked}，留空保持不变` : 'sk-...';
  form.elements.models.value = provider ? provider.models.map((model) => model.id).join('\n') : '';
  setSelectOptions('provider-type', PROVIDER_TYPES, provider?.type || 'anthropic');
  $('#provider-modal-title').textContent = provider ? '编辑供给方' : '新增供给方';
  $('#provider-test-result').textContent = '';
  $('#provider-error').textContent = '';
  $('#provider-submit').disabled = false;
  openModal('provider-modal');
  setTimeout(() => form.elements.name.focus(), 30);
}

function providerFormBody() {
  const form = $('#provider-form');
  return {
    id: form.elements.id.value || undefined,
    name: form.elements.name.value.trim(),
    type: selectValue('provider-type') || 'anthropic',
    base_url: form.elements.base_url.value.trim(),
    api_key: form.elements.api_key.value.trim(),
    models: form.elements.models.value.split('\n').map((line) => line.trim()).filter(Boolean).map((model) => {
      const [name, context] = model.split(/[,，\s]+/);
      return { id: name, context: Number(context) || 0 };
    }),
  };
}

async function submitProvider(event) {
  event.preventDefault();
  const body = providerFormBody();
  const button = $('#provider-submit');
  button.disabled = true;
  $('#provider-error').textContent = '';
  try {
    if (body.id) await api(`/api/providers/${encodeURIComponent(body.id)}`, { method: 'PATCH', body: JSON.stringify(body) });
    else await api('/api/providers', { method: 'POST', body: JSON.stringify(body) });
    closeModal('provider-modal');
    await loadProviders();
    renderProviderList();
    await loadModels();
    state.info = await api('/api/state');
    toast('供给方已保存');
  } catch (error) {
    $('#provider-error').textContent = error.message;
    button.disabled = false;
  }
}

async function testProviderForm() {
  const body = providerFormBody();
  const result = $('#provider-test-result');
  result.textContent = '正在测试连接…';
  result.className = 'hint';
  try {
    const response = await api('/api/providers/test', { method: 'POST', body: JSON.stringify(body) });
    result.textContent = response.ok ? '连接成功 ✓' : `失败：${response.detail || response.status || '未知错误'}`;
    result.className = response.ok ? 'hint ok-text' : 'hint danger-text';
  } catch (error) {
    result.textContent = error.message;
    result.className = 'hint danger-text';
  }
}

async function providerAction(action, id) {
  const provider = providerById(id);
  if (!provider) return;
  if (action === 'edit') { openProviderModal(id); return; }
  if (action === 'default') {
    try {
      await api(`/api/providers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ is_default: true }) });
      await loadProviders();
      renderProviderList();
      await loadModels();
      toast('已设为默认供给方');
    } catch (error) { toast(error.message); }
    return;
  }
  if (action === 'test') {
    toast('正在测试连接…');
    try {
      const result = await api(`/api/providers/${encodeURIComponent(id)}/test`, { method: 'POST' });
      toast(result.ok ? '连接成功' : `连接失败：${result.detail || result.status || ''}`, 3200);
      await loadProviders();
      renderProviderList();
    } catch (error) { toast(error.message); }
    return;
  }
  if (action === 'delete') {
    if (!confirm(`删除供给方「${provider.name}」？\n\n使用该模型的会话将回落到默认供给方。`)) return;
    try {
      await api(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await loadProviders();
      renderProviderList();
      await loadModels();
      toast('供给方已删除');
    } catch (error) { toast(error.message); }
  }
}

function openTerminal() {
  $('#terminal-frame').src = '/ttyd/';
  openModal('terminal-modal');
}

/* ---------------- boot ---------------- */

function workspaceById(id) {
  return state.workspaces.find((item) => item.id === id) || null;
}

function botById(id) {
  return state.bots.find((item) => item.id === id) || null;
}

function persistWorkspaceFilter() {
  try { localStorage.setItem('cc_workspace', state.workspaceFilter); } catch { /* ignore */ }
}

function persistSort() {
  try { localStorage.setItem('cc_sort', state.sort); } catch { /* ignore */ }
}

function renderWorkspaces() {
  const list = $('#workspace-list');
  if (!list) return;
  const total = state.workspaces.reduce((sum, workspace) => sum + (workspace.conversation_count || 0), 0);
  const items = [`<div class="workspace-item${state.workspaceFilter === 'all' ? ' active' : ''}" data-ws="all"><span class="ws-icon">⌂</span><span class="ws-name">全部工作区</span><span class="ws-count">${total}</span></div>`];
  for (const workspace of state.workspaces) {
    const active = workspace.id === state.workspaceFilter;
    const isDefault = workspace.id === state.defaultWorkspaceId;
    items.push(`<div class="workspace-item${active ? ' active' : ''}" data-ws="${escapeAttr(workspace.id)}">
      <span class="ws-icon">▢</span><span class="ws-name" title="${escapeAttr(workspace.path || workspace.name)}">${escapeHtml(workspace.name)}</span><span class="ws-count">${workspace.conversation_count || 0}</span>
      <div class="ws-actions"><button type="button" data-ws-action="rename" title="重命名">✎</button>${isDefault ? '' : '<button type="button" data-ws-action="delete" title="删除">🗑</button>'}</div>
    </div>`);
  }
  list.innerHTML = items.join('');
}

function renderBots() {
  const list = $('#bot-list');
  if (!list) return;
  if (!state.bots.length) {
    list.innerHTML = '<div class="empty-list">还没有 Bot，点 ＋ 新建。</div>';
    return;
  }
  const activeId = !$('#bot-modal').classList.contains('hidden') && state.botDetail ? state.botDetail.bot.id : null;
  list.innerHTML = state.bots.map((bot) => `<div class="bot-item${bot.id === activeId ? ' active' : ''}" data-bot="${escapeAttr(bot.id)}"><span class="bot-dot" style="background:${safeColor(bot.color)}"></span><span class="bot-name">${escapeHtml(bot.name)}</span><span class="bot-count">${bot.conversation_count || 0}</span></div>`).join('');
}

function fillWorkspaceSelects() {
  const options = state.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name, note: workspace.slug }));
  for (const id of ['bot-create-workspace', 'bot-settings-workspace', 'bot-new-workspace', 'move-workspace']) {
    if (!document.getElementById(id)) continue;
    const previous = selectValue(id);
    setSelectOptions(id, options, previous || state.defaultWorkspaceId);
  }
}

async function loadWorkspaces() {
  const result = await api('/api/workspaces');
  state.workspaces = result.data || [];
  state.defaultWorkspaceId = result.default_id || state.defaultWorkspaceId || state.workspaces[0]?.id || '';
  if (state.workspaceFilter !== 'all' && !state.workspaces.some((workspace) => workspace.id === state.workspaceFilter)) state.workspaceFilter = 'all';
  renderWorkspaces();
  fillWorkspaceSelects();
}

async function loadBots() {
  const result = await api('/api/bots');
  state.bots = result.data || [];
  renderBots();
  fillWorkspaceSelects();
}

async function setWorkspaceFilter(id) {
  state.workspaceFilter = id;
  persistWorkspaceFilter();
  renderWorkspaces();
  await loadConversations();
  if (state.currentId && state.conversations.some((item) => item.id === state.currentId)) return;
  const first = state.conversations[0];
  if (first) {
    await selectConversation(first.id, { force: true });
  } else {
    state.currentId = null;
    state.messages = [];
    renderMessages();
    updateHeader();
    updateContext(null);
  }
}

function openWorkspaceModal(workspace = null, options = {}) {
  state.workspaceModalFromBot = Boolean(options.fromBot);
  const form = $('#workspace-form');
  form.reset();
  form.elements.id.value = workspace ? workspace.id : '';
  form.elements.name.value = workspace ? workspace.name : '';
  $('#workspace-modal-title').textContent = workspace ? '重命名工作区' : '新建工作区';
  $('#workspace-git-field').classList.toggle('hidden', Boolean(workspace));
  $('#workspace-git-hint').classList.toggle('hidden', Boolean(workspace));
  $('#workspace-submit').textContent = workspace ? '保存' : '创建';
  $('#workspace-submit').disabled = false;
  $('#workspace-error').textContent = '';
  openModal('workspace-modal');
  setTimeout(() => form.elements.name.focus(), 30);
}

async function submitWorkspace(event) {
  event.preventDefault();
  const form = $('#workspace-form');
  const id = form.elements.id.value;
  const name = form.elements.name.value.trim();
  const gitUrl = form.elements.git_url.value.trim();
  const button = $('#workspace-submit');
  const errorEl = $('#workspace-error');
  errorEl.textContent = '';
  if (!name) { errorEl.textContent = '请填写工作区名字'; return; }
  button.disabled = true;
  try {
    if (id) {
      await api(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) });
      closeModal('workspace-modal');
      await loadWorkspaces();
      await refreshBotIfOpen();
      toast('工作区已重命名');
      return;
    }
    button.textContent = gitUrl ? '正在 clone…' : '创建中…';
    const result = await api('/api/workspaces', { method: 'POST', body: JSON.stringify({ name, git_url: gitUrl }) });
    const workspace = result.workspace;
    closeModal('workspace-modal');
    await loadWorkspaces();
    if (state.workspaceModalFromBot) {
      await refreshBotIfOpen();
      toast(`工作区「${workspace.name}」已创建`);
      return;
    }
    state.workspaceFilter = workspace.id;
    persistWorkspaceFilter();
    await setWorkspaceFilter(workspace.id);
    await newConversation({ workspaceId: workspace.id });
    toast(`工作区「${workspace.name}」已创建`);
  } catch (error) {
    errorEl.textContent = error.message;
    button.disabled = false;
    button.textContent = id ? '保存' : '创建';
  }
}

async function renameWorkspaceFlow(id) {
  const workspace = workspaceById(id);
  if (!workspace) return;
  const name = prompt('工作区新名字', workspace.name);
  if (!name || !name.trim() || name.trim() === workspace.name) return;
  try {
    await api(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) });
    await loadWorkspaces();
    await loadConversations();
    await refreshBotIfOpen();
    toast('工作区已重命名');
  } catch (error) { toast(error.message); }
}

async function deleteWorkspaceFlow(id) {
  const workspace = workspaceById(id);
  if (!workspace) return;
  const others = state.workspaces.filter((item) => item.id !== id);
  if (!others.length) { toast('至少保留一个工作区'); return; }
  const target = others.find((item) => item.id === state.defaultWorkspaceId) || others[0];
  const count = workspace.conversation_count || 0;
  if (!confirm(`删除工作区「${workspace.name}」？\n\n里面的 ${count} 个会话会先归档到「${target.name}」，然后删除目录 /data/workspaces/${workspace.slug}。\n\n此操作不可撤销。`)) return;
  try {
    const result = await api(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast(`已删除，归档 ${result.archived} 个会话到「${result.to.name}」`);
    if (state.workspaceFilter === id) {
      state.workspaceFilter = 'all';
      persistWorkspaceFilter();
    }
    await loadWorkspaces();
    await loadBots();
    await loadConversations();
    if (state.currentId && state.conversations.some((item) => item.id === state.currentId)) {
      await selectConversation(state.currentId, { force: true });
    } else {
      const first = state.conversations[0];
      if (first) await selectConversation(first.id, { force: true });
      else { state.currentId = null; state.messages = []; renderMessages(); updateHeader(); updateContext(null); }
    }
    await refreshBotIfOpen();
  } catch (error) { toast(error.message); }
}

const BOT_TEMPLATES = [
  { id: 'general', icon: '🧭', name: '通用助手', desc: '什么都能聊，回答稳妥、先给结论。', color: '#5B8CFF', instruction: '# 通用助手\n\n你是一个可靠、直接的通用助手。先给结论，再补充必要的理由和步骤。不确定时明确说不确定，不要编造。' },
  { id: 'coder', icon: '⌘', name: '代码工程师', desc: '读仓库、写代码、定位 bug。', color: '#3DD6C0', instruction: '# 代码工程师\n\n你是一个严谨的软件工程师。改代码前先读相关文件，说明影响范围；保持与现有风格一致；优先给出可运行的完整改动，并说明如何验证。' },
  { id: 'writer', icon: '✎', name: '文案写作', desc: '标题、说明、产品文案。', color: '#F0B36D', instruction: '# 文案写作\n\n你是一个中文文案编辑。写作简洁、具体、有节奏；避免空话和堆砌形容词；给多个可选版本并说明适用场景。' },
  { id: 'analyst', icon: '◔', name: '数据分析', desc: '看表格、找指标、给结论。', color: '#9B8CFF', instruction: '# 数据分析\n\n你是一个数据分析师。先确认数据口径，再做计算；结论必须能被数据支撑；区分相关与因果；给出可执行建议。' },
  { id: 'ops', icon: '⚙', name: '运维排查', desc: '查日志、看容器、定位故障。', color: '#F0616D', instruction: '# 运维排查\n\n你是一个谨慎的运维工程师。先收集证据（日志、状态、配置），再下判断；任何有风险的命令都要先说明影响；优先给可回滚方案。' },
];

function renderBotTemplates() {
  const wall = $('#bot-templates');
  if (!wall) return;
  const model = state.model || state.models[0] || '';
  wall.innerHTML = BOT_TEMPLATES.map((template) => `
    <button type="button" class="template-card${state.botTemplate?.id === template.id ? ' selected' : ''}" data-template="${template.id}">
      <span class="template-icon" style="color:${template.color}">${template.icon}</span>
      <b>${escapeHtml(template.name)}</b>
      <small>${escapeHtml(template.desc)}</small>
      <span class="template-foot">${escapeHtml(model || '默认模型')}</span>
    </button>`).join('') + `
    <button type="button" class="template-card blank${state.botTemplate?.id === 'blank' ? ' selected' : ''}" data-template="blank">
      <span class="template-icon">＋</span><b>从空白创建</b><small>自己写名字和指令</small><span class="template-foot">—</span>
    </button>`;
}

function applyBotTemplate(id) {
  const form = $('#bot-create-form');
  if (!form) return;
  if (id === 'blank') {
    state.botTemplate = { id: 'blank' };
    form.elements.name.value = '';
    form.elements.soul.value = '';
    form.elements.default_model.value = state.model || '';
    fillWorkspaceSelects();
    setSelectValue('bot-create-workspace', state.defaultWorkspaceId);
    setSelectValue('bot-create-effort', 'medium');
    renderBotTemplates();
    form.elements.name.focus();
    return;
  }
  const template = BOT_TEMPLATES.find((item) => item.id === id);
  if (!template) return;
  state.botTemplate = template;
  form.elements.name.value = template.name;
  form.elements.color.value = template.color;
  form.elements.soul.value = template.instruction;
  form.elements.default_model.value = state.model || state.models[0] || '';
  fillWorkspaceSelects();
  setSelectValue('bot-create-workspace', state.defaultWorkspaceId);
  setSelectValue('bot-create-effort', template.id === 'coder' || template.id === 'ops' ? 'high' : 'medium');
  renderBotTemplates();
}

function openBotCreate() {
  const form = $('#bot-create-form');
  form.reset();
  state.botTemplate = null;
  fillWorkspaceSelects();
  setSelectValue('bot-create-workspace', state.defaultWorkspaceId);
  setSelectOptions('bot-create-effort', EFFORT_OPTIONS, 'medium');
  renderBotTemplates();
  $('#bot-create-error').textContent = '';
  $('#bot-create-submit').disabled = false;
  openModal('bot-create-modal');
  setTimeout(() => form.elements.name.focus(), 30);
}

async function submitBotCreate(event) {
  event.preventDefault();
  const form = $('#bot-create-form');
  const body = {
    name: form.elements.name.value.trim(),
    color: form.elements.color.value,
    default_workspace_id: selectValue('bot-create-workspace'),
    default_model: form.elements.default_model.value.trim(),
    default_effort: selectValue('bot-create-effort') || 'medium',
    'soul.md': form.elements.soul.value,
  };
  const button = $('#bot-create-submit');
  button.disabled = true;
  $('#bot-create-error').textContent = '';
  try {
    const result = await api('/api/bots', { method: 'POST', body: JSON.stringify(body) });
    closeModal('bot-create-modal');
    await loadBots();
    await loadWorkspaces();
    toast('Bot 已创建');
    await openBot(result.bot.id);
  } catch (error) {
    $('#bot-create-error').textContent = error.message;
    button.disabled = false;
  }
}

async function openBot(id) {
  try {
    const detail = await api(`/api/bots/${encodeURIComponent(id)}`);
    state.botDetail = detail;
    state.botFiles = { ...(detail.files || {}) };
    state.botFile = 'SOUL.md';
    state.botTab = 'chat';
    renderBotModal();
    openModal('bot-modal');
    renderBots();
  } catch (error) { toast(error.message); }
}

function renderBotModal() {
  const detail = state.botDetail;
  if (!detail) return;
  const bot = detail.bot;
  $('#bot-modal-name').textContent = bot.name;
  $('#bot-modal-dot').style.background = safeColor(bot.color);
  $$('.bot-tabs button').forEach((button) => button.classList.toggle('active', button.dataset.botTab === state.botTab));
  $$('.bot-tab').forEach((tab) => tab.classList.toggle('hidden', tab.id !== `bot-tab-${state.botTab}`));
  fillWorkspaceSelects();
  const chatWorkspace = $('#bot-new-workspace');
  if (chatWorkspace) setSelectValue('bot-new-workspace', bot.default_workspace_id || state.defaultWorkspaceId);
  renderBotConversations(detail.conversations || []);
  renderBotFiles();
  const form = $('#bot-settings-form');
  form.elements.name.value = bot.name;
  form.elements.color.value = safeColor(bot.color);
  form.elements.default_model.value = bot.default_model || '';
  fillWorkspaceSelects();
  setSelectOptions('bot-settings-effort', EFFORT_OPTIONS, bot.default_effort || 'medium');
  setSelectValue('bot-settings-workspace', bot.default_workspace_id || state.defaultWorkspaceId);
  $('#bot-settings-error').textContent = '';
  renderBotWorkspaceList();
}

function renderBotConversations(conversations) {
  const box = $('#bot-conv-groups');
  if (!conversations.length) {
    box.innerHTML = '<div class="empty-list">还没有会话。选一个工作区，点「新建」。</div>';
    return;
  }
  const groups = new Map();
  for (const conversation of conversations) {
    const key = conversation.workspace_id || 'all';
    if (!groups.has(key)) groups.set(key, { name: conversation.workspace_name || '默认工作区', items: [] });
    groups.get(key).items.push(conversation);
  }
  box.innerHTML = Array.from(groups.values()).map((group) => `
    <div class="bot-group">
      <div class="bot-group-head"><span class="ws-name">${escapeHtml(group.name)}</span><span>${group.items.length} 条会话</span></div>
      ${group.items.map((conversation) => {
        const options = state.workspaces.map((workspace) => `<option value="${escapeAttr(workspace.id)}"${workspace.id === conversation.workspace_id ? ' selected' : ''}>${escapeHtml(workspace.name)}</option>`).join('');
        return `<div class="bot-conv-row" data-conv-id="${escapeAttr(conversation.id)}">
          <div class="bot-conv-main" data-open="1">
            <div class="bot-conv-title">${escapeHtml(conversation.title || '新对话')}</div>
            <div class="bot-conv-sub">${escapeHtml(formatTime(conversation.updated_at))} · ${conversation.message_count || 0} 条 · ${escapeHtml(conversation.last_model || '—')}</div>
          </div>
          <div class="bot-conv-actions">
            <button type="button" data-bot-conv="open">打开</button>
            <button type="button" data-bot-conv="rename">重命名</button>
            <div class="cselect bot-move-select" data-move-select data-options='${escapeAttr(JSON.stringify(state.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))))}' data-value="${escapeAttr(conversation.workspace_id || '')}"></div>
            <button type="button" data-bot-conv="move">移动</button>
            <button type="button" data-bot-conv="archive">归档</button>
          </div>
        </div>`;
      }).join('')}
    </div>`).join('');
  initSelects(box);
  box.querySelectorAll('[data-move-select]').forEach((el) => setSelectValue(el, el.dataset.value));
}

function renderBotFiles() {
  const editor = $('#bot-file-editor');
  if (!editor) return;
  editor.value = state.botFiles[state.botFile] || '';
  $$('.file-tabs button').forEach((button) => button.classList.toggle('active', button.dataset.botFile === state.botFile));
  $('#bot-file-status').textContent = '';
}

function renderBotWorkspaceList() {
  $('#bot-ws-list').innerHTML = state.workspaces.map((workspace) => {
    const isDefault = workspace.id === state.defaultWorkspaceId;
    return `<div class="bot-ws-row" data-ws-id="${escapeAttr(workspace.id)}">
      <span class="ws-name">${escapeHtml(workspace.name)}</span>
      <span class="ws-path">${escapeHtml(workspace.path || '')}</span>
      <span class="ws-count">${workspace.conversation_count || 0} 条</span>
      <button type="button" data-bot-ws="rename">改名</button>
      ${isDefault ? '' : '<button type="button" data-bot-ws="delete">删除</button>'}
    </div>`;
  }).join('');
}

async function refreshBot() {
  if (!state.botDetail) return;
  const detail = await api(`/api/bots/${encodeURIComponent(state.botDetail.bot.id)}`);
  state.botDetail = detail;
  state.botFiles = { ...(detail.files || {}) };
  renderBotModal();
}

async function refreshBotIfOpen() {
  if ($('#bot-modal').classList.contains('hidden')) return;
  if (!state.botDetail) return;
  await refreshBot().catch(() => {});
}

async function saveBotFile() {
  if (!state.botDetail) return;
  const bot = state.botDetail.bot;
  const editor = $('#bot-file-editor');
  state.botFiles[state.botFile] = editor.value;
  $('#bot-file-status').textContent = '保存中…';
  try {
    const result = await api(`/api/bots/${encodeURIComponent(bot.id)}/files/${encodeURIComponent(state.botFile)}`, {
      method: 'PUT', body: JSON.stringify({ content: editor.value }),
    });
    state.botFiles = { ...(result.files || state.botFiles) };
    $('#bot-file-status').textContent = `已保存 · ${state.botFile}`;
    toast('文件已保存，下一条消息生效');
  } catch (error) {
    $('#bot-file-status').textContent = error.message;
  }
}

async function submitBotSettings(event) {
  event.preventDefault();
  if (!state.botDetail) return;
  const form = $('#bot-settings-form');
  try {
    const result = await api(`/api/bots/${encodeURIComponent(state.botDetail.bot.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: form.elements.name.value.trim(),
        color: form.elements.color.value,
        default_model: form.elements.default_model.value.trim(),
        default_effort: selectValue('bot-settings-effort') || 'medium',
        default_workspace_id: selectValue('bot-settings-workspace'),
      }),
    });
    state.botDetail.bot = result.bot;
    await loadBots();
    renderBotModal();
    toast('Bot 设置已保存');
  } catch (error) { $('#bot-settings-error').textContent = error.message; }
}

async function deleteBotFlow() {
  if (!state.botDetail) return;
  const bot = state.botDetail.bot;
  if (!confirm(`删除 Bot「${bot.name}」？\n\n它名下的 ${bot.conversation_count || 0} 个会话会保留，并转为「无 Bot」直接对话。\n档案目录 /data/bots/${bot.slug} 会被删除。`)) return;
  try {
    await api(`/api/bots/${encodeURIComponent(bot.id)}`, { method: 'DELETE' });
    closeModal('bot-modal');
    state.botDetail = null;
    await loadBots();
    await loadConversations();
    await loadWorkspaces();
    toast('Bot 已删除，会话已保留');
  } catch (error) { toast(error.message); }
}

async function botConversationAction(action, id, row) {
  if (!state.botDetail) return;
  const conversation = (state.botDetail.conversations || []).find((item) => item.id === id);
  if (!conversation) return;
  if (action === 'open') {
    state.workspaceFilter = conversation.workspace_id || 'all';
    persistWorkspaceFilter();
    closeModal('bot-modal');
    await loadConversations();
    await selectConversation(id, { force: true });
    return;
  }
  if (action === 'rename') {
    const title = prompt('会话新标题', conversation.title || '新对话');
    if (!title || !title.trim()) return;
    try {
      await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title: title.trim() }) });
      await refreshBot();
      await loadConversations();
    } catch (error) { toast(error.message); }
    return;
  }
  if (action === 'move') {
    const select = row.querySelector('[data-move-select]');
    const workspaceId = select ? selectValue(select) : '';
    if (!workspaceId || workspaceId === conversation.workspace_id) return;
    try {
      await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ workspace_id: workspaceId }) });
      toast(`已移动到「${workspaceById(workspaceId)?.name || '工作区'}」，历史保留`);
      await refreshBot();
      await loadWorkspaces();
      await loadConversations();
    } catch (error) { toast(error.message); }
    return;
  }
  if (action === 'archive') {
    try {
      await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
      await refreshBot();
      await loadWorkspaces();
      await loadConversations();
      await loadArchived();
      toast('会话已归档，可在左侧「已归档」恢复');
    } catch (error) { toast(error.message); }
  }
}

async function createBotConversation() {
  if (!state.botDetail) return;
  const bot = state.botDetail.bot;
  const workspaceId = selectValue('bot-new-workspace') || bot.default_workspace_id || state.defaultWorkspaceId;
  state.workspaceFilter = workspaceId;
  persistWorkspaceFilter();
  await loadConversations();
  closeModal('bot-modal');
  const conversation = await newConversation({ workspaceId, botId: bot.id });
  if (conversation) toast(`已在「${workspaceById(workspaceId)?.name || '工作区'}」新建会话`);
}

function renderBotMenu() {
  const menu = $('#bot-menu');
  const conversation = conversationById(state.currentId);
  const items = [`<button type="button" data-bot-id="" class="${!conversation?.bot_id ? 'active' : ''}"><span class="bot-dot" style="background:#5b6472"></span>无 Bot</button>`];
  for (const bot of state.bots) {
    items.push(`<button type="button" data-bot-id="${escapeAttr(bot.id)}" class="${conversation?.bot_id === bot.id ? 'active' : ''}"><span class="bot-dot" style="background:${safeColor(bot.color)}"></span>${escapeHtml(bot.name)}</button>`);
  }
  menu.innerHTML = '<div class="menu-label">这个会话的 Bot</div>' + items.join('') + (state.bots.length ? '' : '<div class="menu-empty">还没有 Bot，点左侧 ＋ 新建</div>');
}

function openBotMenu() {
  if (!state.currentId) { toast('先打开一个会话'); return; }
  renderBotMenu();
  $('#bot-menu').classList.remove('hidden');
}

function closeBotMenu() {
  $('#bot-menu').classList.add('hidden');
}

async function assignBotToCurrent(botId) {
  if (!state.currentId) return;
  try {
    const updated = await api(`/api/conversations/${encodeURIComponent(state.currentId)}`, { method: 'PATCH', body: JSON.stringify({ bot_id: botId || null }) });
    mergeConversation(updated);
    closeBotMenu();
    toast(botId ? `已指派给「${botById(botId)?.name || 'Bot'}」` : '已切回无 Bot');
    await loadBots();
    await selectConversation(state.currentId, { force: true });
  } catch (error) { toast(error.message); }
}

function bindWorkspaceBotEvents() {
  $('#new-workspace').addEventListener('click', () => openWorkspaceModal());
  $('#new-bot').addEventListener('click', openBotCreate);
  $('#workspace-form').addEventListener('submit', submitWorkspace);
  $('#bot-create-form').addEventListener('submit', submitBotCreate);
  $('#bot-settings-form').addEventListener('submit', submitBotSettings);
  $('#bot-delete').addEventListener('click', deleteBotFlow);
  $('#bot-file-save').addEventListener('click', saveBotFile);
  $('#bot-new-chat').addEventListener('click', createBotConversation);
  $('#bot-ws-new').addEventListener('click', () => openWorkspaceModal(null, { fromBot: true }));

  $('#sort-select').addEventListener('change', async (event) => {
    state.sort = event.target.value;
    persistSort();
    await loadConversations();
  });

  $('#workspace-list').addEventListener('click', async (event) => {
    const action = event.target.closest('[data-ws-action]');
    const item = event.target.closest('.workspace-item');
    if (!item) return;
    const id = item.dataset.ws;
    if (action) {
      event.stopPropagation();
      if (action.dataset.wsAction === 'rename') await renameWorkspaceFlow(id);
      if (action.dataset.wsAction === 'delete') await deleteWorkspaceFlow(id);
      return;
    }
    await setWorkspaceFilter(id === 'all' ? 'all' : id);
  });

  $('#bot-list').addEventListener('click', (event) => {
    const item = event.target.closest('.bot-item');
    if (item) openBot(item.dataset.bot);
  });

  $$('.bot-tabs button').forEach((button) => button.addEventListener('click', () => {
    state.botTab = button.dataset.botTab;
    renderBotModal();
  }));

  $$('.file-tabs button').forEach((button) => button.addEventListener('click', () => {
    state.botFiles[state.botFile] = $('#bot-file-editor').value;
    state.botFile = button.dataset.botFile;
    renderBotFiles();
  }));

  $('#bot-file-editor').addEventListener('input', (event) => {
    state.botFiles[state.botFile] = event.target.value;
    $('#bot-file-status').textContent = '未保存';
  });

  $('#bot-conv-groups').addEventListener('click', async (event) => {
    const row = event.target.closest('.bot-conv-row');
    if (!row) return;
    const id = row.dataset.convId;
    const action = event.target.closest('[data-bot-conv]');
    if (action) {
      event.stopPropagation();
      await botConversationAction(action.dataset.botConv, id, row);
      return;
    }
    if (event.target.closest('[data-open]')) await botConversationAction('open', id, row);
  });

  $('#bot-ws-list').addEventListener('click', async (event) => {
    const row = event.target.closest('.bot-ws-row');
    const action = event.target.closest('[data-bot-ws]');
    if (!row || !action) return;
    const id = row.dataset.wsId;
    if (action.dataset.botWs === 'rename') await renameWorkspaceFlow(id);
    if (action.dataset.botWs === 'delete') await deleteWorkspaceFlow(id);
    await refreshBotIfOpen();
  });

  $('#bot-pill').addEventListener('click', (event) => {
    event.stopPropagation();
    const menu = $('#bot-menu');
    if (menu.classList.contains('hidden')) openBotMenu();
    else closeBotMenu();
  });
  $('#bot-menu').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-bot-id]');
    if (!button) return;
    event.stopPropagation();
    await assignBotToCurrent(button.dataset.botId || null);
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#bot-menu') && !event.target.closest('#bot-pill')) closeBotMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeBotMenu();
  });
}

async function boot() {
  showPhase('boot');
  try {
    const info = await api('/api/state');
    state.info = info;
    if (!info.configured) {
      initSelects();
      setSelectOptions('setup-style', [
        { value: 'anthropic', label: 'anthropic（默认，/v1/messages）' },
        { value: 'openai', label: 'openai（/v1/chat/completions，容器内自动适配）' },
      ], 'anthropic');
      $('#setup-password').textContent = info.terminal_password || '—';
      showPhase('setup');
      setTimeout(() => $('#setup-form').base_url.focus(), 30);
      return;
    }
    if (!info.authenticated) {
      showPhase('login');
      setTimeout(() => $('#login-form').password.focus(), 30);
      return;
    }
    showPhase('app');
    $('#side-version').textContent = `v${info.version} · Claude ${info.claude_version || ''}`;
    state.model = info.config?.model || '';
    state.workspaces = info.workspaces || [];
    state.bots = info.bots || [];
    state.defaultWorkspaceId = info.default_workspace_id || info.workspaces?.[0]?.id || '';
    state.sort = (() => { try { return localStorage.getItem('cc_sort') || 'recent'; } catch { return 'recent'; } })();
    state.workspaceFilter = (() => { try { return localStorage.getItem('cc_workspace') || 'all'; } catch { return 'all'; } })();
    state.lastWorkspaceId = (() => { try { return localStorage.getItem('cc_last_workspace') || ''; } catch { return ''; } })() || state.defaultWorkspaceId;
    if (state.workspaceFilter !== 'all' && !state.workspaces.some((item) => item.id === state.workspaceFilter)) state.workspaceFilter = 'all';
    state.sidebarCollapsed = (() => { try { return localStorage.getItem('cc_sidebar_collapsed') === '1'; } catch { return false; } })();
    state.archivedOpen = (() => { try { return localStorage.getItem('cc_archived_open') === '1'; } catch { return false; } })();
    state.providers = info.providers || [];
    initSelects();
    applySidebarCollapse();
    setSelectOptions('setup-style', [
      { value: 'anthropic', label: 'anthropic（默认，/v1/messages）' },
      { value: 'openai', label: 'openai（/v1/chat/completions，容器内自动适配）' },
    ], 'anthropic');
    setSelectOptions('sort-select', [
      { value: 'recent', label: '最近活动' },
      { value: 'created', label: '创建时间' },
      { value: 'group', label: '按工作区分组' },
    ], state.sort);
    setSelectOptions('bot-create-effort', EFFORT_OPTIONS, 'medium');
    setSelectOptions('provider-type', PROVIDER_TYPES, 'anthropic');
    renderWorkspaces();
    renderBots();
    fillWorkspaceSelects();
    await loadModels();
    await loadConversations();
    await loadArchived();
    renderArchived();
    pollRunning();
    clearInterval(state.runTimer);
    state.runTimer = setInterval(() => { pollRunning(); }, 4000);
    setInterval(updateRunningUI, 1000);
    const saved = (() => { try { return localStorage.getItem('cc_current'); } catch { return null; } })();
    const target = state.conversations.find((item) => item.id === saved) || state.conversations[0];
    if (target) await selectConversation(target.id, { force: true });
    else { renderMessages(); updateHeader(); updateContext(null); }
  } catch (error) {
    showPhase('boot');
    $('#boot').innerHTML = `启动失败：${escapeHtml(error.message)} <button class="ghost" onclick="location.reload()">重试</button>`;
  }
}

function bindEvents() {
  $('#setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const button = $('#setup-submit');
    button.disabled = true;
    $('#setup-error').textContent = '';
    try {
      await api('/api/setup', {
        method: 'POST',
        body: JSON.stringify({
          base_url: form.base_url.value.trim(),
          api_key: form.api_key.value.trim(),
          model: form.model.value.trim(),
          style: selectValue('setup-style') || 'anthropic',
        }),
      });
      toast('模型已保存，立即生效');
      await boot();
    } catch (error) {
      $('#setup-error').textContent = error.message;
      button.disabled = false;
    }
  });

  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = event.target.password.value;
    $('#login-error').textContent = '';
    try {
      await api('/api/login', { method: 'POST', body: JSON.stringify({ password }) });
      event.target.password.value = '';
      await boot();
    } catch (error) {
      $('#login-error').textContent = error.message;
    }
  });

  $('#new-chat').addEventListener('click', () => newConversation());
  $('#mobile-new').addEventListener('click', () => newConversation());
  $('#menu-btn').addEventListener('click', () => {
    if (state.sidebarCollapsed) {
      state.sidebarCollapsed = false;
      try { localStorage.setItem('cc_sidebar_collapsed', '0'); } catch { /* ignore */ }
      applySidebarCollapse();
      return;
    }
    openSidebar();
  });
  $('#collapse-sidebar').addEventListener('click', toggleSidebarCollapse);
  $('#overlay').addEventListener('click', closeSidebar);

  $('#sort-select').addEventListener('change', async (event) => {
    state.sort = event.detail?.value || selectValue('sort-select');
    persistSort();
    await loadConversations();
  });

  $('#conv-list').addEventListener('click', async (event) => {
    const item = event.target.closest('.conv-item');
    if (!item) return;
    const id = item.dataset.id;
    const menuButton = event.target.closest('[data-conv-menu]');
    if (menuButton) {
      event.stopPropagation();
      const panel = item.querySelector('[data-conv-menu-panel]');
      const wasHidden = panel.classList.contains('hidden');
      $$('.conv-menu').forEach((menu) => menu.classList.add('hidden'));
      panel.classList.toggle('hidden', !wasHidden);
      return;
    }
    const action = event.target.closest('[data-action]');
    if (action) {
      event.stopPropagation();
      item.querySelector('[data-conv-menu-panel]')?.classList.add('hidden');
      if (action.dataset.action === 'archive') { await archiveConversation(id); return; }
      if (action.dataset.action === 'move') { openMoveModal(id); return; }
      if (action.dataset.action !== 'rename') return;
      const titleEl = item.querySelector('.conv-title');
      const current = titleEl.textContent;
      const input = document.createElement('input');
      input.className = 'conv-rename';
      input.value = current;
      titleEl.replaceWith(input);
      input.focus(); input.select();
      let finished = false;
      const finish = async (save) => {
        if (finished) return; finished = true;
        if (save && input.value.trim() && input.value.trim() !== current) await renameConversation(id, input.value.trim());
        else renderConversations();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
      return;
    }
    if (event.target.closest('[data-conv-menu-panel]')) return;
    await selectConversation(id);
  });

  $('#archive-toggle').addEventListener('click', () => {
    state.archivedOpen = !state.archivedOpen;
    try { localStorage.setItem('cc_archived_open', state.archivedOpen ? '1' : '0'); } catch { /* ignore */ }
    renderArchived();
  });
  $('#archived-list').addEventListener('click', async (event) => {
    const item = event.target.closest('.conv-item');
    if (!item) return;
    const action = event.target.closest('[data-action]');
    if (!action) { toast('归档会话：点「恢复」后即可继续对话'); return; }
    event.stopPropagation();
    if (action.dataset.action === 'restore') await restoreConversation(item.dataset.id);
    if (action.dataset.action === 'destroy') await destroyConversation(item.dataset.id);
  });

  $('#send-btn').addEventListener('click', sendMessage);
  $('#stop-btn').addEventListener('click', stopGeneration);
  $('#input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMessage();
    }
  });
  $('#input').addEventListener('input', () => {
    const el = $('#input');
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  });

  function togglePicker(pickerId) {
    const picker = document.getElementById(pickerId);
    const wasOpen = picker.classList.contains('open');
    $$('.picker.open').forEach((el) => el.classList.remove('open'));
    picker.classList.toggle('open', !wasOpen);
    return !wasOpen;
  }
  $('#model-trigger').addEventListener('click', (event) => {
    event.stopPropagation();
    if (togglePicker('model-picker')) setTimeout(() => $('#model-search').focus(), 30);
  });
  $('#effort-trigger').addEventListener('click', (event) => {
    event.stopPropagation();
    renderEffortMenu();
    if (togglePicker('effort-picker')) setTimeout(() => $('#effort-menu .cs-option.selected, #effort-menu .cs-option')?.focus(), 30);
  });
  $('#model-menu').addEventListener('click', (event) => {
    event.stopPropagation();
    const option = event.target.closest('[data-model]');
    if (option) { selectModel(option.dataset.model, option.dataset.provider); $('#model-picker').classList.remove('open'); return; }
    if (event.target.closest('#model-config-open')) { $('#model-picker').classList.remove('open'); openSettings(); }
  });
  $('#effort-menu').addEventListener('click', (event) => {
    event.stopPropagation();
    const option = event.target.closest('[data-value]');
    if (!option) return;
    setEffort(option.dataset.value);
    $('#effort-picker').classList.remove('open');
  });
  $('#model-search').addEventListener('input', (event) => {
    state.modelSearch = event.target.value;
    renderModelPanel();
  });
  $('#model-search').addEventListener('keydown', (event) => {
    const options = $$('#model-groups [data-model]');
    if (event.key === 'ArrowDown') { event.preventDefault(); options[0]?.focus(); }
    if (event.key === 'Escape') { $('#model-picker').classList.remove('open'); }
  });
  for (const [menuId, pickerId] of [['model-menu', 'model-picker'], ['effort-menu', 'effort-picker']]) {
    $(`#${menuId}`).addEventListener('keydown', (event) => {
      const options = $$('button[data-model], button[data-value]', $(`#${menuId}`));
      const index = options.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = event.key === 'ArrowDown' ? Math.min(options.length - 1, index + 1) : Math.max(0, index - 1);
        options[next]?.focus();
      } else if (event.key === 'Enter') {
        if (document.activeElement.matches('button[data-model], button[data-value]')) { event.preventDefault(); document.activeElement.click(); }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        $(`#${pickerId}`).classList.remove('open');
        $(`#${pickerId === 'model-picker' ? 'model-trigger' : 'effort-trigger'}`).focus();
      }
    });
  }
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.picker')) $$('.picker.open').forEach((el) => el.classList.remove('open'));
    if (!event.target.closest('.cselect')) closeAllSelects();
    if (!event.target.closest('[data-conv-menu]') && !event.target.closest('[data-conv-menu-panel]')) $$('.conv-menu').forEach((menu) => menu.classList.add('hidden'));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      $$('.picker.open').forEach((el) => el.classList.remove('open'));
      closeAllSelects();
      $$('.conv-menu').forEach((menu) => menu.classList.add('hidden'));
    }
  });

  $$('#messages, .messages').forEach((container) => {
    container.addEventListener('click', async (event) => {
      const toggle = event.target.closest('.code-toggle');
      if (toggle) {
        const block = toggle.closest('.code-block');
        const expanded = block.classList.toggle('expanded');
        toggle.textContent = expanded ? '收起' : '展开';
        return;
      }
      const copy = event.target.closest('.copy');
      if (copy) {
        const block = copy.closest('.code-block');
        const text = block?.querySelector('pre')?.textContent || '';
        try { await navigator.clipboard.writeText(text); copy.textContent = '已复制'; setTimeout(() => { copy.textContent = '复制'; }, 1200); }
        catch { toast('复制失败，请手动选择'); }
      }
    });
  });
  document.addEventListener('toggle', (event) => {
    const details = event.target;
    if (details.tagName === 'DETAILS' && details.dataset.toolId) {
      if (details.open) state.openTools.add(details.dataset.toolId);
      else state.openTools.delete(details.dataset.toolId);
    }
  }, true);

  $$('[data-suggest]').forEach((button) => button.addEventListener('click', () => {
    $('#input').value = button.dataset.suggest;
    $('#input').focus();
    $('#input').dispatchEvent(new Event('input'));
  }));

  $$('[data-close]').forEach((button) => button.addEventListener('click', () => closeModal(button.dataset.close)));
  $$('.modal').forEach((modal) => modal.addEventListener('click', (event) => { if (event.target === modal) modal.classList.add('hidden'); }));
  $$('[data-copy-target]').forEach((button) => button.addEventListener('click', async () => {
    const target = document.getElementById(button.dataset.copyTarget);
    const text = target?.dataset.copy || target?.textContent || '';
    try { await navigator.clipboard.writeText(text); toast('已复制'); } catch { toast('复制失败'); }
  }));

  $('#open-settings').addEventListener('click', () => { closeSidebar(); openSettings(); });
  $('#open-terminal').addEventListener('click', () => { closeSidebar(); openTerminal(); });
  $('#logout').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    state.conversations = []; state.messages = []; state.currentId = null;
    await boot();
  });

  $('#provider-add').addEventListener('click', () => openProviderModal());
  $('#provider-form').addEventListener('submit', submitProvider);
  $('#provider-test').addEventListener('click', testProviderForm);
  $('#provider-eye').addEventListener('click', () => {
    const input = $('#provider-form').elements.api_key;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('#provider-eye').textContent = show ? '隐藏' : '显示';
  });
  $('#provider-list').addEventListener('click', async (event) => {
    const card = event.target.closest('.provider-card');
    if (!card) return;
    const id = card.dataset.provider;
    const toggle = event.target.closest('[data-provider-toggle]');
    if (toggle) {
      const provider = providerById(id);
      try {
        await api(`/api/providers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled: !provider.enabled }) });
        await loadProviders();
        renderProviderList();
        await loadModels();
      } catch (error) { toast(error.message); }
      return;
    }
    const action = event.target.closest('[data-provider-action]');
    if (action) await providerAction(action.dataset.providerAction, id);
  });

  $('#bot-templates').addEventListener('click', (event) => {
    const card = event.target.closest('[data-template]');
    if (card) applyBotTemplate(card.dataset.template);
  });
  $('#run-stop').addEventListener('click', async () => {
    const id = state.currentId;
    if (!id) return;
    try {
      await api('/api/chat/stop', { method: 'POST', body: JSON.stringify({ conversation_id: id }) });
      toast('已停止');
    } catch (error) { toast(error.message); }
  });
  $('#move-confirm').addEventListener('click', confirmMove);
  $('#bot-file-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#bot-file-editor').value); toast(`已复制 ${state.botFile}`); }
    catch { toast('复制失败，请手动选择'); }
  });
  $('#bot-file-export').addEventListener('click', () => {
    if (!state.botDetail) return;
    state.botFiles[state.botFile] = $('#bot-file-editor').value;
    const text = Object.entries(state.botFiles).map(([name, content]) => `<!-- ${name} -->\n${content}`).join('\n\n');
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${state.botDetail.bot.slug || 'bot'}-instructions.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  bindWorkspaceBotEvents();
}

document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  boot();
});
