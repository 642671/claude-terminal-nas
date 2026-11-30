'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-terminal-test-'));
process.env.DATA_DIR = temp;

const util = require('../app/lib/util');
const { ensureLayout, saveConfig, loadConfig, publicConfig, getPassword } = require('../app/lib/config');
const db = require('../app/lib/db');
const { buildOpenAIRequest, openAIToAnthropic } = require('../app/lib/openai-adapter');
const { createMockServer } = require('./mock-upstream');

test('normalizeBaseUrl strips /v1 and /v1/messages', () => {
  assert.equal(util.normalizeBaseUrl('https://api.example.com/'), 'https://api.example.com');
  assert.equal(util.normalizeBaseUrl('https://api.example.com/v1'), 'https://api.example.com');
  assert.equal(util.normalizeBaseUrl('https://api.example.com/v1/messages'), 'https://api.example.com');
  assert.throws(() => util.normalizeBaseUrl('api.example.com'));
});

test('maskKey and redact never reveal the full secret', () => {
  const key = 'sk-verysecret1234abcd';
  const masked = util.maskKey(key);
  assert.ok(masked.includes('****'));
  assert.ok(!masked.includes('verysecret'));
  const line = util.redact(`key=${key} Authorization: Bearer ${key} x-api-key: ${key}`, [key]);
  assert.ok(!line.includes(key));
  assert.ok(!line.includes('verysecret'));
});

test('config persists with 600 permissions and masks the key', () => {
  ensureLayout();
  saveConfig({ base_url: 'https://api.example.com/v1', api_key: 'sk-test-abcdefgh', model: 'm1', style: 'anthropic' });
  const cfg = loadConfig();
  assert.equal(cfg.base_url, 'https://api.example.com');
  assert.equal(cfg.style, 'anthropic');
  assert.equal(publicConfig().key_masked, 'sk-****efgh');
  if (process.platform !== 'win32') {
    const mode = fs.statSync(path.join(temp, 'config.json')).mode & 0o777;
    assert.equal(mode, 0o600);
  }
  assert.ok(getPassword().length >= 12);
  if (process.platform !== 'win32') {
    const passMode = fs.statSync(path.join(temp, '.access_password')).mode & 0o777;
    assert.equal(passMode, 0o600);
  }
});

test('database keeps conversations, messages and usage', () => {
  db.open();
  const a = db.createConversation();
  const b = db.createConversation();
  db.maybeTitle(a.id, '第一个会话');
  db.addMessage(a.id, { role: 'user', content: 'hello', model: 'm1', effort: 'high' });
  const assistant = db.addMessage(a.id, {
    role: 'assistant', content: 'hi', model: 'm1', effort: 'high',
    tools: [{ id: 't1', name: 'Bash', input: { command: 'ls' }, result: 'a.txt', is_error: false }],
    usage: { used: 100, limit: 200000 },
  });
  assert.equal(db.listConversations().length >= 2, true);
  assert.equal(db.getConversation(a.id).title, '第一个会话');
  const messages = db.listMessages(a.id);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].tools[0].name, 'Bash');
  assert.equal(messages[1].usage.used, 100);
  assert.equal(assistant.id, messages[1].id);
  db.renameConversation(b.id, '第二个');
  assert.equal(db.getConversation(b.id).title, '第二个');
  db.deleteConversation(b.id);
  assert.equal(db.getConversation(b.id), null);
  db.updateConversationState(a.id, { claude_session_id: 'sess-1', last_usage: { used: 123, limit: 200000 } });
  assert.equal(db.getConversation(a.id).claude_session_id, 'sess-1');
  assert.equal(db.getConversation(a.id).last_usage.used, 123);
});

test('Anthropic -> OpenAI request mapping keeps tools and tool results', () => {
  const body = {
    model: 'm1', max_tokens: 1024, stream: true,
    system: 'be nice',
    messages: [
      { role: 'user', content: 'list files' },
      { role: 'assistant', content: [
        { type: 'text', text: 'ok' },
        { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } },
      ] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'a.txt' },
        { type: 'text', text: 'continue' },
      ] },
    ],
    tools: [{ name: 'Bash', description: 'run', input_schema: { type: 'object' } }],
    tool_choice: { type: 'auto' },
  };
  const out = buildOpenAIRequest(body);
  assert.equal(out.messages[0].role, 'system');
  assert.equal(out.messages[2].tool_calls[0].function.name, 'Bash');
  assert.equal(out.messages[3].role, 'tool');
  assert.equal(out.messages[3].tool_call_id, 'toolu_1');
  assert.equal(out.messages[4].content, 'continue');
  assert.equal(out.tools[0].function.name, 'Bash');
  assert.equal(out.tool_choice, 'auto');
});

test('OpenAI response -> Anthropic blocks incl. tool_use', () => {
  const result = openAIToAnthropic({
    id: 'x', model: 'm1', usage: { prompt_tokens: 10, completion_tokens: 5 },
    choices: [{ finish_reason: 'tool_calls', message: { content: 'thinking', tool_calls: [{ id: 'c1', function: { name: 'Bash', arguments: '{"command":"pwd"}' } }] } }],
  }, 'm1');
  assert.equal(result.content[0].type, 'text');
  assert.equal(result.content[1].type, 'tool_use');
  assert.equal(result.content[1].input.command, 'pwd');
  assert.equal(result.stop_reason, 'tool_use');
  assert.equal(result.usage.input_tokens, 10);
});

test('adapter streams OpenAI text as Anthropic SSE', async () => {
  const mock = createMockServer();
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const port = mock.address().port;
  const { createAdapter } = require('../app/lib/openai-adapter');
  const adapter = createAdapter({ getConfig: () => ({ base_url: `http://127.0.0.1:${port}`, api_key: 'k', model: 'm1', style: 'openai' }) });
  try {
    await new Promise((resolve) => adapter.listen(0, '127.0.0.1', resolve));
    const response = await fetch(`http://127.0.0.1:${adapter.address().port}/v1/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'm1', stream: true, max_tokens: 32, messages: [{ role: 'user', content: 'hello adapter' }] }),
    });
    const raw = await response.text();
    assert.equal(response.status, 200);
    assert.ok(raw.includes('content_block_delta'));
    const text = raw.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)))
      .filter((event) => event.type === 'content_block_delta').map((event) => event.delta.text || '').join('');
    assert.ok(text.includes('你好，我是 mock 模型'));
    assert.ok(raw.includes('message_stop'));
  } finally {
    await new Promise((resolve) => adapter.close(resolve));
    await new Promise((resolve) => mock.close(resolve));
  }
});

test.after(() => db.close());
