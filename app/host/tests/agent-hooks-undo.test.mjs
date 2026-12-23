import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordBefore, undoAll, hasUndo, undoDirFor } from '../server/agent/undo-changes.mjs';
import { apply, autoCheckPlan, readHooks, runCommand } from '../server/agent/plugins/strata-hooks.mjs';
import { standardPreset } from '../server/agent/preset.mjs';
import { buildProfile } from '../server/agent/profile.mjs';
import { createAgentTools } from '../server/agent/tools-settings.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'strata-hooks-undo-'));

test('undo journal puts a changed file back, removes a created file, and clears itself', () => {
  const dir = tmp();
  try {
    const ws = join(dir, 'ws'); mkdirSync(ws);
    const kept = join(ws, 'a.txt'); writeFileSync(kept, 'old text');
    const made = join(ws, 'new.txt');
    const journal = undoDirFor(join(dir, 'data'));
    assert.equal(recordBefore(journal, 'session-1', kept), true);
    assert.equal(recordBefore(journal, 'session-1', made), true);
    writeFileSync(kept, 'new text');
    writeFileSync(made, 'created');
    // a second edit of the same file keeps the first (original) text
    assert.equal(recordBefore(journal, 'session-1', kept), true);
    writeFileSync(kept, 'newer text');
    assert.equal(hasUndo(journal, 'session-1'), true);
    const result = undoAll(journal, 'session-1');
    assert.deepEqual(result.restored, [kept]);
    assert.deepEqual(result.removed, [made]);
    assert.equal(readFileSync(kept, 'utf8'), 'old text');
    assert.equal(existsSync(made), false);
    assert.equal(hasUndo(journal, 'session-1'), false);
    assert.equal(undoAll(journal, 'session-1').count, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('autoCheckPlan picks the project typecheck, tsc, or Python syntax check', () => {
  const dir = tmp();
  try {
    const ws = join(dir, 'proj'); mkdirSync(ws);
    mkdirSync(join(ws, 'src'));
    writeFileSync(join(ws, 'src', 'a.ts'), 'export const a = 1;\n');
    assert.equal(autoCheckPlan(ws, 'src/a.ts'), null);
    writeFileSync(join(ws, 'tsconfig.json'), '{}');
    assert.equal(autoCheckPlan(ws, 'src/a.ts').command, 'npx --no-install tsc --noEmit --pretty false');
    writeFileSync(join(ws, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' } }));
    assert.deepEqual(autoCheckPlan(ws, 'src/a.ts'), { cwd: ws, command: 'npm run typecheck', label: 'TypeScript check' });
    writeFileSync(join(ws, 'b.py'), 'print(1)\n');
    const py = autoCheckPlan(ws, 'b.py');
    assert.match(py.command, /python -m py_compile/);
    assert.equal(autoCheckPlan(ws, 'notes.txt'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runCommand runs a shell command and returns its output and exit code', () => {
  const ok = runCommand('node -p "1+1"', process.cwd(), 10_000);
  assert.equal(ok.code, 0);
  assert.equal(ok.output.trim(), '2');
  const bad = runCommand('node -e "process.exit(3)"', process.cwd(), 10_000);
  assert.equal(bad.code, 3);
});

test('hooks plugin gives an after-edit hook output back to the model and skips a passing quiet hook', async () => {
  const dir = tmp();
  try {
    const hooksFile = join(dir, 'hooks.json');
    writeFileSync(hooksFile, JSON.stringify({ hooks: [
      { id: 'h1', event: 'after-edit', command: 'node -p "2+2"' },
      { id: 'h2', event: 'after-turn', command: 'node -p "turned"' },
    ] }));
    assert.equal(readHooks(hooksFile).length, 2);
    const handlers = {};
    const ctx = { on: (event, fn) => { handlers[event] = fn; }, workingDirectory: { get: () => dir } };
    apply(ctx, { file: hooksFile, autoCheck: false });
    const exec = { name: 'edit', arguments: { file_path: 'a.txt' }, agent: { session: { id: 's1' } } };
    const result = { content: [{ type: 'text', text: 'ok' }] };
    const decision = await handlers['tools/post-execute'](exec, result, async () => ({ kind: 'accept', content: result.content }));
    assert.equal(decision.content.length, 2);
    assert.match(decision.content[1].text, /2\+2/);
    assert.match(decision.content[1].text, /\n4/);
    // a read tool is not touched
    const read = await handlers['tools/post-execute']({ ...exec, name: 'read' }, result, async () => ({ kind: 'accept', content: result.content }));
    assert.equal(read.content.length, 1);
    // a failed edit is not touched either
    const failed = await handlers['tools/post-execute'](exec, { isError: true }, async () => ({ kind: 'accept', content: result.content }));
    assert.equal(failed.content.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('small tool set keeps only the basic tools; the normal preset keeps subagents and goals', () => {
  const small = standardPreset({ platform: 'win32', minimal: true });
  const ids = small.plugins.map(p => p.id);
  assert.ok(ids.includes('tool-fs') && ids.includes('tool-pwsh') && ids.includes('compaction'));
  assert.ok(!ids.includes('delegation') && !ids.includes('tool-goal') && !ids.includes('tool-web'));
  const full = standardPreset({ platform: 'win32' });
  assert.ok(full.plugins.some(p => p.id === 'delegation') && full.plugins.some(p => p.id === 'tool-goal'));
});

test('profile wires the hooks and undo plugins and the restricted Bypass sandbox', () => {
  const dir = tmp();
  try {
    const base = { off: new Set(), search: { provider: 'builtin', key: '' }, webWithoutAsking: false, browserEnabled: false, servers: {}, hasInstructionTools: false, hasCommandTools: false, runAsAdminEnabled: false, blockedFolders: [], toolFile: null, hooksFile: join(dir, 'hooks.json'), undoDir: join(dir, 'undo'), autoCheck: true, minimalTools: false, restrictBypass: true };
    const profile = buildProfile({ tools: base, gate: false });
    assert.match(profile.patch, /strata-hooks/);
    assert.match(profile.patch, /strata-undo/);
    assert.match(profile.patch, /"autoCheck": true/);
    const permission = JSON.parse(profile.patch.split('\n').filter(l => l.trim() && !l.startsWith('#')).join('\n')).find(e => e.id === 'permission');
    assert.equal(permission.config.presets['strata-bypass'].sandbox, 'workspace-write');
    assert.equal(permission.config.presets['strata-manual'].sandbox, 'danger-full-access');
    const open = buildProfile({ tools: { ...base, restrictBypass: false }, gate: false });
    const permission2 = JSON.parse(open.patch.split('\n').filter(l => l.trim() && !l.startsWith('#')).join('\n')).find(e => e.id === 'permission');
    assert.equal(permission2.config.presets['strata-bypass'].sandbox, 'danger-full-access');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Settings -> Tools saves hooks and the three switches, and writes the hook file', () => {
  const dir = tmp();
  try {
    let saved = {};
    const tools = createAgentTools({ read: () => saved, write: v => { saved = v; }, dataDir: dir });
    tools.ensureFile();
    const view = tools.update({ hooks: { add: { event: 'after-edit', command: 'npm test' } }, autoCheck: true, minimalTools: true, restrictBypass: true });
    assert.equal(view.hooks.length, 1);
    assert.equal(view.hooks[0].command, 'npm test');
    assert.equal(view.autoCheck, true);
    assert.equal(view.minimalTools, true);
    assert.equal(view.restrictBypass, true);
    const file = JSON.parse(readFileSync(join(dir, 'agent', 'hooks.json'), 'utf8'));
    assert.deepEqual(file.hooks.map(h => h.event), ['after-edit']);
    assert.equal(tools.profileView().autoCheck, true);
    assert.equal(tools.profileView().minimalTools, true);
    assert.equal(tools.profileView().restrictBypass, true);
    assert.equal(tools.profileView().hooksFile, join(dir, 'agent', 'hooks.json'));
    assert.throws(() => tools.update({ hooks: { add: { event: 'never', command: 'x' } } }), /Choose when the hook runs/);
    assert.throws(() => tools.update({ hooks: { add: { event: 'after-turn', command: '  ' } } }), /Enter the command/);
    const id = view.hooks[0].id;
    assert.equal(tools.update({ hooks: { remove: id } }).hooks.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
