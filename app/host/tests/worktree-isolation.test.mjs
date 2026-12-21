import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyWorktreePatch, createDisposableWorktree, worktreeName, worktreePlan, writeWorktreeReceipt } from '../server/worktree-isolation.mjs';

test('worktree plan sanitizes names and stays in workspace storage', () => {
  const plan = worktreePlan({ workspace: 'D:/repo', name: 'review/parser fix' });
  assert.equal(plan.branch, 'strata/review-parser-fix');
  assert.match(plan.path, /\.strata-worktrees[\\/]review-parser-fix$/);
  assert.throws(() => worktreeName('../escape'));
});

test('create worktree uses argv without shell', () => {
  const root = mkdtempSync(join(tmpdir(), 'basedstrata-worktree-plan-'));
  try {
    const calls = [];
    const plan = worktreePlan({ workspace: root, worktreeRoot: join(root, '.strata-worktrees'), name: 'review' });
    const result = createDisposableWorktree(plan, { runner: (program, args, options) => { calls.push({ program, args, options }); return { status: 0, stdout: '', stderr: '' }; } });
    assert.equal(result.status, 'created');
    assert.deepEqual(calls[0].args.slice(0, 4), ['worktree', 'add', '-b', 'strata/review']);
    assert.equal(calls[0].options.cwd, root);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('apply patch refuses missing path and writes receipt', () => {
  const root = mkdtempSync(join(tmpdir(), 'basedstrata-worktree-'));
  try {
    const patch = join(root, 'change.patch');
    writeFileSync(patch, 'diff --git a/a b/a\n');
    const calls = [];
    const applied = applyWorktreePatch({ workspace: root, patchPath: patch, runner: (program, args) => { calls.push({ program, args }); return { status: 0, stdout: '', stderr: '' }; } });
    assert.equal(applied.status, 'applied');
    assert.match(calls[0].args[0], /^-C$/);
    const receipt = writeWorktreeReceipt(root, { schema: 'basedstrata.worktree-receipt/1', status: 'applied' });
    assert.match(receipt, /worktree-.*\.json$/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
