#!/usr/bin/env node
'use strict';

// Deterministic mock model provider used only by the acceptance tests.
// It speaks both Anthropic /v1/messages and OpenAI /v1/chat/completions.

const http = require('http');

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

function cleanUserText(text) {
  return String(text || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/<environment>[\s\S]*?<\/environment>/g, ' ')
    .replace(/<bot-context>[\s\S]*?<\/bot-context>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function lastUserText(messages = []) {
  const candidates = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== 'user') continue;
    let text = '';
    if (typeof message.content === 'string') text = message.content;
    else if (Array.isArray(message.content)) text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const clean = cleanUserText(text);
    if (!clean || clean === '(no content)' || clean.startsWith('# Environment')) continue;
    candidates.push(clean);
  }
  return candidates[0] || '';
}

function realisticUsage(plan, body) {
  const input = Math.max(900, Math.round(JSON.stringify(body.messages || []).length / 3));
  const output = Math.max(24, Math.round(String(plan.text || '').length / 3));
  return { ...plan, usage: { input_tokens: input, output_tokens: output } };
}

function hasToolResult(messages = []) {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'user' || !Array.isArray(last.content)) return false;
  const lastBlock = last.content[last.content.length - 1];
  return Boolean(lastBlock && lastBlock.type === 'tool_result');
}

function systemText(body) {
  const system = body && body.system;
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) return system.map((block) => block.text || '').join('\n');
  return '';
}

function rawLastUserText(messages = []) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== 'user') continue;
    const text = typeof message.content === 'string'
      ? message.content
      : (Array.isArray(message.content) ? message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '');
    if (text.trim()) return text;
  }
  return '';
}

function markerPrefix(body) {
  const system = `${systemText(body)}\n${rawLastUserText(body.messages)}`;
  const marks = [];
  if (system.includes('SOUL-MARKER')) marks.push('SOUL-MARKER');
  if (system.includes('AGENTS-MARKER')) marks.push('AGENTS-MARKER');
  if (system.includes('MEMORY-MARKER')) marks.push('MEMORY-MARKER');
  return { system, prefix: marks.length ? `[${marks.join('+')}] ` : '' };
}

function plan(body) {
  const text = lastUserText(body.messages);
  const { system, prefix } = markerPrefix(body);
  if (hasToolResult(body.messages)) {
    const result = body.messages
      .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
      .filter((block) => block.type === 'tool_result')
      .map((block) => (Array.isArray(block.content) ? block.content.map((c) => c.text || '').join('') : String(block.content || '')))
      .join('\n');
    return { text: `${prefix}工具调用完成。结果：${result.slice(0, 300) || '（空）'}`, usage: { input_tokens: 88, output_tokens: 24 } };
  }
  if (/记住|记下来|self-edit/i.test(text)) {
    const dir = system.match(/你的档案目录是\s*(\/[^\s，。]+)/);
    if (dir) {
      const memory = `${dir[1]}/MEMORY.md`;
      return {
        tool: { id: 'toolu_mock_memory', name: 'Bash', input: { command: `printf "\\nMEMORY-MARKER-SELF\\n" >> '${memory}' && tail -n 2 '${memory}'`, description: 'Append bot memory' } },
        usage: { input_tokens: 44, output_tokens: 20 },
      };
    }
  }
  if (/工具|目录|命令|tool/i.test(text)) {
    return {
      tool: { id: 'toolu_mock_1', name: 'Bash', input: { command: 'printf "hello-from-workspace\\n" > ./mock-tool.txt && pwd && ls -1 .', description: 'Show and list current workspace' } },
      usage: { input_tokens: 42, output_tokens: 18 },
    };
  }
  if (/慢|slow/i.test(text)) {
    return { text: '这是一个慢速回复，用来测试停止按钮。'.repeat(30), slow: true, usage: { input_tokens: 30, output_tokens: 90 } };
  }
  if (/代码|code|python/i.test(text)) {
    return {
      text: '下面是一段示例代码：\n\n```python\ndef greet(name):\n    return f"你好，{name}！"\n\nprint(greet("NAS"))\n```\n\n它定义了一个问候函数，并打印结果。',
      usage: { input_tokens: 36, output_tokens: 48 },
    };
  }
  return { text: `${prefix}你好，我是 mock 模型。你刚才说：${text || '（空）'}`, usage: { input_tokens: 21, output_tokens: 16 } };
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function handleAnthropic(req, res) {
  const body = await readBody(req);
  if (process.env.MOCK_DEBUG) console.log('ANTHROPIC_TEXT', JSON.stringify(lastUserText(body.messages)).slice(0, 240));
  if (process.env.MOCK_DEBUG) console.log('SYSTEM_FLAGS', ['SOUL-MARKER', 'AGENTS-MARKER', 'MEMORY-MARKER'].map((m) => `${m}:${systemText(body).includes(m)}`).join(' '), 'len:' + systemText(body).length);
  if (process.env.MOCK_DEBUG) { const last = (body.messages || [])[(body.messages || []).length - 1]; console.log('LAST_MSG', last && last.role, JSON.stringify(last && last.content).slice(0, 160)); }
  if (req.url.startsWith('/v1/messages/count_tokens')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ input_tokens: 32 }));
  }
  const p = realisticUsage(plan(body), body);
  if (!body.stream) {
    const content = p.tool
      ? [{ type: 'tool_use', id: p.tool.id, name: p.tool.name, input: p.tool.input }]
      : [{ type: 'text', text: p.text }];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      id: 'msg_mock', type: 'message', role: 'assistant', model: body.model,
      content, stop_reason: p.tool ? 'tool_use' : 'end_turn', stop_sequence: null, usage: p.usage,
    }));
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  sse(res, 'message_start', {
    type: 'message_start',
    message: { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: p.usage.input_tokens, output_tokens: 0 } },
  });
  if (p.tool) {
    sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: p.tool.id, name: p.tool.name, input: {} } });
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(p.tool.input) } });
    sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
    sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: p.usage.output_tokens } });
    sse(res, 'message_stop', { type: 'message_stop' });
    return res.end();
  }
  sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  const chunks = p.slow ? p.text.match(/[\s\S]{1,12}/g) : p.text.match(/[\s\S]{1,9}/g);
  for (const chunk of chunks || []) {
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunk } });
    if (p.slow) await new Promise((resolve) => setTimeout(resolve, 180));
  }
  sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
  sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: p.usage.output_tokens } });
  sse(res, 'message_stop', { type: 'message_stop' });
  res.end();
}

async function handleOpenAI(req, res) {
  const body = await readBody(req);
  if (process.env.MOCK_DEBUG) console.log('OPENAI_TAIL', JSON.stringify((body.messages || []).slice(-4)).slice(0, 4000));
  const p = realisticUsage(plan({ messages: body.messages || [], model: body.model }), { messages: body.messages || [] });
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      id: 'chatcmpl_mock', object: 'chat.completion', model: body.model,
      choices: [{ index: 0, message: p.tool
        ? { role: 'assistant', content: null, tool_calls: [{ id: p.tool.id, type: 'function', function: { name: p.tool.name, arguments: JSON.stringify(p.tool.input) } }] }
        : { role: 'assistant', content: p.text }, finish_reason: p.tool ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: p.usage.input_tokens, completion_tokens: p.usage.output_tokens, total_tokens: p.usage.input_tokens + p.usage.output_tokens },
    }));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  if (p.tool) {
    res.write(`data: ${JSON.stringify({ id: 'chatcmpl_mock', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: p.tool.id, type: 'function', function: { name: p.tool.name, arguments: '' } }] } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'chatcmpl_mock', model: body.model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(p.tool.input) } }] } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'chatcmpl_mock', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: p.usage.input_tokens, completion_tokens: p.usage.output_tokens } })}\n\n`);
  } else {
    for (const chunk of p.text.match(/[\s\S]{1,9}/g) || []) {
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl_mock', model: body.model, choices: [{ index: 0, delta: { content: chunk } }] })}\n\n`);
      if (p.slow) await new Promise((resolve) => setTimeout(resolve, 180));
    }
    res.write(`data: ${JSON.stringify({ id: 'chatcmpl_mock', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: p.usage.input_tokens, completion_tokens: p.usage.output_tokens } })}\n\n`);
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

function createMockServer() {
  return http.createServer((req, res) => {
    try {
      if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-claude' }, { id: 'mock-large' }] }));
      }
      if (req.method === 'POST' && req.url.startsWith('/v1/chat/completions')) return handleOpenAI(req, res);
      if (req.method === 'POST' && req.url.startsWith('/v1/messages')) return handleAnthropic(req, res);
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.MOCK_PORT || 19190);
  createMockServer().listen(port, '0.0.0.0', () => {
    console.log(`mock upstream listening on 0.0.0.0:${port}`);
  });
}

module.exports = { createMockServer };
