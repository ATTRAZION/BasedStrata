import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GoalStore, parseChecklist, goalChecklist, extractArtifacts, goalArtifacts,
  composeGoalObjective, checkArtifacts, missingArtifactText, writeJsonFile,
} from '../server/agent/goal-progress.mjs';
import { apply, verifyGoalArtifacts } from '../server/agent/plugins/strata-goal-check.mjs';
import { GOAL_CHECK_PLUGIN, buildProfile } from '../server/agent/profile.mjs';
import { createAgentBridge } from '../server/agent/agent-bridge.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'strata-goal-'));

test('parseChecklist reads checkboxes, bullets and numbered lines, and falls back to the goal itself', () => {
  const list = parseChecklist('Build the page\n- [x] make index.html\n- [ ] write notes.md\n1. [ ] run a check');
  assert.deepEqual(list.map(item => [item.id, item.done, item.text]), [
    ['c1', true, 'make index.html'], ['c2', false, 'write notes.md'], ['c3', false, 'run a check'],
  ]);
  const bullets = parseChecklist('- first\n- second');
  assert.deepEqual(bullets.map(item => item.text), ['first', 'second']);
  const plain = parseChecklist('  Make a single    report.md  ');
  assert.equal(plain.length, 1);
  assert.equal(plain[0].text, 'Make a single report.md');
  assert.equal(plain[0].done, false);
});

test('goalChecklist uses the plan steps when a plan is running', () => {
  const plan = { steps: [{ id: 's1', text: 'first step', state: 'done' }, { id: 's2', text: 'second step', state: 'running' }] };
  assert.deepEqual(goalChecklist('Plan title', plan).map(item => [item.id, item.done, item.text]), [
    ['s1', true, 'first step'], ['s2', false, 'second step'],
  ]);
});

test('extractArtifacts finds files in plain words, removes URLs, and keeps verify-read lines', () => {
  const artifacts = extractArtifacts('Write report.md and docs/out.txt. See https://example.com/other.html. Then check `notes/my file.txt`.');
  assert.deepEqual(artifacts.map(item => item.path), ['report.md', 'docs/out.txt', 'notes/my file.txt']);
  const checked = extractArtifacts('Make a.txt [verify-read a.txt | READY] and b.md');
  assert.deepEqual(checked, [{ path: 'a.txt', line: 'READY' }, { path: 'b.md' }]);
  const planArtifacts = goalArtifacts('Plan', [{ id: 'c1', text: 'step one' }], { steps: [{ text: 'create out/one.txt' }, { text: 'change two.txt [verify-read two.txt | DONE]' }] });
  assert.deepEqual(planArtifacts.map(item => item.path), ['out/one.txt', 'two.txt']);
  assert.equal(planArtifacts.find(item => item.path === 'two.txt').line, 'DONE');
});

test('checkArtifacts verifies existence and exact lines, and words the missing ones', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, 'out'));
    writeFileSync(join(dir, 'out', 'report.md'), 'title\nREADY\n');
    const ok = checkArtifacts(dir, [{ path: 'out/report.md' }, { path: 'out/report.md', line: 'READY' }]);
    assert.equal(ok.ok, true);
    const bad = checkArtifacts(dir, [{ path: 'out/missing.md' }, { path: 'out/report.md', line: 'NOPE' }]);
    assert.equal(bad.ok, false);
    assert.equal(bad.results[0].exists, false);
    assert.equal(bad.results[1].exists, false);
    assert.match(missingArtifactText(bad), /out\/missing\.md/);
    assert.match(missingArtifactText(bad), /required line/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('composeGoalObjective adds the checklist and required files to the model objective', () => {
  const text = composeGoalObjective('Make report.md', [{ id: 'c1', text: 'Make report.md', done: false }], [{ path: 'report.md' }, { path: 'a.txt', line: 'READY' }]);
  assert.match(text, /^Make report\.md/);
  assert.match(text, /- \[ \] Make report\.md/);
  assert.match(text, /- report\.md/);
  assert.match(text, /"READY"/);
  assert.match(text, /update_goal complete/);
});

test('GoalStore keeps progress on disk and resumes only unpaused active goals', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'goals.json');
    const store = new GoalStore(file);
    store.save('chat-a', { objective: 'A', checklist: [{ id: 'c1', text: 'A', done: false }], artifacts: [], phase: 'active', autoResume: true, workspacePath: dir });
    store.save('chat-b', { objective: 'B', checklist: [], artifacts: [], phase: 'paused', autoResume: false, workspacePath: dir });
    const again = new GoalStore(file);
    assert.equal(again.get('chat-a').objective, 'A');
    assert.deepEqual(again.listResumable().map(item => item.chatId), ['chat-a']);
    again.save('chat-a', { phase: 'paused', autoResume: false });
    assert.equal(new GoalStore(file).listResumable().length, 0);
    again.remove('chat-a');
    assert.equal(new GoalStore(file).get('chat-a'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the bridge reads a saved goal after a restart and edits or clears it without the Harness', async () => {
  const dir = tmp();
  const agentDir = join(dir, 'agent');
  mkdirSync(agentDir, { recursive: true });
  const store = new GoalStore(join(agentDir, 'goals.json'));
  store.save('c1', { objective: 'build report.md', checklist: [{ id: 'c1', text: 'build report.md', done: false }], artifacts: [{ path: 'report.md' }], phase: 'active', autoResume: true, workspacePath: dir, mode: 'manual' });
  const bridge = createAgentBridge({ dataDir: dir, localInstances: () => [], connections: () => [], env: process.env });
  try {
    const saved = await bridge.goalState('c1');
    assert.equal(saved.phase, 'paused');
    assert.equal(saved.objective, 'build report.md');
    assert.deepEqual(saved.checklist, [{ id: 'c1', text: 'build report.md', done: false }]);
    assert.deepEqual(saved.artifacts, [{ path: 'report.md' }]);
    const frames = [];
    await bridge.goalCommand({ chatId: 'c1', line: 'edit make notes.md', mode: 'manual', onFrame: f => frames.push(f) });
    const edited = await bridge.goalState('c1');
    assert.equal(edited.objective, 'make notes.md');
    assert.equal(edited.artifacts[0].path, 'notes.md');
    await bridge.goalCommand({ chatId: 'c1', line: 'clear', mode: 'manual', onFrame: f => frames.push(f) });
    assert.equal(await bridge.goalState('c1'), null);
  } finally { await bridge.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('strata-goal-check refuses update_goal complete until every artifact exists', async () => {
  const dir = tmp();
  try {
    const checksFile = join(dir, 'goal-checks.json');
    writeJsonFile(checksFile, { s1: { workspacePath: dir, artifacts: [{ path: 'out/final.md' }, { path: 'note.txt', line: 'READY' }] } });
    let handler = null;
    apply({ on: (event, fn) => { if (event === 'tools/pre-execute') handler = fn; } }, { file: checksFile });
    assert.ok(handler);
    const next = async () => ({ kind: 'success' });
    const exec = (name, action, sessionId = 's1') => ({ name, arguments: { action }, agent: { session: { id: sessionId } } });
    const denied = await handler(exec('update_goal', 'complete'), next);
    assert.equal(denied.kind, 'deny');
    assert.match(denied.reason, /out\/final\.md/);
    assert.match(denied.reason, /note\.txt/);
    assert.deepEqual(await handler(exec('update_goal', 'complete', 'other'), next), { kind: 'success' });
    assert.deepEqual(await handler(exec('get_goal', 'complete'), next), { kind: 'success' });
    mkdirSync(join(dir, 'out'));
    writeFileSync(join(dir, 'out', 'final.md'), 'done\n');
    writeFileSync(join(dir, 'note.txt'), 'READY\n');
    assert.equal(verifyGoalArtifacts({ workspacePath: dir, artifacts: [{ path: 'out/final.md' }, { path: 'note.txt', line: 'READY' }] }).ok, true);
    assert.deepEqual(await handler(exec('update_goal', 'complete'), next), { kind: 'success' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('buildProfile includes the goal artifact check plugin with the checks file', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'goal-checks.json').replace(/\\/g, '/');
    const profile = buildProfile({ goalChecksFile: file });
    const json = typeof profile.patch === 'string' ? profile.patch : JSON.stringify(profile.patch);
    assert.equal(GOAL_CHECK_PLUGIN.endsWith('strata-goal-check.mjs'), true);
    assert.match(json, /strata-goal-check/);
    assert.ok(json.includes(file.replace(/\\/g, '\\\\')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
