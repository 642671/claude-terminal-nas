'use strict';

const BASE = process.env.CC_BASE || 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
let cookie = '';
const results = [];
let failures = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

async function req(path, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  if (cookie) headers.cookie = cookie;
  const response = await fetch(BASE + path, { ...options, headers });
  const type = response.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${JSON.stringify(data)}`);
  return data;
}

function parseNdjson(text) {
  return text.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => JSON.parse(line));
}

async function chat(conversationId, message, extra = {}) {
  const response = await fetch(BASE + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ conversation_id: conversationId, message, ...extra }),
    signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) throw new Error(`chat -> ${response.status} ${await response.text()}`);
  const events = parseNdjson(await response.text());
  return {
    events,
    saved: events.find((event) => event.t === 'saved')?.message || null,
    done: events.find((event) => event.t === 'done') || null,
    conversation: events.find((event) => event.t === 'conversation')?.conversation || null,
  };
}

async function main() {
  const login = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASS }),
  });
  check('login', login.ok, String(login.status));
  cookie = (login.headers.getSetCookie() || []).map((value) => value.split(';')[0]).join('; ');
  const info = await req('/api/state');
  check('state configured + claude version', info.configured && info.claude_version !== 'unknown', info.config?.model);

  const tag = Date.now().toString(36).slice(-5);
  const wsA = (await req('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: `验收A-${tag}` }) })).workspace;
  const wsB = (await req('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: `验收B-${tag}` }) })).workspace;
  check('create workspaces A/B', wsA.slug !== wsB.slug, `${wsA.slug} / ${wsB.slug}`);

  // #13 workspace isolation
  const convA = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: wsA.id }) });
  const convB = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: wsB.id }) });
  const replyA = await chat(convA.id, 'A 工作区你好');
  const replyB = await chat(convB.id, `B 工作区你好 ${tag}`);
  const afterA = await req(`/api/conversations/${convA.id}/messages`);
  const afterB = await req(`/api/conversations/${convB.id}/messages`);
  check('#13 workspace conversations separate sessions', afterA.conversation.claude_session_id && afterA.conversation.claude_session_id !== afterB.conversation.claude_session_id, `${afterA.conversation.claude_session_id} vs ${afterB.conversation.claude_session_id}`);
  check('#13 history does not leak across workspaces', afterA.data.every((m) => !m.content.includes(tag)) && afterB.data.some((m) => m.content.includes(tag)), `A=${afterA.data.length} B=${afterB.data.length}`);

  // tool calls run in the conversation workspace
  const toolA = await chat(convA.id, '跑个工具看看当前目录');
  const toolResult = toolA.saved?.tools?.[0]?.result || '';
  check('#13 tool cwd = workspace A', toolResult.includes(`/data/workspaces/${wsA.slug}`), toolResult.slice(0, 120).replace(/\n/g, ' '));

  // #14 sort modes
  const recent = (await req('/api/conversations?sort=recent&limit=200')).data;
  const created = (await req('/api/conversations?sort=created')).data;
  const grouped = (await req('/api/conversations?sort=group')).data;
  const descending = (key) => recent.every((item, index) => index === 0 || String(recent[index - 1][key]) >= String(item[key]));
  check('#14 sort=recent desc', descending('updated_at'));
  check('#14 sort=created desc', created.every((item, index) => index === 0 || String(created[index - 1].created_at) >= String(item.created_at)));
  const groupNames = grouped.map((item) => item.workspace_name || '');
  check('#14 sort=group by workspace', groupNames.every((name, index) => index === 0 || groupNames[index - 1] <= name), groupNames.slice(0, 4).join(' | '));

  // #15 bot with SOUL / AGENTS in two workspaces
  const bot = (await req('/api/bots', { method: 'POST', body: JSON.stringify({
    name: `助手-${tag}`, color: '#5B8CFF', default_workspace_id: wsA.id,
    'soul.md': '# 身份\n\nSOUL-MARKER\n你是安静的代码助手。',
    'agents.md': '# 规矩\n\nAGENTS-MARKER\n回答简洁。',
    'memory.md': '# 记忆\n\n初始记忆。',
  }) })).bot;
  const botA = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: wsA.id, bot_id: bot.id }) });
  const botB = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: wsB.id, bot_id: bot.id }) });
  const botReplyA = await chat(botA.id, 'Bot 在 A');
  const botReplyB = await chat(botB.id, `Bot 在 B ${tag}`);
  const botAfterA = await req(`/api/conversations/${botA.id}/messages`);
  const botAfterB = await req(`/api/conversations/${botB.id}/messages`);
  check('#15 bot SOUL+AGENTS applied in A', (botReplyA.saved?.content || '').includes('SOUL-MARKER') && (botReplyA.saved?.content || '').includes('AGENTS-MARKER'), (botReplyA.saved?.content || '').slice(0, 70));
  check('#15 bot SOUL+AGENTS applied in B', (botReplyB.saved?.content || '').includes('SOUL-MARKER') && (botReplyB.saved?.content || '').includes('AGENTS-MARKER'), (botReplyB.saved?.content || '').slice(0, 70));
  check('#15 bot A/B contexts separate', botAfterA.conversation.claude_session_id !== botAfterB.conversation.claude_session_id && botAfterA.data.every((m) => !m.content.includes(tag)) && botAfterB.data.some((m) => m.content.includes(tag)));

  // #18 bot edits its own MEMORY.md
  const beforeFiles = (await req(`/api/bots/${bot.id}/files`)).files;
  await chat(botA.id, '记住：我喜欢简洁的答案');
  const afterFiles = (await req(`/api/bots/${bot.id}/files`)).files;
  const memoryChanged = (afterFiles['MEMORY.md'] || '').includes('MEMORY-MARKER-SELF');
  const memoryReply = await chat(botA.id, '你的记忆里有什么');
  check('#18 bot writes MEMORY.md with its file tool', memoryChanged && !(beforeFiles['MEMORY.md'] || '').includes('MEMORY-MARKER-SELF'));
  check('#18 next turn reflects new MEMORY', (memoryReply.saved?.content || '').includes('MEMORY-MARKER'), (memoryReply.saved?.content || '').slice(0, 70));

  // #16 move B conversation to A, keep history and session, new cwd
  const moveSession = botAfterB.conversation.claude_session_id;
  const moved = await req(`/api/conversations/${botB.id}`, { method: 'PATCH', body: JSON.stringify({ workspace_id: wsA.id }) });
  check('#16 move keeps workspace + session id', moved.workspace_id === wsA.id && moved.claude_session_id === moveSession, `${moved.workspace_name} / ${moved.claude_session_id}`);
  const movedMessages = await req(`/api/conversations/${botB.id}/messages`);
  check('#16 move leaves visible system note and history', movedMessages.data.some((m) => m.role === 'system' && m.content.includes(wsA.name)) && movedMessages.data.some((m) => m.content.includes(tag)));
  const movedTool = await chat(botB.id, '跑个工具确认工作目录');
  check('#16 after move cwd is A, history retained', (movedTool.saved?.tools?.[0]?.result || '').includes(`/data/workspaces/${wsA.slug}`) && (movedTool.saved?.content || '').includes('工具调用完成'), (movedTool.saved?.tools?.[0]?.result || '').slice(0, 90).replace(/\n/g, ' '));

  // #17 assign an old no-bot conversation
  const plain = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: wsB.id }) });
  const plainFirst = await chat(plain.id, '普通会话你好');
  check('#17 plain conversation started without bot', !(plainFirst.saved?.content || '').includes('SOUL-MARKER'));
  const assigned = await req(`/api/conversations/${plain.id}`, { method: 'PATCH', body: JSON.stringify({ bot_id: bot.id }) });
  const assignedReply = await chat(plain.id, '现在我是谁');
  check('#17 assigning bot applies instructions immediately', assigned.bot_id === bot.id && (assignedReply.saved?.content || '').includes('SOUL-MARKER') && (assignedReply.saved?.content || '').includes('AGENTS-MARKER'), (assignedReply.saved?.content || '').slice(0, 70));

  // #19 delete workspace, archive conversations, leave others alone
  const wsC = (await req('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: `待删-${tag}` }) })).workspace;
  const convC = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: wsC.id }) });
  await chat(convC.id, '待删工作区里的会话');
  const aBefore = (await req(`/api/conversations/${convA.id}/messages`)).data.length;
  const deleted = await req(`/api/workspaces/${wsC.id}`, { method: 'DELETE' });
  const archivedConv = await req(`/api/conversations/${convC.id}/messages`);
  const aAfter = (await req(`/api/conversations/${convA.id}/messages`)).data.length;
  const allWs = (await req('/api/workspaces')).data;
  check('#19 delete workspace archives conversations', deleted.archived === 1 && archivedConv.conversation.workspace_id !== wsC.id && archivedConv.data.some((m) => m.meta?.archived));
  check('#19 other workspace untouched', aBefore === aAfter && !allWs.some((w) => w.id === wsC.id), `A messages ${aBefore}->${aAfter}`);

  // cleanup acceptance objects, keep the app usable
  await req(`/api/conversations/${convA.id}`, { method: 'DELETE' });
  await req(`/api/conversations/${convB.id}`, { method: 'DELETE' });
  await req(`/api/bots/${bot.id}`, { method: 'DELETE' });

  console.log(`\nSUMMARY ${results.filter((r) => r.ok).length}/${results.length} passed, ${failures} failed`);
  if (failures) process.exitCode = 1;
}

main().catch((error) => { console.error('FATAL', error.message); process.exit(2); });
