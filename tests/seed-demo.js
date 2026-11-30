'use strict';
const fs = require('fs');
const BASE = 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
let cookie = '';

async function req(p, o = {}) {
  const headers = { ...(o.body ? { 'Content-Type': 'application/json' } : {}) };
  if (cookie) headers.cookie = cookie;
  const r = await fetch(BASE + p, { ...o, headers });
  const t = r.headers.get('content-type') || '';
  const d = t.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(`${p} -> ${r.status} ${JSON.stringify(d)}`);
  return d;
}
async function chat(id, message, extra = {}) {
  const r = await fetch(BASE + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ conversation_id: id, message, ...extra }), signal: AbortSignal.timeout(90000),
  });
  if (!r.ok) throw new Error('chat ' + r.status + ' ' + await r.text());
  const events = (await r.text()).split('\n').filter(Boolean).map(JSON.parse);
  return events.find((e) => e.t === 'saved')?.message;
}

(async () => {
  const login = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
  if (!login.ok) throw new Error('login ' + login.status);
  cookie = (login.headers.getSetCookie() || []).map((v) => v.split(';')[0]).join('; ');

  for (const bot of (await req('/api/bots')).data) await req('/api/bots/' + bot.id, { method: 'DELETE' });
  for (const conv of (await req('/api/conversations')).data) await req('/api/conversations/' + conv.id, { method: 'DELETE' });
  for (const ws of (await req('/api/workspaces')).data) {
    if (ws.slug !== 'default') await req('/api/workspaces/' + ws.id, { method: 'DELETE' });
  }
  const state = await req('/api/state');
  const def = state.default_workspace_id;
  const wsWeb = (await req('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: '官网重构' }) })).workspace;
  const wsData = (await req('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: '数据分析' }) })).workspace;

  async function newConv(workspaceId, message, extra = {}) {
    const conv = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: workspaceId }) });
    await chat(conv.id, message, extra);
    return conv;
  }

  const codeConv = await newConv(def, '写一段 Python 代码，实现一个 greet 函数，并在最后打印问候');
  const toolConv = await newConv(def, '帮我看看当前工作区里有什么文件，并总结一下');
  const dockerConv = await newConv(def, '用一句话解释 Docker 数据卷是什么');
  const navConv = await newConv(wsWeb.id, '帮我重构落地页的导航栏，并给出改动清单');
  const heroConv = await newConv(wsWeb.id, '写一个响应式 Hero 区的 HTML/CSS 示例');
  const csvConv = await newConv(wsData.id, '分析销售 CSV 并给我三条结论');

  const bot = (await req('/api/bots', { method: 'POST', body: JSON.stringify({
    name: '小码', color: '#5B8CFF', default_workspace_id: wsWeb.id, default_effort: 'high',
    'soul.md': '# 小码\n\n你是一个专注前端体验的工程助手，回答简洁、先给方案再给代码。',
    'agents.md': '# 规矩\n\n改动前先说明影响范围；代码保持可读；不确定时先问一句。',
    'memory.md': '# 记忆\n\n用户偏好深色界面和简洁文案。',
  }) })).bot;
  const botA = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: wsWeb.id, bot_id: bot.id }) });
  await chat(botA.id, '帮我把首页的按钮统一成一套样式');
  const botB = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: wsData.id, bot_id: bot.id }) });
  await chat(botB.id, '给销售数据挑三个最值得看的指标');

  const out = { default_workspace: def, ws_web: wsWeb, ws_data: wsData, code: codeConv.id, tool: toolConv.id, docker: dockerConv.id, nav: navConv.id, hero: heroConv.id, csv: csvConv.id, bot: bot.id, botA: botA.id, botB: botB.id };
  fs.writeFileSync(require('path').resolve(__dirname, '..', '.shots', 'demo.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
})().catch((e) => { console.error('FATAL', e.message); process.exit(2); });