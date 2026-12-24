/**
 * Audit follow-up tests without the real Harness: workspace snapshots (per-call diff, /undo restore), "Allow in this chat",
 * protected files, the LSP client (against a tiny fake language server), the Bypass default and the "!command" runner.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureSnapshot, recordDiff, restoreSnapshot, dropFrom, latestOfKind } from '../server/agent/snapshots.mjs';
import { apply, recordGrant, actionKey, MANUAL_PRESET } from '../server/agent/plugins/strata-gate.mjs';
import { apply as applySnapshots, isMutating } from '../server/agent/plugins/strata-snapshots.mjs';
import { lspDiagnostics, formatDiagnostics, splitCommand, languageId, autoLspCommand } from '../server/agent/lsp.mjs';
import { createAgentTools } from '../server/agent/tools-settings.mjs';
import { runShell } from '../server/agent/plugins/strata-hooks.mjs';

const temp = prefix => mkdtempSync(join(tmpdir(), prefix));
const write = (root, rel, text) => { const full = join(root, rel); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, text); };

// ------------------------------------------------------------------------------------------ snapshots

test('snapshot: diff per call (changed, added, removed, shell included) and restore puts everything back', () => {
  const root = temp('strata-snap-'), data = temp('strata-snap-data-');
  try {
    write(root, 'src/a.txt', 'one\ntwo\n');
    write(root, 'src/b.txt', 'keep\n');
    write(root, 'node_modules/x.js', 'ignored');
    const id = captureSnapshot(root, data, 'chat-1', { kind: 'tool', tool: 'pwsh', callId: 'call-1' });
    assert.ok(id);
    // a shell command changes a, deletes b, creates c and a file inside an ignored folder
    write(root, 'src/a.txt', 'one\nTWO\nthree\n');
    rmSync(join(root, 'src/b.txt'));
    write(root, 'src/c.txt', 'new\nfile\n');
    write(root, 'dist/out.js', 'built');
    const changes = recordDiff(root, data, 'chat-1', 'call-1');
    const byPath = Object.fromEntries(changes.map(c => [c.path, c]));
    assert.equal(byPath['src/a.txt'].status, 'changed');
    assert.equal(byPath['src/a.txt'].added, 2);
    assert.equal(byPath['src/a.txt'].removed, 1);
    assert.equal(byPath['src/b.txt'].status, 'removed');
    assert.equal(byPath['src/c.txt'].status, 'added');
    assert.equal(byPath['src/c.txt'].added, 2);
    assert.ok(!changes.some(c => c.path.startsWith('node_modules') || c.path.startsWith('dist')), 'excluded folders are never snapshotted');
    // recorded once, then read back from the snapshot
    assert.deepEqual(recordDiff(root, data, 'chat-1', 'call-1'), changes);

    const r = restoreSnapshot(root, data, 'chat-1', id);
    assert.equal(r.count, 3);
    assert.equal(readFileSync(join(root, 'src/a.txt'), 'utf8'), 'one\ntwo\n');
    assert.equal(readFileSync(join(root, 'src/b.txt'), 'utf8'), 'keep\n');
    assert.equal(existsSync(join(root, 'src/c.txt')), false);
    dropFrom(data, 'chat-1', 0);
    assert.equal(latestOfKind(data, 'chat-1', 'tool'), null);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(data, { recursive: true, force: true }); }
});

test('snapshot: message snapshots and tool snapshots are found by kind; the undo of a message reverts all its steps', () => {
  const root = temp('strata-snap2-'), data = temp('strata-snap2-data-');
  try {
    write(root, 'a.txt', 'v0');
    captureSnapshot(root, data, 'c', { kind: 'message', label: 'change a twice' });
    captureSnapshot(root, data, 'c', { kind: 'tool', callId: 't1', tool: 'edit' });
    write(root, 'a.txt', 'v1');
    captureSnapshot(root, data, 'c', { kind: 'tool', callId: 't2', tool: 'edit' });
    write(root, 'a.txt', 'v2');
    const step = latestOfKind(data, 'c', 'tool');
    assert.equal(restoreSnapshot(root, data, 'c', step.id).restored.length, 1);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'v1');
    const msg = latestOfKind(data, 'c', 'message');
    assert.equal(restoreSnapshot(root, data, 'c', msg.id).count, 1);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'v0');
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(data, { recursive: true, force: true }); }
});

test('snapshots plugin: takes a snapshot before a changing call only', async () => {
  const root = temp('strata-snap3-'), data = temp('strata-snap3-data-');
  try {
    write(root, 'a.txt', 'v0');
    let handler;
    const ctx = { on: (event, fn) => { if (event === 'tools/pre-execute') handler = fn; }, sessions: { get: () => undefined }, workingDirectory: { get: () => root } };
    applySnapshots(ctx, { dataDir: data });
    const session = { id: 'chat-1', header: {} };
    let ran = 0;
    const call = async (name, args, callId) => handler({ name, arguments: args, callId, agent: { session } }, async () => { ran++; return { kind: 'allow' }; });
    await call('read', { file_path: 'a.txt' }, 'r1');
    await call('pwsh', { command: 'Get-ChildItem' }, 's1');
    assert.equal(latestOfKind(data, 'chat-1', 'tool'), null, 'read-only calls take no snapshot');
    await call('edit', { file_path: 'a.txt' }, 'e1');
    await call('bash', { command: 'rm -rf a.txt' }, 's2');
    const ids = [];
    for (let i = 0; i < 2; i++) {
      const t = latestOfKind(data, 'chat-1', 'tool');
      ids.push(t.callId);
      dropFrom(data, 'chat-1', i === 0 ? 0 : t.at);
      if (i === 0) break;
    }
    assert.equal(ids[0], 's2');
    assert.ok(isMutating({ name: 'write', arguments: {} }) && !isMutating({ name: 'web_search', arguments: {} }) && !isMutating({ name: 'grep', arguments: {} }));
    assert.equal(ran, 4);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(data, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------------------------------ "Allow in this chat"

function rig({ preset = MANUAL_PRESET, answers = ['allowed-once'], config = {} } = {}) {
  const handlers = [], asked = [], sessions = new Map(), policy = new Map();
  const ctx = {
    sessions: { get: id => sessions.get(id) },
    permissionPresets: { current: s => s.preset ?? preset },
    approval: {
      overrideOf: s => policy.get(s.id) ?? null,
      request: async req => { asked.push(req.reason); return answers[Math.min(asked.length - 1, answers.length - 1)]; },
    },
    on: (event, fn) => { if (event === 'tools/pre-execute') handlers.push(fn); },
    inject: () => {},
  };
  apply(ctx, config);
  const session = (id, extra = {}) => { const s = { id, header: {}, append: (type, data) => { if (type === 'approval/policy') policy.set(id, data.policy); }, ...extra }; sessions.set(id, s); return s; };
  const call = async (s, exec, callId) => handlers[0]({ ...exec, callId, agent: { session: s } }, async () => ({ kind: 'allow' }));
  return { ctx, session, call, asked };
}

test('Allow in this chat: one yes holds for the same action in that chat, other actions and chats still ask', async () => {
  const dir = temp('strata-allow-');
  try {
    const r = rig({ config: { allowDir: dir } });
    const chat = r.session('chat-1');
    const other = r.session('chat-2');
    const edit = { name: 'edit', arguments: { file_path: 'src/app.ts' } };
    const first = await r.call(chat, edit, 'call-1');
    assert.equal(first.kind, 'ask');
    recordGrant(dir, 'chat-1', 'call-1');
    assert.equal((await r.call(chat, edit, 'call-2')).kind, 'allow', 'same file in the same chat runs without a question');
    assert.equal((await r.call(chat, { name: 'edit', arguments: { file_path: 'src/other.ts' } }, 'call-3')).kind, 'ask', 'a different file asks');
    assert.equal((await r.call(other, edit, 'call-4')).kind, 'ask', 'another chat asks for itself');
    // exact shell command is its own key
    const shell = { name: 'pwsh', arguments: { command: 'npm run build' } };
    await r.call(chat, shell, 'call-5');
    recordGrant(dir, 'chat-1', 'call-5');
    assert.equal((await r.call(chat, shell, 'call-6')).kind, 'allow');
    assert.equal((await r.call(chat, { name: 'pwsh', arguments: { command: 'npm run deploy' } }, 'call-7')).kind, 'ask', 'another command asks');
    // the allow list survives a restart (kept in a file)
    const again = rig({ config: { allowDir: dir } });
    assert.equal((await again.call(again.session('chat-1'), edit, 'call-8')).kind, 'allow');
    assert.equal(actionKey(edit), 'edit:src/app.ts');
    assert.equal(actionKey(shell), 'shell:npm run build');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------------------------------ protected files

test('protected files: .env and key files ask before a read in Manual, example files do not', async () => {
  const r = rig();
  const chat = r.session('chat-1');
  const readEnv = await r.call(chat, { name: 'read', arguments: { file_path: 'C:/proj/.env' } }, 'r1');
  assert.equal(readEnv.kind, 'ask');
  assert.match(readEnv.reason, /passwords or keys/);
  assert.equal((await r.call(chat, { name: 'read', arguments: { file_path: 'C:/proj/.env.example' } }, 'r2')).kind, 'allow');
  assert.equal((await r.call(chat, { name: 'grep', arguments: { pattern: 'KEY', path: '.ssh' } }, 'r3')).kind, 'ask');
  assert.equal((await r.call(chat, { name: 'pwsh', arguments: { command: 'cat .env' } }, 'r4')).kind, 'ask', 'a read-only shell that cats .env asks');
  assert.equal((await r.call(chat, { name: 'pwsh', arguments: { command: 'cat README.md' } }, 'r5')).kind, 'allow');
  assert.equal((await r.call(chat, { name: 'read', arguments: { file_path: 'src/secrets.ts' } }, 'r6')).kind, 'allow');
});

test('protected files: Bypass refuses changing .git, .mcp.json, .env, shell profiles and keys; normal files pass', async () => {
  const r = rig({ preset: 'strata-bypass', config: { blocked: [] } });
  const chat = r.session('chat-b');
  for (const [name, args] of [
    ['edit', { file_path: 'C:/proj/.git/config' }],
    ['write', { file_path: 'C:/proj/.mcp.json' }],
    ['write', { file_path: 'C:/proj/.env' }],
    ['write', { file_path: 'C:/proj/.env.local' }],
    ['edit', { file_path: 'C:/Users/me/.zshrc' }],
    ['edit', { file_path: 'C:/Users/me/Documents/PowerShell/Microsoft.PowerShell_profile.ps1' }],
    ['write', { file_path: 'C:/proj/.pi/config.json' }],
    ['pwsh', { command: 'echo x > .git/hooks/pre-commit' }],
    ['pwsh', { command: 'Set-Content .env "A=1"' }],
  ]) {
    const d = await r.call(chat, { name, arguments: args }, `b-${name}-${JSON.stringify(args).length}`);
    assert.equal(d.kind, 'deny', `${name} ${JSON.stringify(args)} must be refused in Bypass`);
    assert.match(d.reason, /protected/);
  }
  assert.equal((await r.call(chat, { name: 'edit', arguments: { file_path: 'C:/proj/src/app.ts' } }, 'b-ok')).kind, 'allow');
  assert.equal((await r.call(chat, { name: 'write', arguments: { file_path: 'C:/proj/.env.example' } }, 'b-ex')).kind, 'allow');
});

// ------------------------------------------------------------------------------------------ Bypass default

test('Bypass is not sandboxed by default, and can still be switched on', () => {
  const dir = temp('strata-tools-');
  try {
    let saved;
    const tools = createAgentTools({ read: () => saved, write: v => { saved = v; }, dataDir: dir });
    assert.equal(tools.view().restrictBypass, false, 'off by default: the Windows sandbox fails on some folders');
    assert.equal(tools.profileView().restrictBypass, false);
    tools.update({ restrictBypass: true });
    assert.equal(tools.view().restrictBypass, true);
    tools.update({ restrictBypass: false });
    assert.equal(tools.view().restrictBypass, false);
    tools.update({ lspCommand: 'typescript-language-server --stdio' });
    assert.equal(tools.view().lspCommand, 'typescript-language-server --stdio');
    assert.equal(tools.profileView().lspCommand, 'typescript-language-server --stdio');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------------------------------ LSP

test('LSP client: talks to a language server over stdio and returns its diagnostics', async () => {
  const root = temp('strata-lsp-');
  try {
    write(root, 'bad.ts', 'const a = 1;\nconst b = ERR;\nexport { a, b };\n');
    const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-lsp.mjs');
    const cmd = `node "${fixture}" --stdio`;
    const r = await lspDiagnostics(cmd, root, 'bad.ts', { timeoutMs: 8000 });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.diagnostics.length, 1);
    assert.equal(r.diagnostics[0].line, 2);
    assert.equal(r.diagnostics[0].severity, 1);
    assert.match(r.diagnostics[0].message, /Found ERR/);
    assert.match(formatDiagnostics(r.diagnostics)[0], /^2:1 error Found ERR \[fake-lsp\]$/);
    assert.equal(languageId('a.tsx'), 'typescriptreact');
    // "auto": picks an installed server for the file's language, or nothing when none is installed
    assert.equal(autoLspCommand('a.ts', () => true), 'typescript-language-server --stdio');
    assert.equal(autoLspCommand('a.tsx', () => true), 'typescript-language-server --stdio');
    assert.equal(autoLspCommand('a.py', name => name === 'pyright-langserver'), 'pyright-langserver --stdio');
    assert.equal(autoLspCommand('a.py', name => name === 'pylsp'), 'pylsp');
    assert.equal(autoLspCommand('a.ts', () => false), null);
    assert.equal(autoLspCommand('notes.txt', () => true), null);
    assert.deepEqual(splitCommand('pyright-langserver --stdio'), ['pyright-langserver', '--stdio']);
    assert.equal((await lspDiagnostics('', root, 'bad.ts')).ok, false);
    const bad = await lspDiagnostics('definitely-not-a-real-lsp-server-xyz --stdio', root, 'bad.ts', { timeoutMs: 4000 });
    assert.equal(bad.ok, false);
    assert.ok(bad.error);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); }
});

// ------------------------------------------------------------------------------------------ "!" command

test('"!" shell runner: runs in the folder and returns output and exit code', () => {
  const root = temp('strata-shell-');
  try {
    const ok = runShell(process.platform === 'win32' ? 'echo hello' : 'echo hello', root, 10_000);
    assert.equal(ok.code, 0);
    assert.match(ok.output, /hello/);
    const bad = runShell(process.platform === 'win32' ? 'exit 3' : 'exit 3', root, 10_000);
    assert.equal(bad.code, 3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
