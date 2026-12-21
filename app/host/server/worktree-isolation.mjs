/** Disposable git worktree operations. Creation is explicit and detached from the current dirty workspace.
 * No function here runs unless the caller opts in. Commands use argv arrays and never a shell.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const NAME = /^[a-z0-9][a-z0-9._/-]{0,70}$/i;
const safe = value => String(value ?? '').trim();
export const worktreeName = value => {
  const raw = safe(value);
  if (raw.includes('..')) throw new Error('Choose a simple worktree name.');
  const name = raw.replace(/[\\/]+/g, '-').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
  if (!name || !NAME.test(name) || name.includes('..')) throw new Error('Choose a simple worktree name.');
  return name;
};

export function worktreePlan({ workspace, worktreeRoot, baseRef = 'HEAD', name = `review-${Date.now()}` } = {}) {
  const root = resolve(workspace ?? ''), folder = resolve(worktreeRoot ?? join(root, '.strata-worktrees')), branch = `strata/${worktreeName(name)}`;
  if (!root || root === folder || folder.startsWith(root + '\\') === false && folder.startsWith(root + '/') === false) throw new Error('Worktree storage must be inside or beside the workspace.');
  return { schema: 'basedstrata.worktree-plan/1', workspace: root, worktreeRoot: folder, path: join(folder, worktreeName(name)), baseRef: safe(baseRef) || 'HEAD', branch };
}

function runGit(args, cwd, runner = spawnSync) {
  const result = runner('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result?.status !== 0) throw new Error(String(result?.stderr ?? 'git command failed').trim() || 'git command failed');
  return String(result?.stdout ?? '').trim();
}

export function createDisposableWorktree(plan, { runner = spawnSync } = {}) {
  const path = resolve(plan.path);
  mkdirSync(plan.worktreeRoot, { recursive: true });
  if (existsSync(path)) throw new Error('That disposable worktree already exists.');
  runGit(['worktree', 'add', '-b', plan.branch, path, plan.baseRef], plan.workspace, runner);
  return { ...plan, createdAt: new Date().toISOString(), status: 'created' };
}

export function writeWorktreeReceipt(root, receipt) {
  const dir = resolve(root);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `worktree-${randomUUID()}.json`);
  writeFileSync(path, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  return path;
}

export function applyWorktreePatch({ workspace, patchPath, runner = spawnSync } = {}) {
  const root = resolve(workspace ?? '');
  const patch = resolve(patchPath ?? '');
  if (!existsSync(patch)) throw new Error('The worktree patch is missing.');
  runGit(['-C', root, 'apply', '--3way', '--index', patch], root, runner);
  return { workspace: root, patch, status: 'applied', appliedAt: new Date().toISOString() };
}
