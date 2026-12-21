/** Deployment gate for engine/Harness candidates. It only decides and records. Actual replacement stays an explicit caller action. */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function canaryDecision(receipt, { required = ['health', 'models', 'chat'], baseline = null } = {}) {
  const checks = receipt?.checks && typeof receipt.checks === 'object' ? receipt.checks : {};
  const missing = required.filter(key => checks[key] !== true);
  const contextChanged = baseline && receipt?.capabilities?.maxContext !== baseline?.capabilities?.maxContext;
  return { accepted: missing.length === 0 && !contextChanged, missing, contextChanged: !!contextChanged, reason: missing.length ? `Required canary checks failed: ${missing.join(', ')}.` : contextChanged ? 'Candidate context differs from the baseline.' : 'Candidate passed required canary checks.' };
}

export function rollbackPlan({ currentDir, backupDir, files = [] } = {}) {
  const current = resolve(currentDir ?? ''), backup = resolve(backupDir ?? '');
  const list = (Array.isArray(files) ? files : []).map(file => String(file ?? '').replace(/\\/g, '/')).filter(file => file && !file.includes('..') && !file.startsWith('/'));
  if (!current || !backup || !list.length) throw new Error('Rollback needs current and backup folders plus files.');
  return Object.freeze({ schema: 'basedstrata.rollback-plan/1', currentDir: current, backupDir: backup, files: list, createdAt: new Date().toISOString() });
}

export function writeCanaryReceipt(root, receipt) {
  const dir = resolve(root);
  mkdirSync(dir, { recursive: true });
  const body = JSON.stringify(receipt, null, 2) + '\n';
  const digest = createHash('sha256').update(body).digest('hex');
  const path = join(dir, `canary-${Date.now()}.json`);
  writeFileSync(path, body, 'utf8');
  return { path, sha256: digest };
}
