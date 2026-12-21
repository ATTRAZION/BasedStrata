import test from 'node:test';
import assert from 'node:assert/strict';
import { isLocalQwen4Route, qwen4RequestEffort, qwen4RouteCapabilities } from '../server/qwen4-capabilities.mjs';

test('local Qwen4 route is recognized and gets explicit effort contract', () => {
  const route = { modelId: 'Qwen4-35B-A3B', arch: 'qwen4exp_q4_lite', build: 'Compact', backend: 'cuda', contextWindow: 786432, vision: true };
  const caps = qwen4RouteCapabilities(route, { vision: true, tools: true, jsonSchema: true, cancellation: true, maxContext: 786432 });
  assert.equal(isLocalQwen4Route(route), true);
  assert.deepEqual(caps.reasoningEfforts, ['off', 'low', 'high', 'xhigh']);
  assert.equal(caps.defaultEffort, 'high');
  assert.equal(caps.contextMax, 786432);
  assert.equal(caps.vision, true);
  assert.equal(caps.mtp, true);
  assert.equal(caps.loop, true);
  assert.deepEqual(qwen4RequestEffort('medium'), { enableThinking: true, reasoningEffort: 'high' });
});

test('Qwen4 gating does not claim vision or parallel when route/backend forbids them', () => {
  const caps = qwen4RouteCapabilities({ id: 'qwen4-35b-a3b', build: 'Compact', backend: 'metal', vision: true }, { vision: false, parallel: false });
  assert.equal(caps.vision, false);
  assert.equal(caps.parallel, false);
  assert.deepEqual(qwen4RequestEffort('off'), { enableThinking: false, reasoningEffort: null });
});

test('non-Qwen route has no Qwen4 contract', () => {
  assert.equal(qwen4RouteCapabilities({ modelId: 'Qwen3.8', arch: 'qwen3' }, {}), null);
});
