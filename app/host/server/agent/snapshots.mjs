/**
 * Workspace snapshots for every change the assistant makes (edits, writes, shell commands).
 *
 * A snapshot is a small JSON tree of the chat's folder: each file's path, sha-256 and size. File contents live once in a
 * content-addressed blob folder shared by all chats, so snapshots of the same workspace are cheap. Excluded folders
 * (node_modules, .git, dist, ...) are never copied.
 *
 * - A tool call takes one snapshot before it runs (kind 'tool', keyed by the tool call id). After the call the files that
 *   changed are stored in the snapshot as `changes` (added / removed line counts) for the tool card.
 * - A message takes one snapshot before the turn starts (kind 'message'). `/undo` restores it; `/undo step` restores the
 *   last tool snapshot.
 * - Restoring writes the old contents back, deletes files the call created and drops the snapshots it used up, so a
 *   second /undo goes one step further back.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { lineDelta } from './deliverables.mjs';

export const SNAPSHOT_EXCLUDES = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', 'target', '.next', '.cache', 'coverage', '.basalt', '.strata']);
export const MAX_SNAPSHOT_FILES = 3000;
export const MAX_SNAPSHOT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SNAPSHOT_TOTAL_BYTES = 64 * 1024 * 1024;
export const KEEP_SNAPSHOTS = 80;
const DIFF_TEXT_LIMIT = 512 * 1024;
const DIFF_MAX_ENTRIES = 200;

export const snapshotsRoot = dataDir => join(dataDir, 'agent', 'snapshots');
const blobsDir = dataDir => join(snapshotsRoot(dataDir), 'blobs');
const safeKey = key => String(key ?? '').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80) || 'chat';
const treesDir = (dataDir, chat) => join(snapshotsRoot(dataDir), 'trees', safeKey(chat));
const sha256 = buf => createHash('sha256').update(buf).digest('hex');
let seq = 0;

function atomicWrite(file, data) {
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.${process.pid}.${++seq}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** Walk the folder. Returns { files: { rel: sha }, sizes: { rel: size }, truncated, skipped }. */
export function scanFolder(root, limits = {}) {
  const maxFiles = limits.maxFiles ?? MAX_SNAPSHOT_FILES;
  const maxFileBytes = limits.maxFileBytes ?? MAX_SNAPSHOT_FILE_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_SNAPSHOT_TOTAL_BYTES;
  const files = {}, sizes = {};
  let total = 0, skipped = 0, truncated = false;
  const stack = [''];
  while (stack.length) {
    const relDir = stack.pop();
    let entries;
    try { entries = readdirSync(join(root, relDir), { withFileTypes: true }); } catch { skipped++; continue; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) { skipped++; continue; }
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SNAPSHOT_EXCLUDES.has(entry.name)) { skipped++; continue; }
        stack.push(rel);
        continue;
      }
      if (!entry.isFile()) { skipped++; continue; }
      if (Object.keys(files).length >= maxFiles) { truncated = true; break; }
      const full = join(root, rel);
      let st;
      try { st = statSync(full); } catch { skipped++; continue; }
      if (st.size > maxFileBytes || total + st.size > maxTotalBytes) { skipped++; continue; }
      let buf;
      try { buf = readFileSync(full); } catch { skipped++; continue; }
      files[rel] = sha256(buf);
      sizes[rel] = buf.length;
      total += buf.length;
    }
    if (truncated) break;
  }
  return { files, sizes, truncated, skipped };
}

function storeBlobs(dataDir, root, scanned) {
  const dir = blobsDir(dataDir);
  mkdirSync(dir, { recursive: true });
  for (const rel of Object.keys(scanned.files)) {
    const target = join(dir, scanned.files[rel]);
    if (existsSync(target)) continue;
    try { atomicWrite(target, readFileSync(join(root, rel))); } catch { /* a file that vanished between scan and copy stays out of the snapshot */ delete scanned.files[rel]; delete scanned.sizes[rel]; }
  }
}

function treeFiles(dataDir, chat) {
  const dir = treesDir(dataDir, chat);
  let names = [];
  try { names = readdirSync(dir).filter(n => n.endsWith('.json')); } catch { return []; }
  const trees = [];
  for (const name of names) {
    const tree = readJson(join(dir, name), null);
    if (tree && tree.id) trees.push(tree);
  }
  return trees.sort((a, b) => (a.at - b.at) || String(a.id).localeCompare(String(b.id)));
}

function writeTree(dataDir, chat, tree) {
  atomicWrite(join(treesDir(dataDir, chat), `${tree.id}.json`), JSON.stringify(tree));
}

/** Keep only the newest snapshots of a chat and drop blobs no remaining snapshot needs. */
function prune(dataDir) {
  const all = [];
  const root = snapshotsRoot(dataDir);
  let chats = [];
  try { chats = readdirSync(join(root, 'trees')); } catch { return; }
  for (const chatDir of chats) {
    const trees = treeFiles(dataDir, chatDir);
    for (const tree of trees.slice(0, Math.max(0, trees.length - KEEP_SNAPSHOTS))) {
      try { rmSync(join(root, 'trees', chatDir, `${tree.id}.json`), { force: true }); } catch { /* best effort */ }
    }
    for (const tree of trees.slice(-KEEP_SNAPSHOTS)) all.push(tree);
  }
  const used = new Set();
  for (const tree of all) for (const hash of Object.values(tree.files ?? {})) used.add(hash);
  // Blobs are only known here; a blob still needed by a snapshot of a chat that failed to read is kept by name check failing safe.
  try {
    for (const name of readdirSync(join(root, 'blobs'))) if (!used.has(name)) rmSync(join(root, 'blobs', name), { force: true });
  } catch { /* blobs folder may not exist yet */ }
}

/**
 * Take a snapshot of `root` for `chat`. Returns the snapshot id, or null when there is nothing to record.
 * @param {string} root absolute folder
 * @param {string} dataDir host data dir
 * @param {string} chat chat key (the root Harness session id)
 * @param {{kind?: 'tool'|'message'|'manual', tool?: string, callId?: string, label?: string}} [meta]
 */
export function captureSnapshot(root, dataDir, chat, meta = {}) {
  if (!root || !dataDir || !chat || !existsSync(root)) return null;
  const abs = resolve(root);
  const scanned = scanFolder(abs);
  storeBlobs(dataDir, abs, scanned);
  const at = Date.now();
  const id = `${at.toString(36)}-${(++seq).toString(36)}`;
  const tree = {
    id, chat: String(chat), at, root: abs, kind: meta.kind ?? 'tool',
    ...(meta.tool ? { tool: String(meta.tool) } : {}),
    ...(meta.callId ? { callId: String(meta.callId) } : {}),
    ...(meta.label ? { label: String(meta.label).slice(0, 200) } : {}),
    files: scanned.files, sizes: scanned.sizes, truncated: scanned.truncated, skipped: scanned.skipped,
  };
  try { writeTree(dataDir, chat, tree); } catch { return null; }
  try { prune(dataDir); } catch { /* pruning never loses the new snapshot */ }
  return tree.id;
}

function blobText(dataDir, hash) {
  try {
    const buf = readFileSync(join(blobsDir(dataDir), hash));
    if (buf.length > DIFF_TEXT_LIMIT || buf.includes(0)) return null;
    return buf.toString('utf8').split(/\r?\n/);
  } catch { return null; }
}

const countLines = text => (text ? text.replace(/\r?\n$/, '').split(/\r?\n/).length : 0);

/**
 * Compare the folder with the snapshot taken for `callId` and store the changed files in that snapshot.
 * @returns {{path: string, status: 'added'|'changed'|'removed', added: number|null, removed: number|null}[]|null}
 */
export function recordDiff(root, dataDir, chat, callId) {
  if (!root || !dataDir || !chat || !callId) return null;
  const trees = treeFiles(dataDir, chat);
  const tree = [...trees].reverse().find(t => t.callId === String(callId));
  if (!tree) return null;
  if (Array.isArray(tree.changes)) return tree.changes;
  const abs = tree.root || resolve(root);
  const now = scanFolder(abs);
  const changes = [];
  const paths = new Set([...Object.keys(tree.files ?? {}), ...Object.keys(now.files)]);
  for (const rel of paths) {
    const before = tree.files?.[rel], after = now.files[rel];
    if (before === after) continue;
    if (changes.length >= DIFF_MAX_ENTRIES) break;
    if (!before) {
      let lines = null;
      try { lines = readFileSync(join(abs, rel), 'utf8'); } catch { /* unreadable: count unknown */ }
      changes.push({ path: rel, status: 'added', added: lines === null ? null : countLines(lines), removed: 0 });
    } else if (!after) {
      const old = blobText(dataDir, before);
      changes.push({ path: rel, status: 'removed', added: 0, removed: old ? old.length : null });
    } else {
      const a = blobText(dataDir, before);
      let b = null;
      try {
        const buf = readFileSync(join(abs, rel));
        if (buf.length <= DIFF_TEXT_LIMIT && !buf.includes(0)) b = buf.toString('utf8').split(/\r?\n/);
      } catch { /* unreadable: count unknown */ }
      if (a && b) { const d = lineDelta(a, b); changes.push({ path: rel, status: 'changed', added: d.added, removed: d.removed }); }
      else changes.push({ path: rel, status: 'changed', added: null, removed: null });
    }
  }
  tree.changes = changes;
  try { writeTree(dataDir, chat, tree); } catch { /* the diff is a courtesy; the snapshot still restores */ }
  return changes;
}

/** The newest snapshot of one kind ('tool' or 'message'), or null. */
export function latestOfKind(dataDir, chat, kind) {
  const trees = treeFiles(dataDir, chat);
  for (let i = trees.length - 1; i >= 0; i--) if (!kind || trees[i].kind === kind) return trees[i];
  return null;
}

/** Newest last. */
export function listSnapshots(dataDir, chat) {
  return treeFiles(dataDir, chat);
}

/** Forget every snapshot of this chat taken at or after `at` (a restored snapshot and the ones after it). */
export function dropFrom(dataDir, chat, at) {
  const trees = treeFiles(dataDir, chat);
  for (const tree of trees) {
    if (tree.at < at) continue;
    try { rmSync(join(treesDir(dataDir, chat), `${tree.id}.json`), { force: true }); } catch { /* best effort */ }
  }
}

/**
 * Put the folder back to snapshot `id`: files go back to their old contents, files created after the snapshot are removed.
 * @returns {{restored: string[], removed: string[], failed: string[], count: number, id: string, at: number}}
 */
export function restoreSnapshot(root, dataDir, chat, id) {
  const trees = treeFiles(dataDir, chat);
  const tree = trees.find(t => t.id === id);
  if (!tree) return { restored: [], removed: [], failed: [], count: 0, id, at: 0 };
  const abs = tree.root || resolve(root);
  const now = scanFolder(abs);
  const restored = [], removed = [], failed = [];
  for (const [rel, hash] of Object.entries(tree.files ?? {})) {
    const full = join(abs, rel);
    try {
      if (now.files[rel] === hash) continue;
      const buf = readFileSync(join(blobsDir(dataDir), hash));
      mkdirSync(join(full, '..'), { recursive: true });
      atomicWrite(full, buf);
      restored.push(rel);
    } catch { failed.push(rel); }
  }
  for (const rel of Object.keys(now.files)) {
    if (Object.hasOwn(tree.files ?? {}, rel)) continue;
    const full = join(abs, rel);
    try { rmSync(full, { force: true }); removed.push(rel); } catch { failed.push(rel); }
  }
  return { restored, removed, failed, count: restored.length + removed.length, id: tree.id, at: tree.at };
}

/** The relative path of `file` inside `root`, or null when it is outside. */
export function relativeInside(root, file) {
  const rel = relative(resolve(root), resolve(file));
  return rel && !rel.startsWith('..') && !rel.includes(`..${sep}`) ? rel.replaceAll('\\', '/') : null;
}
