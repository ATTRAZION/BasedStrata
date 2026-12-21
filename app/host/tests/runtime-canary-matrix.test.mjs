import test from 'node:test';
import assert from 'node:assert/strict';
import { canaryMatrix, evaluateCanaryMatrix } from '../server/runtime-canary-matrix.mjs';

test('Qwen4 Basalt canary adds route-specific checks', () => {
  const matrix = canaryMatrix('basalt', { localQwen4: true });
  assert.equal(matrix.modelRoute, 'local-qwen4');
  assert.ok(matrix.checks.includes('qwen4-efforts'));
  assert.ok(matrix.checks.includes('cancel'));
});

test('Harness matrix covers protocol and preset drift', () => {
  const matrix = canaryMatrix('harness');
  for (const check of ['session-create', 'follow-stream', 'approval-request', 'mcp-reconnect', 'preset-drift']) assert.ok(matrix.checks.includes(check));
});

test('canary evaluation fails closed', () => {
  const matrix = canaryMatrix('strata');
  const result = evaluateCanaryMatrix(matrix, Object.fromEntries(matrix.checks.map(check => [check, true])));
  assert.equal(result.accepted, true);
  const failed = evaluateCanaryMatrix(matrix, { health: true });
  assert.equal(failed.accepted, false);
  assert.ok(failed.failed.length > 0);
});
