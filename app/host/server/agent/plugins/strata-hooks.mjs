/**
 * Strata automation plugin (the user's own hooks, like Claude Code's, and the automatic check after an edit, like
 * OpenCode's language-server errors).
 *
 * config.file        JSON file the host rewrites on every Settings change: { hooks: [{ id, event, command }] }
 *                    event 'after-edit': runs after the assistant edited or wrote a file; its output goes back to the model
 *                    event 'after-turn': runs when a turn ends; its output is not shown
 * config.autoCheck   after an edit of a TypeScript or Python file, run the project's own check and give the errors back
 * config.lspCommand  language server command for real LSP diagnostics ("auto": an installed server for the file's language)
 *
 * Ordinary ESM, loaded by absolute path from the profile, like strata-edit-recovery.mjs.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';

import { lspDiagnostics, formatDiagnostics, autoLspCommand } from '../lsp.mjs';

export const name = 'strata-hooks';
export const inject = ['tools'];

export const HOOK_TIMEOUT_MS = 60_000;
export const CHECK_TIMEOUT_MS = 25_000;
export const OUTPUT_LIMIT = 4000;

const clip = (text, max) => {
  const s = String(text ?? '').trim();
  return s.length > max ? s.slice(0, max) + `\n… (${s.length - max} more characters)` : s;
};

/** Run one command line in `cwd`, bounded in time. Exported for tests. */
export function runCommand(command, cwd, timeoutMs = HOOK_TIMEOUT_MS, platform = process.platform, spawn = spawnSync) {
  const line = String(command ?? '').trim();
  if (!line) return { code: 1, output: 'empty command' };
  const started = Date.now();
  const shell = platform === 'win32';
  const r = spawn(line, [], { cwd, shell, encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024 });
  const output = clip([r.stdout, r.stderr].filter(Boolean).join('\n'), OUTPUT_LIMIT);
  const timedOut = r.error?.code === 'ETIMEDOUT' || (r.signal && Date.now() - started >= timeoutMs - 50);
  return { code: timedOut ? 124 : (typeof r.status === 'number' ? r.status : 1), output: timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s${output ? '\n' + output : ''}` : output };
}

/** Run one shell command for the message box ("!command"), with a larger output limit. */
export function runShell(command, cwd, timeoutMs = 30_000, platform = process.platform, spawn = spawnSync) {
  const line = String(command ?? '').trim();
  if (!line) return { code: 1, output: 'empty command' };
  const started = Date.now();
  const r = spawn(line, [], { cwd, shell: platform === 'win32', encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
  const raw = [r.stdout, r.stderr].filter(Boolean).join('\n');
  const output = raw.length > 20_000 ? raw.slice(0, 20_000) + `\n… (${raw.length - 20_000} more characters)` : raw;
  const timedOut = r.error?.code === 'ETIMEDOUT' || (r.signal && Date.now() - started >= timeoutMs - 50);
  return { code: timedOut ? 124 : (typeof r.status === 'number' ? r.status : 1), output: timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s${output ? '\n' + output : ''}` : output };
}

export function readHooks(file) {
  if (!file) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return (Array.isArray(parsed?.hooks) ? parsed.hooks : []).filter(h => h && (h.event === 'after-edit' || h.event === 'after-turn') && typeof h.command === 'string' && h.command.trim());
  } catch { return []; }
}

const CODE = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

/** What check to run after this file changed, or null. Exported for tests. */
export function autoCheckPlan(cwd, file, exists = existsSync, readFile = readFileSync) {
  const ext = extname(String(file ?? '')).toLowerCase();
  const full = resolve(cwd, String(file ?? ''));
  if (ext === '.py') return { cwd, command: `python -m py_compile "${full}"`, label: 'Python syntax check' };
  if (!CODE.has(ext)) return null;
  // Walk up from the file's folder to the workspace looking for a project that defines `typecheck`.
  let dir = dirname(full);
  const root = resolve(cwd);
  for (let i = 0; i < 8; i++) {
    const pkg = join(dir, 'package.json');
    if (exists(pkg)) {
      try {
        const scripts = JSON.parse(readFile(pkg, 'utf8'))?.scripts;
        if (scripts && typeof scripts.typecheck === 'string' && scripts.typecheck.trim()) return { cwd: dir, command: 'npm run typecheck', label: 'TypeScript check' };
      } catch { /* not ours to read */ }
      break;
    }
    const parent = dirname(dir);
    if (parent === dir || dir.length <= root.length) break;
    dir = parent;
  }
  if (exists(join(root, 'tsconfig.json'))) return { cwd: root, command: 'npx --no-install tsc --noEmit --pretty false', label: 'TypeScript check' };
  return null;
}

export function apply(ctx, config = {}) {
  const file = config?.file;
  const autoCheck = config?.autoCheck === true;
  const lspCommand = typeof config?.lspCommand === 'string' ? config.lspCommand.trim() : '';
  if (typeof ctx?.on !== 'function') return;
  // A check runs at most once in this window per session and project: ten edits in a row should not start ten type checks.
  const lastCheck = new Map();
  let lastFile = null;

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (decision?.kind !== 'accept' || result?.isError === true) return decision;
    if (exec?.name !== 'edit' && exec?.name !== 'write') return decision;
    const session = exec.agent?.session;
    let cwd = process.cwd();
    try { cwd = ctx.workingDirectory?.get?.(session) ?? cwd; } catch { /* keep cwd */ }
    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
    const changed = args.file_path ?? args.path ?? lastFile;
    if (typeof changed === 'string' && changed.trim()) lastFile = changed;
    const notes = [];
    for (const hook of readHooks(file).filter(h => h.event === 'after-edit')) {
      try {
        const r = runCommand(hook.command, cwd, HOOK_TIMEOUT_MS);
        if (!r.output && r.code === 0) continue;
        notes.push(`Hook "${clip(hook.command, 60)}" ${r.code === 0 ? 'succeeded' : `failed (exit code ${r.code})`}:${r.output ? '\n' + r.output : ' (no output)'}`);
      } catch (e) { notes.push(`Hook "${clip(hook.command, 60)}" could not run: ${e?.message ?? e}`); }
    }
    if (autoCheck && typeof changed === 'string' && changed.trim()) {
      const plan = autoCheckPlan(cwd, changed);
      if (plan) {
        const key = `${session?.id ?? ''}|${plan.cwd}|${plan.command}`;
        const last = lastCheck.get(key) ?? 0;
        if (Date.now() - last > 15_000) {
          lastCheck.set(key, Date.now());
          try {
            const r = runCommand(plan.command, plan.cwd, CHECK_TIMEOUT_MS);
            if (r.code !== 0 || r.output) {
              notes.push(`Automatic check after edit (${plan.label}, ${r.code === 0 ? 'passed' : `exit code ${r.code}`}):${r.output ? '\n' + r.output : ' (no output)'}\nFix the errors this check reports before you finish.`);
            }
          } catch (e) { notes.push(`Automatic check could not run: ${e?.message ?? e}`); }
        }
      }
    }
    // A language server (the person's command, or "auto": an installed server for the file's language) gives real LSP
    // diagnostics for the edited file in addition to the project check.
    const serverCommand = lspCommand && lspCommand !== 'auto' ? lspCommand : (autoCheck && typeof changed === 'string' && changed.trim() ? autoLspCommand(changed) : null);
    if (autoCheck && serverCommand && typeof changed === 'string' && changed.trim()) {
      const key = `lsp|${session?.id ?? ''}|${cwd}|${changed}`;
      const last = lastCheck.get(key) ?? 0;
      if (Date.now() - last > 15_000) {
        lastCheck.set(key, Date.now());
        try {
          const r = await lspDiagnostics(serverCommand, cwd, changed, { timeoutMs: CHECK_TIMEOUT_MS });
          if (r.ok && r.diagnostics.length) {
            const errors = r.diagnostics.filter(d => d.severity === 1).length;
            notes.push(`Language server diagnostics (${errors} error${errors === 1 ? '' : 's'}, ${r.diagnostics.length - errors} other):\n${clip(formatDiagnostics(r.diagnostics).join('\n'), OUTPUT_LIMIT)}\nFix the errors this check reports before you finish.`);
          } else if (!r.ok && r.error) {
            notes.push(`Language server check could not run: ${clip(r.error, 400)}`);
          }
        } catch (e) { notes.push(`Language server check could not run: ${e?.message ?? e}`); }
      }
    }
    if (!notes.length) return decision;
    return { ...decision, content: [...(decision.content ?? result.content ?? []), { type: 'text', text: notes.join('\n\n') }] };
  });

  // after-turn hooks: when the turn ends, run each command detached from the reply; its output is not shown.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return;
    const hooks = readHooks(file).filter(h => h.event === 'after-turn');
    if (!hooks.length) return;
    let cwd = process.cwd();
    try { cwd = ctx.workingDirectory?.get?.(session) ?? cwd; } catch { /* keep cwd */ }
    for (const hook of hooks) {
      try { runCommand(hook.command, cwd, HOOK_TIMEOUT_MS); } catch { /* a hook never ends a turn */ }
    }
  });
}
