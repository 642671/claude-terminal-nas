'use strict';
const fs = require('fs');
const path = require('path');
const BASE = 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
let cookie = '';
async function req(p, o = {}) { const h = { ...(o.body ? { 'Content-Type': 'application/json' } : {}) }; if (cookie) h.cookie = cookie; const r = await fetch(BASE + p, { ...o, headers: h }); const t = r.headers.get('content-type') || ''; const d = t.includes('json') ? await r.json() : await r.text(); if (!r.ok) throw new Error(p + ' ' + r.status + ' ' + JSON.stringify(d)); return d; }
async function chat(id, message) { const r = await fetch(BASE + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ conversation_id: id, message }), signal: AbortSignal.timeout(90000) }); if (!r.ok) throw new Error(await r.text()); const ev = (await r.text()).split('\n').filter(Boolean).map(JSON.parse); return ev.find((e) => e.t === 'saved')?.message; }
(async () => {
  const r = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
  cookie = (r.headers.getSetCookie() || []).map((v) => v.split(';')[0]).join('; ');
  const demoPath = path.resolve(__dirname, '..', '.shots', 'demo.json');
  const demo = JSON.parse(fs.readFileSync(demoPath, 'utf8'));
  const list = (await req('/api/conversations')).data;
  for (const conv of list) {
    if (conv.message_count === 0 || conv.id === demo.tool) await req('/api/conversations/' + conv.id, { method: 'DELETE' });
  }
  const conv = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: demo.default_workspace }) });
  const saved = await chat(conv.id, '用工具跑个命令，看看当前工作区的目录里有什么');
  demo.tool = conv.id;
  fs.writeFileSync(demoPath, JSON.stringify(demo, null, 2));
  console.log('new tool conv', conv.id, 'tools', saved?.tools?.length, 'result', (saved?.tools?.[0]?.result || '').slice(0, 100).replace(/\n/g, ' '));
})().catch((e) => { console.error('FATAL', e.message); process.exit(2); });