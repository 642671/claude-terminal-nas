#!/usr/bin/env node
'use strict';

// Launcher for the real Claude Code binary. It is the only path through which
// the CLI is started, so an unconfigured install can never fall through to
// Anthropic's official login flow.

const { spawn } = require('child_process');
const path = require('path');
const { loadConfig, ensureLayout, HOME_DIR, WORKSPACES_DIR } = require('./lib/config');
const { normalizeBaseUrl } = require('./lib/util');

const REAL_BINARY = process.env.CLAUDE_REAL_BINARY || '/usr/local/bin/claude-real';
const args = process.argv.slice(2);
const DEFAULT_WORKDIR = path.join(WORKSPACES_DIR, 'default');

function run(binaryArgs, extraEnv = {}) {
  ensureLayout();
  const env = {
    ...process.env,
    ...extraEnv,
    HOME: HOME_DIR,
    TERM: process.env.TERM || 'xterm-256color',
    COLORTERM: process.env.COLORTERM || 'truecolor',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_BUG_COMMAND: '1',
    DISABLE_NON_ESSENTIAL_MODEL_CALLS: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DO_NOT_TRACK: '1',
  };
  delete env.ANTHROPIC_API_KEY;
  const child = spawn(REAL_BINARY, binaryArgs, {
    stdio: 'inherit',
    env,
    cwd: process.env.CLAUDE_WORKDIR || DEFAULT_WORKDIR,
  });
  const forward = (signal) => {
    try { child.kill(signal); } catch { /* ignore */ }
  };
  process.on('SIGINT', () => forward('SIGINT'));
  process.on('SIGTERM', () => forward('SIGTERM'));
  child.on('error', (error) => {
    console.error(`无法启动 Claude Code 内核: ${error.message}`);
    process.exit(127);
  });
  child.on('exit', (code, signal) => {
    if (signal) process.exit(128 + (signal === 'SIGINT' ? 2 : 15));
    process.exit(code == null ? 1 : code);
  });
}

// --version / --help must work before the model is configured (packaging and
// support checks rely on them) and do not touch the network.
if (args.length && ['--version', '-v', '--help', '-h'].includes(args[0])) {
  run(args);
} else {
  const cfg = loadConfig();
  if (!cfg) {
    console.error('');
    console.error('============================================================');
    console.error('  Claude Code 还没有配置模型，无法启动。');
    console.error('  请打开「Claude Code 终端」网页，填写：');
    console.error('    1. 模型地址（Base URL）');
    console.error('    2. API Key');
    console.error('    3. 模型名');
    console.error('');
    console.error('  本应用只使用你自己的模型，不使用 Anthropic 官方登录，');
    console.error('  也不会进入官方登录流程。');
    console.error('============================================================');
    console.error('');
    process.exit(2);
  }

  const baseUrl = cfg.style === 'openai' ? 'http://127.0.0.1:8788' : normalizeBaseUrl(cfg.base_url);
  const thinking = Number.parseInt(process.env.CC_EFFORT_THINKING || '', 10);
  const extraEnv = {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: cfg.api_key,
    ANTHROPIC_MODEL: cfg.model,
    ANTHROPIC_SMALL_FAST_MODEL: cfg.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: cfg.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: cfg.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: cfg.model,
    CLAUDE_CODE_SUBAGENT_MODEL: cfg.model,
    API_TIMEOUT_MS: process.env.API_TIMEOUT_MS || '600000',
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: '200000',
  };
  if (Number.isFinite(thinking) && thinking > 0) extraEnv.MAX_THINKING_TOKENS = String(thinking);
  run(args, extraEnv);
}
