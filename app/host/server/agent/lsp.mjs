/**
 * A small Language Server Protocol client (JSON-RPC over stdio) used by the automatic check after an edit.
 *
 * It starts the language server command the person sets in Settings -> Tools (for example
 * `typescript-language-server --stdio` or `pyright-langserver --stdio`), opens the edited file, waits for the server's
 * `textDocument/publishDiagnostics` and returns the errors and warnings. No dependencies, no installation: with no
 * command set the check falls back to the project's own TypeScript / Python syntax check.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Whether a program can be found on PATH (for auto-detecting an installed language server). */
export function hasCommand(name, env = process.env, platform = process.platform) {
  const dirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const exts = platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : [''];
  return dirs.some(dir => exts.some(ext => { try { return existsSync(join(dir, name + ext)); } catch { return false; } }));
}
/** URIs from a language server may differ in case or escaping (file:///D:/x vs file:///d%3A/x): compare them normalized. */
function sameUri(a, b) {
  const norm = (u) => { try { let s = decodeURIComponent(String(u ?? '')).replace(/\\/g, '/'); if (process.platform === 'win32') s = s.toLowerCase(); return s; } catch { return String(u ?? '').toLowerCase(); } };
  return norm(a) === norm(b);
}
/**
 * The language server to use for a file when the person left the setting as "auto" (or empty): an installed server for the
 * file's language, or null. TypeScript/JavaScript: typescript-language-server. Python: pyright-langserver, then pylsp.
 * @param {string} file
 * @param {(name: string) => boolean} [has]
 * @returns {string|null}
 */
export function autoLspCommand(file, has = hasCommand) {
  const lang = languageId(file);
  if (!lang) return null;
  if (lang === 'typescript' || lang === 'typescriptreact' || lang === 'javascript' || lang === 'javascriptreact') {
    // typescript-language-server finds the TypeScript package next to itself (global node_modules) or in the project.
    return has('typescript-language-server') ? 'typescript-language-server --stdio' : null;
  }
  if (lang === 'python') {
    if (has('pyright-langserver')) return 'pyright-langserver --stdio';
    if (has('pylsp')) return 'pylsp';
    return null;
  }
  return null;
}

/** The LSP language id for a file, or null when the file type is not a code file. */
export function languageId(file) {
  const ext = extname(String(file ?? '')).toLowerCase();
  if (ext === '.tsx') return 'typescriptreact';
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') return 'typescript';
  if (ext === '.jsx') return 'javascriptreact';
  if (['.js', '.mjs', '.cjs'].includes(ext)) return 'javascript';
  if (ext === '.py' || ext === '.pyw') return 'python';
  if (ext === '.go') return 'go';
  if (ext === '.rs') return 'rust';
  if (ext === '.json') return 'json';
  return null;
}

/** Split a command line into program and arguments (whitespace separated; quotes group a word). */
export function splitCommand(line) {
  const out = [];
  let cur = '', quote = null;
  for (const ch of String(line ?? '').trim()) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Ask a language server for the diagnostics of one file.
 * @param {string} command e.g. "typescript-language-server --stdio"
 * @param {string} cwd workspace root
 * @param {string} file path of the changed file (absolute or relative to cwd)
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, diagnostics: {line: number, column: number, severity: number, message: string, source: string}[], error?: string}>}
 */
export function lspDiagnostics(command, cwd, file, { timeoutMs = 10_000 } = {}) {
  return new Promise((resolvePromise) => {
    const parts = splitCommand(command);
    const full = resolve(cwd, String(file ?? ''));
    const lang = languageId(full);
    if (!parts.length || !lang) return resolvePromise({ ok: false, diagnostics: [], error: 'No language server command or unsupported file type.' });
    if (!existsSync(full)) return resolvePromise({ ok: false, diagnostics: [], error: 'The file does not exist.' });
    let text;
    try { text = readFileSync(full, 'utf8'); } catch (e) { return resolvePromise({ ok: false, diagnostics: [], error: `The file could not be read: ${e?.message ?? e}` }); }
    const uri = pathToFileURL(full).href;
    let child;
    try {
      // On Windows an npm-installed server is a .cmd shim (typescript-language-server.cmd, pyright-langserver.cmd): run it through the shell so PATH lookup works.
      child = spawn(parts[0], parts.slice(1), { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: process.platform === 'win32' });
    } catch (e) { return resolvePromise({ ok: false, diagnostics: [], error: `The language server could not start: ${e?.message ?? e}` }); }
    let settled = false, buffer = Buffer.alloc(0), stderr = '', nextId = 1;
    const pending = new Map();
    let publishTimer = null, diagnostics = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(publishTimer);
      try { child.stdin.end(); } catch { /* already closed */ }
      // The server may run under a shell (Windows .cmd shim): stop the whole tree so no child outlives the check.
      try {
        if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        else child.kill();
      } catch { /* already gone */ }
      resolvePromise(value);
    };
    const send = (message) => {
      try {
        const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf8');
        child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
        child.stdin.write(body);
      } catch { /* the close handler settles */ }
    };
    const request = (method, params) => new Promise((res) => { const id = nextId++; pending.set(id, res); send({ id, method, params }); });
    const timer = setTimeout(() => finish({ ok: false, diagnostics: [], error: `The language server did not answer within ${Math.round(timeoutMs / 1000)} s.` }), timeoutMs);
    child.on('error', e => finish({ ok: false, diagnostics: [], error: `The language server could not start (${e?.message ?? e}). Check the command in Settings → Tools.` }));
    child.on('exit', (code) => {
      if (settled) return;
      if (diagnostics) finish({ ok: true, diagnostics });
      else finish({ ok: false, diagnostics: [], error: `The language server stopped before reporting (exit code ${code ?? 'unknown'})${stderr.trim() ? `: ${stderr.trim().slice(0, 300)}` : ''}` });
    });
    child.stderr.on('data', (chunk) => { if (stderr.length < 4000) stderr += String(chunk); });
    child.stdout.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        const header = buffer.subarray(0, headerEnd).toString('utf8');
        const m = /content-length:\s*(\d+)/i.exec(header);
        if (!m) { buffer = buffer.subarray(headerEnd + 4); continue; }
        const length = Number(m[1]);
        if (buffer.length < headerEnd + 4 + length) return;
        const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString('utf8');
        buffer = buffer.subarray(headerEnd + 4 + length);
        let msg;
        try { msg = JSON.parse(body); } catch { continue; }
        if (msg.id !== undefined && pending.has(msg.id)) { const done = pending.get(msg.id); pending.delete(msg.id); done(msg); continue; }
        if (msg.method === 'textDocument/publishDiagnostics' && sameUri(msg.params?.uri, uri)) {
          const list = Array.isArray(msg.params.diagnostics) ? msg.params.diagnostics : [];
          diagnostics = list.map(d => ({
            line: (d.range?.start?.line ?? 0) + 1,
            column: (d.range?.start?.character ?? 0) + 1,
            severity: Number(d.severity) || 1,
            message: String(d.message ?? '').replace(/\s+/g, ' ').slice(0, 400),
            source: d.source ? String(d.source) : 'language server',
          }));
          clearTimeout(publishTimer);
          // Give the server a moment to send more diagnostics for the same file, then stop.
          publishTimer = setTimeout(() => finish({ ok: true, diagnostics }), 350);
        }
      }
    });
    (async () => {
      const init = await request('initialize', { processId: process.pid, rootUri: pathToFileURL(resolve(cwd)).href, capabilities: { textDocument: { publishDiagnostics: {} } }, workspaceFolders: [{ uri: pathToFileURL(resolve(cwd)).href, name: 'workspace' }] });
      if (!init || init.error) return finish({ ok: false, diagnostics: [], error: `The language server refused to start: ${init?.error?.message ?? 'unknown error'}` });
      send({ method: 'initialized', params: {} });
      send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: lang, version: 1, text } } });
    })();
  });
}

/** Plain lines for the model: errors first, then warnings; at most `limit`. */
export function formatDiagnostics(diagnostics, limit = 30) {
  const sorted = [...diagnostics].sort((a, b) => (a.severity - b.severity) || (a.line - b.line));
  return sorted.slice(0, limit).map(d => `${d.line}:${d.column} ${d.severity === 1 ? 'error' : d.severity === 2 ? 'warning' : 'note'} ${d.message}${d.source ? ` [${d.source}]` : ''}`);
}
