/**
 * Goal progress kept by the host: a completion checklist, the files the goal must leave behind, and the
 * record that lets a running goal go on after the app restarts.
 *
 * The Harness owns the goal rounds. This module adds the parts the host can prove itself: what the goal
 * must achieve (the checklist), which real files must exist before it may be marked complete, and the
 * last known state saved in `<dataDir>/agent/goals.json`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

export const MAX_CHECKLIST = 12;
const MAX_TEXT = 180;

const FILE_EXT = 'md|markdown|txt|text|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|json|jsonl|csv|tsv|py|rb|go|rs|java|c|cc|cpp|h|hpp|cs|sh|bat|cmd|ps1|yml|yaml|toml|ini|conf|xml|svg|png|jpg|jpeg|gif|webp|pdf|docx|xlsx|pptx|zip|log|sql|db|basalt|gguf';
const PATH_TOKEN = new RegExp(`(?:[A-Za-z]:[\\\\/]|\\.{1,2}[\\\\/]|[\\w.-]+[\\\\/])?[\\w.-]+(?:[\\\\/][\\w.-]+)*\\.(?:${FILE_EXT})(?![A-Za-z0-9_])`, 'gi');
const QUOTED = /`([^`\r\n]+)`|"([^"\r\n]+)"/g;
const VERIFY_READ = /\[verify-read\s+([^|\]\r\n]+?)\s*\|\s*([^\]\r\n]+?)\s*\]/giu;
const VERIFY_SUFFIX = /\s*\[verify-read\b[^\]\r\n]*\]\s*$/iu;

const clean = s => String(s ?? '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const stripRule = s => String(s ?? '').replace(VERIFY_SUFFIX, '').trim();
const pathKey = (cwd, path) => {
  const full = isAbsolute(path) ? resolve(path) : resolve(cwd || '.', path);
  return process.platform === 'win32' ? full.toLowerCase() : full;
};
const looksLikePath = value => {
  const text = String(value ?? '').trim().replace(/^["'`]|["'`]$/g, '');
  if (!text || /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return false;
  if (new RegExp(`\\.(?:${FILE_EXT})$`, 'i').test(text)) return true;
  return /[\\/]/.test(text) && /\.[A-Za-z0-9]{1,8}$/.test(text);
};

/** A checklist from the goal's own words: checkboxes, bullets or numbered lines; otherwise the goal itself is the one item. */
export function parseChecklist(objective) {
  const lines = String(objective ?? '').replace(/\r/g, '').split('\n');
  const items = [];
  for (const line of lines) {
    let m = /^\s*(?:[-*+]\s+|\d{1,2}[.)]\s+)?\[([ xX])\]\s+(.+)$/.exec(line);
    if (m) {
      const text = clip(stripRule(clean(m[2])), MAX_TEXT);
      if (text) items.push({ text, done: m[1].toLowerCase() === 'x' });
      continue;
    }
    m = /^\s*(?:[-*+•]|\d{1,2}[.)])\s+(.+)$/.exec(line);
    if (m) {
      const text = clip(stripRule(clean(m[1])), MAX_TEXT);
      if (text) items.push({ text, done: false });
    }
  }
  if (!items.length) {
    const text = clip(stripRule(clean(objective)), MAX_TEXT);
    if (text) items.push({ text, done: false });
  }
  return items.slice(0, MAX_CHECKLIST).map((item, i) => ({ id: `c${i + 1}`, text: item.text, done: item.done }));
}

/** The checklist as the page and the completion check see it. A running plan uses its own steps. */
export function goalChecklist(objective, plan = null) {
  if (plan?.steps?.length) {
    return plan.steps.slice(0, MAX_CHECKLIST).map((step, i) => ({
      id: step.id ?? `c${i + 1}`,
      text: clip(stripRule(clean(step.text)), MAX_TEXT),
      done: step.state === 'done',
    }));
  }
  return parseChecklist(objective);
}

/** Paths the goal or its steps name, with an optional exact line from `[verify-read path | line]`. */
export function extractArtifacts(text, cwd = null) {
  const source = String(text ?? '').replace(/https?:\/\/\S+/gi, ' ');
  const found = [];
  const add = (raw, line = undefined, pos = 0) => {
    const path = String(raw ?? '').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/[.,;:!?]+$/, '');
    if (!path || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return;
    const key = pathKey(cwd, path);
    const existing = found.find(item => item.key === key);
    if (existing) {
      if (line !== undefined && existing.line === undefined) existing.line = line.trim();
      existing.pos = Math.min(existing.pos, pos);
      return;
    }
    found.push({ path, key, pos, ...(line !== undefined ? { line: line.trim() } : {}) });
  };
  let m;
  VERIFY_READ.lastIndex = 0;
  while ((m = VERIFY_READ.exec(source))) {
    const path = m[1].trim();
    if (path) add(path, m[2], m.index);
  }
  // Remove the verification suffix before looking for ordinary path names so its line text is not read as a path.
  const plain = source.replace(VERIFY_READ, ' ');
  let scrubbed = plain;
  QUOTED.lastIndex = 0;
  while ((m = QUOTED.exec(plain))) {
    const value = m[1] ?? m[2] ?? '';
    if (!looksLikePath(value)) continue;
    add(value, undefined, m.index);
    scrubbed = scrubbed.replace(m[0], ' '.repeat(m[0].length));
  }
  PATH_TOKEN.lastIndex = 0;
  while ((m = PATH_TOKEN.exec(scrubbed))) {
    const at = m.index;
    const before = at > 0 ? scrubbed[at - 1] : '';
    if (/[\w@]/.test(before)) continue;
    add(m[0], undefined, at);
  }
  return found.sort((a, b) => a.pos - b.pos).map(({ key, pos, ...rest }) => rest);
}

/** All required artifacts for a goal: paths in the objective, the checklist and, for a plan, its steps. */
export function goalArtifacts(objective, checklist = [], plan = null) {
  const parts = [objective, ...checklist.map(item => item.text)];
  if (plan?.steps) for (const step of plan.steps) parts.push(step.text, step.detail ?? '');
  const all = extractArtifacts(parts.join('\n'));
  const byPath = new Map();
  for (const item of all) {
    const key = String(item.path).toLowerCase();
    const previous = byPath.get(key);
    if (!previous || (previous.line === undefined && item.line !== undefined)) byPath.set(key, item);
  }
  return [...byPath.values()];
}

/** The objective the model sees: the person's words plus the checklist and required files it must verify. */
export function composeGoalObjective(objective, checklist = [], artifacts = []) {
  const base = String(objective ?? '').trim();
  const lines = ['', '', 'Completion checklist (check every item before you mark the goal complete):'];
  for (const item of checklist) lines.push(`- [${item.done ? 'x' : ' '}] ${item.text}`);
  if (artifacts.length) {
    lines.push('', 'Required artifacts (check the real files with the tools before update_goal complete):');
    for (const item of artifacts) lines.push(`- ${item.path}${item.line !== undefined ? ` — must contain this line: ${JSON.stringify(item.line)}` : ' — the file must exist'}`);
  }
  lines.push('', 'Before marking the goal complete, verify every checklist item and every required artifact. If any is missing or wrong, fix it first. Do not mark the goal complete from memory.');
  return base + lines.join('\n');
}

/** Check that each required file exists (and, when named, contains its exact line). */
export function checkArtifacts(workspacePath, artifacts = []) {
  const results = [];
  for (const artifact of artifacts) {
    const path = String(artifact?.path ?? '').trim();
    const target = isAbsolute(path) ? resolve(path) : resolve(workspacePath || '.', path);
    let ok = false; let reason = null; let bytes = null;
    try {
      if (!path) { reason = 'no path'; }
      else {
        const st = statSync(target);
        if (st.isDirectory()) ok = artifact.line === undefined;
        else if (st.isFile()) {
          bytes = st.size;
          if (artifact.line === undefined) ok = true;
          else {
            const text = readFileSync(target, 'utf8');
            const wanted = String(artifact.line);
            ok = text.split(/\r?\n/).some(line => line === wanted || line.trim() === wanted.trim());
            if (!ok) reason = 'the required line is not in the file';
          }
        } else reason = 'not a file';
      }
    } catch (e) {
      reason = e?.code === 'ENOENT' ? 'the file does not exist' : String(e?.message ?? e);
    }
    results.push({ path, resolved: target, exists: ok, ...(bytes !== null ? { bytes } : {}), ...(artifact?.line !== undefined ? { line: artifact.line, lineFound: ok } : {}), ...(ok ? {} : { reason: reason ?? 'not found' }) });
  }
  return { ok: results.every(item => item.exists), results };
}

/** Missing artifacts in words, for a tool refusal or a chat note. */
export function missingArtifactText(check) {
  return (check?.results ?? []).filter(item => !item.exists).map(item => `${item.path} (${item.reason ?? 'not found'})`).join('; ');
}

/** Atomic JSON write shared by the stores. */
export function writeJsonFile(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value));
  renameSync(temp, file);
}

/** The host's goal records, one per chat, kept on disk so progress survives a restart. */
export class GoalStore {
  constructor(file = null) {
    this.file = file;
    this.goals = new Map();
    if (file && existsSync(file)) {
      try {
        const rows = JSON.parse(readFileSync(file, 'utf8'));
        if (Array.isArray(rows)) for (const row of rows) if (row?.chatId) this.goals.set(row.chatId, row);
      } catch { /* a damaged file starts empty */ }
    }
  }
  #save() {
    if (!this.file) return;
    try { writeJsonFile(this.file, [...this.goals.values()]); } catch { /* the goal still lives in memory */ }
  }
  get(chatId) { return this.goals.get(chatId) ?? null; }
  all() { return [...this.goals.values()]; }
  save(chatId, patch = {}) {
    const now = new Date().toISOString();
    const current = this.goals.get(chatId) ?? { chatId, createdAt: now };
    const next = { ...current, ...patch, chatId, updatedAt: now };
    this.goals.set(chatId, next);
    this.#save();
    return next;
  }
  remove(chatId) {
    if (!this.goals.delete(chatId)) return;
    this.#save();
  }
  /** Active goals that were not paused by the person and may go on after a restart. */
  listResumable() {
    return this.all().filter(goal => goal.phase === 'active' && goal.autoResume !== false && goal.workspacePath);
  }
}
