'use strict';
const fs = require('fs');
const path = require('path');
const BASE = process.env.CC_BASE || 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
const PHASE = process.env.PHASE || 'all';
const STATE_FILE = path.resolve(__dirname, '..', '.shots', 'persist.json');
let cookie = '';
let failures = 0;
const results = [];

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok) });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
async function req(p, o = {}) {
  const headers = { ...(o.body ? { 'Content-Type': 'application/json' } : {}), ...(o.headers || {}) };
  if (cookie) headers.cookie = cookie;
  const r = await fetch(BASE + p, { ...o, headers });
  const t = r.headers.get('content-type') || '';
  const d = t.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(`${p} -> ${r.status} ${JSON.stringify(d)}`);
  return d;
}
async function login() {
  const r = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
  if (!r.ok) throw new Error('login failed ' + r.status);
  cookie = (r.headers.getSetCookie() || []).map((v) => v.split(';')[0]).join('; ');
}
async function chat(id, message, extra = {}) {
  const r = await fetch(BASE + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ conversation_id: id, message, ...extra }), signal: AbortSignal.timeout(90000),
  });
  if (!r.ok) throw new Error('chat ' + r.status + ' ' + await r.text());
  const events = (await r.text()).split('\n').filter(Boolean).map(JSON.parse);
  return { events, saved: events.find((e) => e.t === 'saved')?.message, done: events.find((e) => e.t === 'done') };
}

async function writePhase() {
  await login();
  const info = await req('/api/state');
  const ws = (await req('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: `持久化-${Date.now().toString(36).slice(-5)}` }) })).workspace;

  // #8 + #9
  const conv = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: ws.id }) });
  const t1 = await chat(conv.id, '第一条：记住蓝色', { model: 'mock-claude', effort: 'low' });
  const t2 = await chat(conv.id, '第二条：换成大模型', { model: 'mock-large', effort: 'xhigh' });
  const msgs = (await req(`/api/conversations/${conv.id}/messages`)).data;
  check('#9 model switch applies to next message', t2.saved?.model === 'mock-large' && t2.saved?.effort === 'xhigh', `${t2.saved?.model} / ${t2.saved?.effort}`);
  check('#9 per-message model trace', msgs[0].model === 'mock-claude' && msgs[0].effort === 'low' && msgs[2].model === 'mock-large' && msgs[2].effort === 'xhigh');
  check('#9 conversation remembers last model', (await req(`/api/conversations/${conv.id}/messages`)).conversation.last_model === 'mock-large');
  const second = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: ws.id }) });
  const t3 = await chat(second.id, '另一条独立会话');
  const msgs2 = (await req(`/api/conversations/${second.id}/messages`)).data;
  check('#8 two conversations independent', msgs2.length === 2 && msgs2.every((m) => !m.content.includes('蓝色')));

  // #11 stop
  const stopConv = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: ws.id }) });
  const response = await fetch(BASE + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ conversation_id: stopConv.id, message: '来一个慢速回复' }),
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let stopSent = false;
  let events = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
      if (!line) continue;
      const event = JSON.parse(line); events.push(event);
      if (event.t === 'text' && !stopSent) {
        stopSent = true;
        await fetch(BASE + '/api/chat/stop', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ conversation_id: stopConv.id }) });
      }
    }
  }
  if (buffer.trim()) { try { events.push(JSON.parse(buffer.trim())); } catch {} }
  const stopSaved = events.find((e) => e.t === 'saved')?.message;
  const stopDone = events.find((e) => e.t === 'done');
  check('#11 stop interrupts streaming', stopSent && Boolean(stopDone?.stopped) && Boolean(stopSaved?.meta?.stopped), `saved_len=${stopSaved?.content?.length}`);
  const afterStop = await chat(stopConv.id, '停止后再发一条');
  check('#11 can continue after stop', Boolean(afterStop.saved?.content));

  // #12 tool payload (UI expansion checked by Playwright)
  const toolConv = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: ws.id }) });
  const toolTurn = await chat(toolConv.id, '跑个工具，展示当前目录');
  const tool = toolTurn.saved?.tools?.[0];
  check('#12 tool call has name/input/result', Boolean(tool && tool.name && tool.input?.command && tool.result), tool?.name);

  // #10 persistence seed
  const persistConv = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: ws.id }) });
  const persistTurn = await chat(persistConv.id, '写一段 Python 代码，保留到重启后');
  const persistMsgs = (await req(`/api/conversations/${persistConv.id}/messages`)).data;
  const before = {
    workspace_id: ws.id, workspace_slug: ws.slug, conversation_id: persistConv.id,
    message_count: persistMsgs.length, used: persistTurn.saved?.usage?.used || 0,
    title: (await req(`/api/conversations/${persistConv.id}/messages`)).conversation.title,
  };
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(before, null, 2));
  check('#10 persistence seeded', before.message_count >= 2 && before.used > 0, `msgs=${before.message_count} used=${before.used}`);

  console.log(`\nSUMMARY ${results.filter((r) => r.ok).length}/${results.length} passed, ${failures} failed`);
  if (failures) process.exitCode = 1;
}

async function checkPhase() {
  await login();
  const before = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  const data = await req(`/api/conversations/${before.conversation_id}/messages`);
  check('#10 history survives restart', data.data.length === before.message_count && data.conversation.title === before.title, `msgs=${data.data.length}/${before.message_count}`);
  check('#10 usage survives restart', Number(data.conversation.last_usage?.used) === Number(before.used) && before.used > 0, `${data.conversation.last_usage?.used}`);
  const state = await req('/api/state');
  check('#10 workspace survives restart', state.workspaces.some((w) => w.id === before.workspace_id), before.workspace_slug);
  const next = await chat(before.conversation_id, '重启后继续');
  check('#10 conversation still resumable', Boolean(next.saved?.content), next.saved?.meta?.session_id || '');
  console.log(`\nSUMMARY ${results.filter((r) => r.ok).length}/${results.length} passed, ${failures} failed`);
  if (failures) process.exitCode = 1;
}

(PHASE === 'check' ? checkPhase() : writePhase()).catch((e) => { console.error('FATAL', e.message); process.exit(2); });