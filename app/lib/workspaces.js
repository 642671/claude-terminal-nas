'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, trustProject } = require('./config');
const db = require('./db');
const claudeSessions = require('./claude-sessions');

const WORKSPACES_DIR = path.join(DATA_DIR, 'workspaces');
const CLONE_TIMEOUT_MS = 180000;

function baseDir() {
  fs.mkdirSync(WORKSPACES_DIR, { recursive: true, mode: 0o755 });
  try { fs.chmodSync(WORKSPACES_DIR, 0o755); } catch { /* best effort */ }
  return WORKSPACES_DIR;
}

function safeSlug(name) {
  const slug = String(name || '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || 'workspace';
}

function uniqueSlug(name) {
  const base = safeSlug(name);
  let slug = base;
  let index = 2;
  while (db.getWorkspaceBySlug(slug)) {
    slug = `${base.slice(0, 26)}-${index}`;
    index += 1;
  }
  return slug;
}

function workspacePath(workspaceOrSlug) {
  const slug = typeof workspaceOrSlug === 'string' ? workspaceOrSlug : workspaceOrSlug.slug;
  return path.join(baseDir(), slug);
}

function decorate(workspace) {
  return workspace ? { ...workspace, path: workspacePath(workspace) } : null;
}

function listWorkspaces() {
  return db.listWorkspaces().map(decorate);
}

function getWorkspace(id) {
  return decorate(db.getWorkspace(id));
}

function ensureWorkspaceDir(workspace) {
  const dir = workspacePath(workspace);
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  try { fs.chmodSync(dir, 0o755); } catch { /* best effort */ }
  try { trustProject(dir); } catch { /* best effort */ }
  return dir;
}

function splitCredentials(rawUrl) {
  const url = new URL(String(rawUrl));
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('目前只支持 http 或 https 的 git 地址');
  const username = decodeURIComponent(url.username || '');
  const password = decodeURIComponent(url.password || '');
  url.username = '';
  url.password = '';
  return { url: url.toString(), auth: username ? { username, password } : null };
}

function sanitizeUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl));
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return String(rawUrl || '').replace(/\/\/[^/@]*@/, '//');
  }
}

async function cloneRepository(rawUrl, dir) {
  const { url, auth } = splitCredentials(rawUrl);
  const git = require('isomorphic-git');
  const http = require('isomorphic-git/http/node');
  const attempt = git.clone({
    fs,
    http,
    dir,
    url,
    depth: 1,
    singleBranch: true,
    onAuth: auth ? () => auth : undefined,
    onProgress: () => {},
  });
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`clone 超时（${CLONE_TIMEOUT_MS / 1000} 秒）`)), CLONE_TIMEOUT_MS);
  });
  try {
    await Promise.race([attempt, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function createWorkspace(input) {
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw new Error('请填写工作区名字');
  const gitUrl = String(input.git_url || input.gitUrl || '').trim();
  if (gitUrl) splitCredentials(gitUrl);
  const slug = uniqueSlug(name);
  const workspace = db.createWorkspace(name, slug, gitUrl ? sanitizeUrl(gitUrl) : null);
  const dir = ensureWorkspaceDir(workspace);
  if (gitUrl) {
    try {
      await cloneRepository(gitUrl, dir);
    } catch (error) {
      db.deleteWorkspaceRow(workspace.id);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      const message = String(error && error.message ? error.message : error).replace(/\bsk-[A-Za-z0-9_-]+/g, 'sk-****');
      throw new Error(`git clone 失败：${message}`);
    }
  }
  return getWorkspace(workspace.id);
}

function renameWorkspace(id, name) {
  return decorate(db.renameWorkspace(id, name));
}

function deleteWorkspace(id) {
  const workspace = db.getWorkspace(id);
  if (!workspace) throw new Error('工作区不存在');
  if (workspace.id === db.DEFAULT_WORKSPACE_ID) throw new Error('默认工作区不能删除，可以改名');
  const all = db.listWorkspaces();
  if (all.length <= 1) throw new Error('至少保留一个工作区');
  const target = all.find((item) => item.id !== workspace.id) || null;
  if (!target) throw new Error('至少保留一个工作区');
  const archived = db.archiveWorkspaceConversations(workspace.id, target.id, target.name);
  db.deleteWorkspaceRow(workspace.id);
  const dir = path.resolve(workspacePath(workspace));
  const base = path.resolve(baseDir());
  if (dir.startsWith(base + path.sep)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  return { archived, to: { id: target.id, name: target.name } };
}

function ensureDefaultWorkspace() {
  baseDir();
  let all = db.listWorkspaces();
  if (!all.length) {
    const ws = db.createWorkspace(db.DEFAULT_WORKSPACE_NAME, 'default', null);
    all = [ws];
  }
  for (const workspace of all) ensureWorkspaceDir(workspace);
  migrateLegacy();
  return getWorkspace(db.defaultWorkspaceId());
}

// v1.0.0 kept every file in /data/workspace. Move copies into the new default
// workspace on first start, without touching anything the user already added.
function migrateLegacy() {
  const legacy = path.join(DATA_DIR, 'workspace');
  const target = path.join(WORKSPACES_DIR, 'default');
  try {
    fs.mkdirSync(target, { recursive: true, mode: 0o755 });
    if (fs.existsSync(legacy)) {
      for (const entry of fs.readdirSync(legacy)) {
        const to = path.join(target, entry);
        if (fs.existsSync(to)) continue;
        fs.cpSync(path.join(legacy, entry), to, { recursive: true, force: false, errorOnExist: false });
      }
    }
    claudeSessions.migrateLegacyProject(legacy, target);
  } catch { /* best effort; a failed migration must not block startup */ }
}

module.exports = {
  WORKSPACES_DIR,
  listWorkspaces, getWorkspace, workspacePath, ensureWorkspaceDir,
  createWorkspace, renameWorkspace, deleteWorkspace, ensureDefaultWorkspace,
  sanitizeUrl, migrateLegacy,
};
