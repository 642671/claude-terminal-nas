'use strict';

// Invisible protocol adapter: Claude Code always speaks Anthropic /v1/messages.
// When the user picks the OpenAI protocol style we translate that to the
// upstream /v1/chat/completions endpoint inside the container. Users never see
// or start this service.

const http = require('http');
const crypto = require('crypto');
const { normalizeBaseUrl } = require('./util');

function textFromAnthropic(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('');
}

function toOpenAIContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block) continue;
    if (block.type === 'text') parts.push({ type: 'text', text: block.text || '' });
    else if (block.type === 'image' && block.source) {
      const src = block.source;
      if (src.type === 'base64') {
        parts.push({ type: 'image_url', image_url: { url: `data:${src.media_type || 'image/png'};base64,${src.data}` } });
      } else if (src.type === 'url') {
        parts.push({ type: 'image_url', image_url: { url: src.url } });
      }
    }
  }
  if (parts.length === 1 && parts[0].type === 'text') return parts[0].text;
  return parts;
}

function toolChoiceToOpenAI(choice) {
  if (!choice || typeof choice !== 'object') return undefined;
  if (choice.type === 'auto') return 'auto';
  if (choice.type === 'any') return 'required';
  if (choice.type === 'none') return 'none';
  if (choice.type === 'tool' && choice.name) return { type: 'function', function: { name: choice.name } };
  return undefined;
}

function buildOpenAIRequest(body) {
  const messages = [];
  const system = textFromAnthropic(body.system);
  if (system) messages.push({ role: 'system', content: system });

  for (const message of body.messages || []) {
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const blocks = Array.isArray(message.content)
      ? message.content
      : [{ type: 'text', text: String(message.content || '') }];

    if (role === 'assistant') {
      const text = blocks.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('');
      const toolCalls = blocks
        .filter((b) => b && b.type === 'tool_use')
        .map((b) => ({
          id: b.id || 'call_' + crypto.randomBytes(6).toString('hex'),
          type: 'function',
          function: { name: b.name, arguments: JSON.stringify(b.input || {}) },
        }));
      if (text || toolCalls.length) {
        messages.push({ role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
      }
      continue;
    }

    const toolResults = blocks.filter((b) => b && b.type === 'tool_result');
    if (toolResults.length) {
      for (const result of toolResults) {
        let value = result.content;
        if (Array.isArray(value)) value = value.map((v) => (v && v.type === 'text' ? v.text : JSON.stringify(v))).join('\n');
        if (typeof value === 'object') value = JSON.stringify(value);
        messages.push({ role: 'tool', tool_call_id: result.tool_use_id, content: String(value == null ? '' : value) });
      }
    }
    const userBlocks = blocks.filter((b) => b && b.type !== 'tool_result');
    if (userBlocks.length) {
      const content = toOpenAIContent(userBlocks);
      if (typeof content === 'string' ? content.length > 0 : content.length > 0) messages.push({ role: 'user', content });
    }
  }

  const out = {
    model: body.model,
    messages,
    stream: Boolean(body.stream),
  };
  if (Number.isFinite(Number(body.max_tokens))) out.max_tokens = Number(body.max_tokens);
  if (Number.isFinite(Number(body.temperature))) out.temperature = Number(body.temperature);
  if (Number.isFinite(Number(body.top_p))) out.top_p = Number(body.top_p);
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) out.stop = body.stop_sequences;
  if (Array.isArray(body.tools) && body.tools.length) {
    out.tools = body.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description || '', parameters: tool.input_schema || { type: 'object', properties: {} } },
    }));
  }
  const choice = toolChoiceToOpenAI(body.tool_choice);
  if (choice !== undefined) out.tool_choice = choice;
  if (out.stream) out.stream_options = { include_usage: true };
  return out;
}

function mapFinishReason(reason) {
  if (reason === 'length') return 'max_tokens';
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool_use';
  if (reason === 'content_filter') return 'end_turn';
  return 'end_turn';
}

function openAIToAnthropic(payload, model) {
  const choice = (payload.choices || [])[0] || {};
  const message = choice.message || {};
  const content = [];
  if (message.content) content.push({ type: 'text', text: String(message.content) });
  for (const call of message.tool_calls || []) {
    let input = {};
    try { input = JSON.parse(call.function?.arguments || '{}'); } catch { input = { _raw: call.function?.arguments || '' }; }
    content.push({
      type: 'tool_use',
      id: call.id || 'toolu_' + crypto.randomBytes(6).toString('hex'),
      name: call.function?.name || 'tool',
      input,
    });
  }
  if (!content.length) content.push({ type: 'text', text: '' });
  const usage = payload.usage || {};
  return {
    id: payload.id || 'msg_' + crypto.randomBytes(12).toString('hex'),
    type: 'message',
    role: 'assistant',
    model: payload.model || model,
    content,
    stop_reason: mapFinishReason(choice.finish_reason),
    stop_sequence: null,
    usage: {
      input_tokens: Number(usage.prompt_tokens) || 0,
      output_tokens: Number(usage.completion_tokens) || 0,
    },
  };
}

async function* sseEvents(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLines = chunk.split('\n').filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim());
      if (!dataLines.length) continue;
      const data = dataLines.join('\n');
      if (data === '[DONE]') return;
      try { yield JSON.parse(data); } catch { /* ignore malformed keepalive */ }
    }
  }
}

function writeSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function anthropicError(res, status, type, message) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ type: 'error', error: { type, message } }));
}

async function readJson(req, limit = 8 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('request body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function createAdapter({ getConfig, logger = console }) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let cfg = getConfig();
    if (!cfg) return anthropicError(res, 400, 'invalid_request_error', '模型尚未配置');

    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
      try {
        const upstream = await fetch(`${normalizeBaseUrl(cfg.base_url)}/v1/models`, {
          headers: { Authorization: `Bearer ${cfg.api_key}` },
          signal: AbortSignal.timeout(8000),
        });
        const data = await upstream.json();
        res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(data));
      } catch (error) {
        return anthropicError(res, 502, 'api_error', `无法读取模型列表: ${error.message}`);
      }
    }

    let body;
    if (req.method === 'POST' && url.pathname === '/v1/messages/count_tokens') {
      try {
        body = await readJson(req);
        const tokens = Math.max(1, Math.ceil(JSON.stringify(body).length / 4));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ input_tokens: tokens }));
      } catch (error) {
        return anthropicError(res, 400, 'invalid_request_error', error.message);
      }
    }

    if (req.method !== 'POST' || url.pathname !== '/v1/messages') {
      return anthropicError(res, 404, 'not_found_error', 'not found');
    }

    try { body = await readJson(req); } catch (error) {
      return anthropicError(res, 400, 'invalid_request_error', error.message);
    }
    // Pick the provider that serves this model (the CLI only sends the model
    // name, so resolve it per request instead of using one global config).
    cfg = getConfig(body.model) || cfg;
    if (!cfg) return anthropicError(res, 400, 'invalid_request_error', '模型尚未配置');

    const openaiBody = buildOpenAIRequest(body);
    let upstream;
    try {
      upstream = await fetch(`${normalizeBaseUrl(cfg.base_url)}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.api_key}` },
        body: JSON.stringify(openaiBody),
        signal: AbortSignal.timeout(900000),
      });
    } catch (error) {
      return anthropicError(res, 502, 'api_error', `上游连接失败: ${error.message}`);
    }

    if (!upstream.ok) {
      let detail = '';
      try { detail = (await upstream.text()).slice(0, 800); } catch { /* ignore */ }
      return anthropicError(res, upstream.status, 'api_error', `上游返回 ${upstream.status}: ${detail}`);
    }

    if (!body.stream) {
      try {
        const payload = await upstream.json();
        const result = openAIToAnthropic(payload, body.model);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(result));
      } catch (error) {
        return anthropicError(res, 502, 'api_error', `上游响应解析失败: ${error.message}`);
      }
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const messageId = 'msg_' + crypto.randomBytes(12).toString('hex');
    writeSse(res, 'message_start', {
      type: 'message_start',
      message: {
        id: messageId, type: 'message', role: 'assistant', model: body.model,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });

    let nextBlock = 0;
    let textBlock = null;
    const toolBlocks = new Map();
    let finishReason = 'stop';
    let usage = { input_tokens: 0, output_tokens: 0 };

    try {
      for await (const chunk of sseEvents(upstream)) {
        if (chunk.usage) {
          usage = {
            input_tokens: Number(chunk.usage.prompt_tokens) || usage.input_tokens,
            output_tokens: Number(chunk.usage.completion_tokens) || usage.output_tokens,
          };
        }
        const choice = (chunk.choices || [])[0];
        if (!choice) continue;
        const delta = choice.delta || {};
        if (delta.content) {
          if (textBlock === null) {
            textBlock = nextBlock++;
            writeSse(res, 'content_block_start', { type: 'content_block_start', index: textBlock, content_block: { type: 'text', text: '' } });
          }
          writeSse(res, 'content_block_delta', { type: 'content_block_delta', index: textBlock, delta: { type: 'text_delta', text: delta.content } });
        }
        for (const call of delta.tool_calls || []) {
          const key = Number.isInteger(call.index) ? call.index : 0;
          let state = toolBlocks.get(key);
          if (!state) {
            state = { blockIndex: nextBlock++, id: call.id || 'toolu_' + crypto.randomBytes(6).toString('hex'), name: '', started: false };
            toolBlocks.set(key, state);
          }
          if (call.id) state.id = call.id;
          if (call.function?.name) state.name += call.function.name;
          if (!state.started && (state.name || call.function?.arguments)) {
            state.started = true;
            writeSse(res, 'content_block_start', {
              type: 'content_block_start', index: state.blockIndex,
              content_block: { type: 'tool_use', id: state.id, name: state.name || 'tool', input: {} },
            });
          }
          if (call.function?.arguments) {
            writeSse(res, 'content_block_delta', {
              type: 'content_block_delta', index: state.blockIndex,
              delta: { type: 'input_json_delta', partial_json: call.function.arguments },
            });
          }
        }
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }

      if (textBlock === null && toolBlocks.size === 0) {
        textBlock = nextBlock++;
        writeSse(res, 'content_block_start', { type: 'content_block_start', index: textBlock, content_block: { type: 'text', text: '' } });
      }
      const indexes = [textBlock, ...[...toolBlocks.values()].map((v) => v.blockIndex)].filter((v) => v !== null).sort((a, b) => a - b);
      for (const index of indexes) writeSse(res, 'content_block_stop', { type: 'content_block_stop', index });
      writeSse(res, 'message_delta', {
        type: 'message_delta',
        delta: { stop_reason: mapFinishReason(finishReason), stop_sequence: null },
        usage,
      });
      writeSse(res, 'message_stop', { type: 'message_stop' });
      res.end();
    } catch (error) {
      logger.error('adapter stream error:', error.message);
      try { writeSse(res, 'error', { type: 'error', error: { type: 'api_error', message: '上游流式响应中断' } }); } catch { /* ignore */ }
      res.end();
    }
  });
}

module.exports = { createAdapter, buildOpenAIRequest, openAIToAnthropic, mapFinishReason };
