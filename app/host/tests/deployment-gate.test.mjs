import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { canaryDecision, rollbackPlan, writeCanaryReceipt } from '../server/deployment-gate.mjs';

test('canary gate accepts only all required checks', () => {
  const receipt = { checks: { health: true, models: true, chat: true }, capabilities: { maxContext: 131072 } };
  assert.equal(canaryDecision(receipt).accepted, true);
  assert.equal(canaryDecision({ checks: { health: true, models: true, chat: false } }).accepted, false);
  assert.equal(canaryDecision(receipt, { baseline: { capabilities: { maxContext: 65536 } } }).accepted, false);
});

test('rollback plan rejects traversal and records safe file list', () => {
  const plan = rollbackPlan({ currentDir: 'D:/current', backupDir: 'D:/backup', files: ['host/index.mjs', 'harness/package.json'] });
  assert.equal(plan.files.length, 2);
  assert.throws(() => rollbackPlan({ currentDir: 'D:/current', backupDir: 'D:/backup', files: ['../secret'] }));
});

test('canary receipt gets a content hash', () => {
  const root = mkdtempSync(join(tmpdir(), 'basedstrata-canary-'));
  try { const out = writeCanaryReceipt(root, { schema: 'test', ok: true }); assert.match(out.path, /canary-\d+\.json$/); assert.match(out.sha256, /^[a-f0-9]{64}$/); } finally { rmSync(root, { recursive: true, force: true }); }
});
