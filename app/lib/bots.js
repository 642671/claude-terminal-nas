'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const db = require('./db');

const BOTS_DIR = path.join(DATA_DIR, 'bots');
const BOT_FILES = ['SOUL.md', 'AGENTS.md', 'MEMORY.md'];
const PROMPT_LIMIT = 60000;

function baseDir() {
  fs.mkdirSync(BOTS_DIR, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(BOTS_DIR, 0o700); } catch { /* best effort */ }
  return BOTS_DIR;
}

function safeSlug(name) {
  const slug = String(name || '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || 'bot';
}

function uniqueSlug(name) {
  const base = safeSlug(name);
  let slug = base;
  let index = 2;
  while (db.getBotBySlug(slug)) {
    slug = `${base.slice(0, 26)}-${index}`;
    index += 1;
  }
  return slug;
}

function botDir(botOrSlug) {
  const slug = typeof botOrSlug === 'string' ? botOrSlug : botOrSlug.slug;
  return path.join(baseDir(), slug);
}

function templates(name) {
  return {
    'SOUL.md': `# ${name}\n\n你叫「${name}」。在这里写你的身份、语气和行为方式；每次对话都会读到这份文件。\n`,
    'AGENTS.md': `# 规矩\n\n在这里写「${name}」必须遵守的规则、边界和偏好。\n`,
    'MEMORY.md': `# 记忆\n\n这里是「${name}」的长期记忆，会随每轮对话注入。可以直接编辑，也可以让 ${name} 自己改写。\n`,
  };
}

function ensureBotFiles(bot) {
  const dir = botDir(bot);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  const seed = templates(bot.name);
  for (const file of BOT_FILES) {
    const target = path.join(dir, file);
    if (!fs.existsSync(target)) fs.writeFileSync(target, seed[file], { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(target, 0o600); } catch { /* best effort */ }
  }
  return dir;
}

function readFile(bot, file) {
  if (!BOT_FILES.includes(file)) throw new Error('未知的 Bot 文件');
  try { return fs.readFileSync(path.join(botDir(bot), file), 'utf8'); } catch { return ''; }
}

function writeFile(bot, file, content) {
  if (!BOT_FILES.includes(file)) throw new Error('未知的 Bot 文件');
  ensureBotFiles(bot);
  const target = path.join(botDir(bot), file);
  fs.writeFileSync(target, String(content == null ? '' : content).slice(0, 65536), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(target, 0o600); } catch { /* best effort */ }
  return String(content == null ? '' : content).slice(0, 65536);
}

function botFiles(bot) {
  ensureBotFiles(bot);
  return Object.fromEntries(BOT_FILES.map((file) => [file, readFile(bot, file)]));
}

function systemPrompt(bot) {
  if (!bot) return '';
  ensureBotFiles(bot);
  const parts = [];
  for (const file of BOT_FILES) {
    const text = readFile(bot, file).trim();
    if (!text) continue;
    parts.push(`## ${file}\n\n${text}`);
  }
  if (!parts.length) return '';
  const header = `你是应用里的持久助手「${bot.name}」。下面三份文件定义了你的身份、规矩和长期记忆，必须遵守，并在回答里保持这个身份。\n\n`;
  const footer = `\n\n你的档案目录是 ${botDir(bot)}。当用户要求你记住事情、或你判断某条信息值得长期保留时，请用文件工具直接更新 ${path.join(botDir(bot), 'MEMORY.md')}，不要只放在当前回复里。`;
  return (header + parts.join('\n\n') + footer).slice(0, PROMPT_LIMIT);
}

function decorate(bot) {
  return bot ? { ...bot, dir: botDir(bot) } : null;
}

function listBots() {
  return db.listBots().map(decorate);
}

function getBot(id) {
  return decorate(db.getBot(id));
}

function validateWorkspace(id) {
  if (!id) return db.defaultWorkspaceId();
  return db.getWorkspace(id) ? id : db.defaultWorkspaceId();
}

function createBot(input) {
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw new Error('请填写 Bot 名字');
  const bot = db.createBot({
    name,
    slug: uniqueSlug(name),
    color: input.color || '#d97757',
    default_model: input.default_model ? String(input.default_model).slice(0, 120) : null,
    default_effort: input.default_effort || 'medium',
    default_workspace_id: validateWorkspace(input.default_workspace_id),
  });
  ensureBotFiles(bot);
  for (const file of BOT_FILES) {
    const text = input[file.toLowerCase()] || input[file] || null;
    if (text) writeFile(bot, file, text);
  }
  return getBot(bot.id);
}

function updateBot(id, input) {
  const bot = db.updateBot(id, input);
  if (!bot) throw new Error('Bot 不存在');
  if (input.name && input.name !== bot.name) ensureBotFiles(bot);
  return getBot(bot.id);
}

function deleteBot(id) {
  const bot = db.getBot(id);
  if (!bot) throw new Error('Bot 不存在');
  const kept = db.deleteBot(id);
  try {
    const dir = path.resolve(botDir(bot));
    const base = path.resolve(baseDir());
    if (dir.startsWith(base + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
  } catch { /* best effort */ }
  return kept;
}

module.exports = {
  BOTS_DIR, BOT_FILES, botDir, ensureBotFiles, botFiles, readFile, writeFile,
  systemPrompt, listBots, getBot, createBot, updateBot, deleteBot,
};
