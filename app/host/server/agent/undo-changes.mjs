/**
 * Per-chat undo (the "shadow git" of OpenCode, done without git): before the assistant edits or writes a file, the file's
 * previous text is kept in a small journal under the app's data folder. `/undo` puts the newest text of each touched
 * file back, deletes the files the assistant created, and clears the journal.
 *
 * Journal: <data>/agent/undo/<session>.json = { entries: [{ path, before, at }] }; `before: null` means the file did not
 * exist before that edit. Entries are capped (200 edits, 1 MB per file, 4 MB per journal).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const MAX_ENTRIES = 200;
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_JOURNAL_BYTES = 4 * 1024 * 1024;

export const undoDirFor = dataDir => join(dataDir, 'agent', 'undo');
const safeId = id => String(id ?? 'session').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120) || 'session';
export const journalPath = (dir, sessionId) => join(dir, `${safeId(sessionId)}.json`);

function readJournal(dir, sessionId) {
  try {
    const parsed = JSON.parse(readFileSync(journalPath(dir, sessionId), 'utf8'));
    return { entries: Array.isArray(parsed?.entries) ? parsed.entries : [] };
  } catch { return { entries: [] }; }
}

function writeJournal(dir, sessionId, journal) {
  mkdirSync(dir, { recursive: true });
  const file = journalPath(dir, sessionId);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(journal), 'utf8');
  renameSync(tmp, file);
}

/** Remember the file's text before one edit. Returns true when the edit was recorded. */
export function recordBefore(dir, sessionId, filePath, readFile = readFileSync, statFile = statSync, now = Date.now) {
  if (!dir || !sessionId || typeof filePath !== 'string' || !filePath.trim()) return false;
  const path = resolve(filePath);
  let before = null;
  try {
    const st = statFile(path);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return false;
    before = readFile(path, 'utf8');
  } catch { before = null; }   // the file does not exist yet: undo deletes it
  const journal = readJournal(dir, sessionId);
  // The same file edited again keeps the oldest text (the first `before`): undo restores the state before the run.
  if (journal.entries.some(e => e.path === path)) return true;
  journal.entries.push({ path, before, at: now() });
  while (journal.entries.length > MAX_ENTRIES) journal.entries.shift();
  let size = 0;
  for (const e of journal.entries) size += (typeof e.before === 'string' ? e.before.length : 0) + e.path.length + 64;
  while (size > MAX_JOURNAL_BYTES && journal.entries.length > 1) {
    const gone = journal.entries.shift();
    size -= (typeof gone.before === 'string' ? gone.before.length : 0) + gone.path.length + 64;
  }
  try { writeJournal(dir, sessionId, journal); return true; } catch { return false; }
}

/** Put every file in the journal back. Returns { restored, removed, failed, count }. */
export function undoAll(dir, sessionId, fs = { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync }) {
  const journal = readJournal(dir, sessionId);
  const result = { restored: [], removed: [], failed: [], count: journal.entries.length };
  if (!journal.entries.length) return result;
  // Newest first; the journal keeps only the first text per path, so one restore per path is enough.
  const seen = new Set();
  for (const entry of [...journal.entries].reverse()) {
    if (!entry || typeof entry.path !== 'string' || seen.has(entry.path)) continue;
    seen.add(entry.path);
    try {
      if (entry.before === null) {
        if (fs.existsSync(entry.path)) { fs.rmSync(entry.path, { force: true }); result.removed.push(entry.path); }
      } else if (typeof entry.before === 'string') {
        fs.mkdirSync(join(entry.path, '..'), { recursive: true });
        fs.writeFileSync(entry.path, entry.before, 'utf8');
        result.restored.push(entry.path);
      }
    } catch { result.failed.push(entry.path); }
  }
  try { rmSync(journalPath(dir, sessionId), { force: true }); } catch { /* best effort */ }
  return result;
}

export const hasUndo = (dir, sessionId) => readJournal(dir, sessionId).entries.length > 0;
