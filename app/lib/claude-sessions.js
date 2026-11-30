'use strict';

const fs = require('fs');
const path = require('path');
const { HOME_DIR } = require('./config');

// Claude Code stores one project directory per working directory. The name is
// the absolute path with every non-alphanumeric character replaced by '-'.
function encodeProjectDir(cwd) {
  return path.resolve(cwd).replace(/[^A-Za-z0-9]/g, '-');
}

function projectsRoot() {
  return path.join(HOME_DIR, '.claude', 'projects');
}

function copyRecursive(from, to) {
  if (!fs.existsSync(from)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, force: true, errorOnExist: false });
  return true;
}

// Move one Claude session (transcript plus its sub-agent directory) so that
// `claude --resume <id>` keeps working after a conversation changes workspace.
function migrateSession(sessionId, fromCwd, toCwd) {
  if (!sessionId || !fromCwd || !toCwd) return false;
  const fromDir = path.join(projectsRoot(), encodeProjectDir(fromCwd));
  const toDir = path.join(projectsRoot(), encodeProjectDir(toCwd));
  if (fromDir === toDir) return false;
  const transcript = path.join(fromDir, `${sessionId}.jsonl`);
  if (!fs.existsSync(transcript)) return false;
  fs.mkdirSync(toDir, { recursive: true });
  fs.copyFileSync(transcript, path.join(toDir, `${sessionId}.jsonl`));
  const sidecar = path.join(fromDir, sessionId);
  if (fs.existsSync(sidecar)) copyRecursive(sidecar, path.join(toDir, sessionId));
  return true;
}

// v1.0.0 of this app used /data/workspace as its only directory. Copy the
// transcripts into the new default workspace project so old chats still resume.
function migrateLegacyProject(legacyCwd, defaultCwd) {
  const fromDir = path.join(projectsRoot(), encodeProjectDir(legacyCwd));
  const toDir = path.join(projectsRoot(), encodeProjectDir(defaultCwd));
  if (!fs.existsSync(fromDir)) return 0;
  fs.mkdirSync(toDir, { recursive: true });
  let copied = 0;
  for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
    const target = path.join(toDir, entry.name);
    if (fs.existsSync(target)) continue;
    copyRecursive(path.join(fromDir, entry.name), target);
    copied += 1;
  }
  return copied;
}

module.exports = { encodeProjectDir, projectsRoot, migrateSession, migrateLegacyProject };
