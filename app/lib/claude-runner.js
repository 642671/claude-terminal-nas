'use strict';

const { spawn } = require('child_process');
const readline = require('readline');
const { redact } = require('./util');

const EFFORT_THINKING = {
  low: 1024,
  medium: 4096,
  high: 8192,
  xhigh: 16384,
  max: 31999,
};

const DEFAULT_CONTEXT_LIMIT = 200000;

function normalizeEffort(value) {
  const effort = String(value || '').toLowerCase();
  return Object.prototype.hasOwnProperty.call(EFFORT_THINKING, effort) ? effort : 'medium';
}

function parseToolInput(raw, fallback = {}) {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}

function usageFromResult(result) {
  const usage = result?.usage || {};
  const modelUsage = result?.modelUsage && typeof result.modelUsage === 'object'
    ? Object.values(result.modelUsage)[0] || {}
    : {};
  const pick = (name) => Number(usage[name] ?? modelUsage[name]) || 0;
  const input = pick('input_tokens');
  const output = pick('output_tokens');
  const cacheRead = pick('cache_read_input_tokens');
  const cacheCreate = pick('cache_creation_input_tokens');
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreate,
    used: input + cacheRead + cacheCreate,
    limit: DEFAULT_CONTEXT_LIMIT,
    cost_usd: Number(result?.total_cost_usd) || 0,
    duration_ms: Number(result?.duration_ms) || 0,
  };
}

function runTurn({ prompt, model, effort, sessionId, newSessionId, claudeBinary, cwd, env, onEvent, supportsEffort, appendSystemPrompt }) {
  const level = normalizeEffort(effort);
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode', 'bypassPermissions',
    '--model', model,
  ];
  if (supportsEffort) args.push('--effort', level);
  if (appendSystemPrompt) args.push('--append-system-prompt', String(appendSystemPrompt).slice(0, 60000));
  if (sessionId) args.push('--resume', sessionId);
  else if (newSessionId) args.push('--session-id', newSessionId);

  const child = spawn(claudeBinary, args, {
    cwd,
    env: {
      ...process.env,
      ...env,
      CLAUDE_WORKDIR: cwd,
      CC_EFFORT_THINKING: String(EFFORT_THINKING[level]),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stopped = false;
  let text = '';
  let sawPartialText = false;
  let stderrTail = '';
  let resultEvent = null;
  let detectedSession = sessionId || null;
  let detectedModel = model;
  const tools = [];
  const toolsById = new Map();
  const blockTools = new Map();
  const pendingAssistantText = new Map();

  const emit = (event) => {
    try { onEvent(event); } catch { /* client went away */ }
  };

  function appendText(value) {
    if (!value) return;
    text += value;
    emit({ t: 'text', v: value });
  }

  function startTool(block, index) {
    const tool = { id: block.id, name: block.name || 'tool', input: block.input || {}, result: null, is_error: false };
    tools.push(tool);
    if (tool.id) toolsById.set(tool.id, tool);
    if (Number.isInteger(index)) blockTools.set(index, { tool, raw: '' });
    emit({ t: 'tool_start', id: tool.id, name: tool.name, input: tool.input });
    return tool;
  }

  function finishTool(index, block) {
    const state = blockTools.get(index);
    if (state) {
      if (state.raw) state.tool.input = parseToolInput(state.raw, state.tool.input || {});
      emit({ t: 'tool_end', id: state.tool.id, name: state.tool.name, input: state.tool.input });
      blockTools.delete(index);
    } else if (block && block.type === 'tool_use' && !toolsById.has(block.id)) {
      const tool = startTool(block, index);
      emit({ t: 'tool_end', id: tool.id, name: tool.name, input: tool.input });
    }
  }

  function handleStreamEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'message_start') {
      detectedModel = event.message?.model || detectedModel;
      return;
    }
    if (event.type === 'content_block_start') {
      const block = event.content_block || {};
      if (block.type === 'tool_use') startTool(block, event.index);
      return;
    }
    if (event.type === 'content_block_delta') {
      const delta = event.delta || {};
      if (delta.type === 'text_delta') {
        sawPartialText = true;
        appendText(delta.text || '');
      } else if (delta.type === 'input_json_delta') {
        const state = blockTools.get(event.index);
        if (state) {
          state.raw += delta.partial_json || '';
          emit({ t: 'tool_delta', id: state.tool.id, partial: delta.partial_json || '' });
        }
      }
      return;
    }
    if (event.type === 'content_block_stop') {
      finishTool(event.index, null);
    }
  }

  function handleAssistantMessage(message) {
    const blocks = Array.isArray(message?.content) ? message.content : [];
    for (const block of blocks) {
      if (!block) continue;
      if (block.type === 'text' && block.text) {
        if (!sawPartialText) appendText(block.text);
      } else if (block.type === 'tool_use') {
        if (!toolsById.has(block.id)) {
          const tool = startTool(block, undefined);
          emit({ t: 'tool_end', id: tool.id, name: tool.name, input: tool.input });
        }
      }
    }
  }

  function handleUserMessage(message) {
    const blocks = Array.isArray(message?.content) ? message.content : [];
    for (const block of blocks) {
      if (!block || block.type !== 'tool_result') continue;
      const tool = toolsById.get(block.tool_use_id);
      let content = block.content;
      if (Array.isArray(content)) content = content.map((item) => (item && item.type === 'text' ? item.text : JSON.stringify(item))).join('\n');
      if (typeof content === 'object') content = JSON.stringify(content);
      const payload = String(content == null ? '' : content);
      if (tool) { tool.result = payload; tool.is_error = Boolean(block.is_error); }
      emit({ t: 'tool_result', id: block.tool_use_id, content: payload, is_error: Boolean(block.is_error) });
    }
  }

  function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { return; }
    if (obj.session_id && !detectedSession) {
      detectedSession = obj.session_id;
      emit({ t: 'session', id: detectedSession });
    }
    if (obj.type === 'system') {
      if (obj.model) detectedModel = obj.model;
      if (obj.subtype === 'init') {
        emit({ t: 'init', session: obj.session_id || null, model: obj.model || model, tools: Array.isArray(obj.tools) ? obj.tools.length : 0 });
      } else if (obj.subtype === 'compact_boundary') {
        emit({ t: 'notice', message: '上下文已自动压缩' });
      }
      return;
    }
    if (obj.type === 'stream_event') return handleStreamEvent(obj.event);
    if (obj.type === 'assistant') return handleAssistantMessage(obj.message);
    if (obj.type === 'user') return handleUserMessage(obj.message);
    if (obj.type === 'result') {
      resultEvent = obj;
      if (!text && obj.result) appendText(String(obj.result));
    }
  }

  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', handleLine);
  child.stderr.on('data', (chunk) => {
    const value = chunk.toString('utf8');
    stderrTail = (stderrTail + value).slice(-4000);
  });

  child.stdin.on('error', () => { /* child exited early */ });
  child.stdin.write(prompt);
  child.stdin.end();

  const done = new Promise((resolve) => {
    child.on('error', (error) => {
      emit({ t: 'error', message: `无法启动 Claude Code: ${error.message}` });
      resolve({ code: 127, stopped, text, tools, usage: null, sessionId: detectedSession, model: detectedModel, error: error.message });
    });
    child.on('exit', (code, signal) => {
      const usage = resultEvent ? usageFromResult(resultEvent) : null;
      if (usage) emit({ t: 'usage', ...usage });
      if (!stopped && !resultEvent && code !== 0) {
        const detail = stderrTail.trim().split('\n').slice(-6).join('\n');
        emit({ t: 'error', message: `Claude Code 退出（${code}）：${redact(detail || '无输出')}` });
      }
      resolve({
        code: code == null ? (signal ? 143 : 1) : code,
        signal,
        stopped,
        text,
        tools,
        usage,
        sessionId: resultEvent?.session_id || detectedSession,
        model: resultEvent?.model || detectedModel,
        cost: Number(resultEvent?.total_cost_usd) || 0,
        duration: Number(resultEvent?.duration_ms) || 0,
        error: !stopped && !resultEvent && code !== 0 ? redact(stderrTail.trim()) : null,
      });
    });
    child.stopTurn = () => {
      stopped = true;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 4000).unref();
    };
  });

  return { child, done };
}

module.exports = { runTurn, normalizeEffort, usageFromResult, EFFORT_THINKING, DEFAULT_CONTEXT_LIMIT };
