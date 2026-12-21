import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilityDiff, engineCapabilities } from '../server/engine-capabilities.mjs';

test('normalizes Basalt observed fields into stable capabilities', () => {
  const caps = engineCapabilities({
    health: { version: '0.10.0', max_context: 1048576, vision: true },
    models: { data: [{ id: 'Qwen4', context_length: 1048576, capabilities: ['text', 'vision', 'tools'], reasoning: { supported_efforts: ['low', 'high', 'xhigh'] } }] },
    metrics: { engine: { fit_max_tokens: true, elastic_kv: true }, conversation_cache: { disk_on: true }, image_prefix_reuse: true },
  });
  assert.equal(caps.version, '0.10.0');
  assert.equal(caps.vision, true);
  assert.equal(caps.tools, true);
  assert.equal(caps.jsonSchema, false);
  assert.equal(caps.xhigh, true);
  assert.equal(caps.fitMaxTokens, true);
  assert.equal(caps.conversationCacheDisk, true);
  assert.equal(caps.liveContextResize, true);
  assert.equal(caps.imagePrefixReuse, true);
  assert.equal(caps.maxContext, 1048576);
});

test('capability diff reports only changed features', () => {
  const before = engineCapabilities({ models: [{ id: 'a', capabilities: ['text'] }] });
  const after = engineCapabilities({ models: [{ id: 'a', capabilities: ['text', 'vision'], reasoning: { supported_efforts: ['xhigh'] } }] });
  assert.deepEqual(capabilityDiff(before, after), [
    { key: 'vision', before: false, after: true },
    { key: 'reasoning', before: false, after: true },
    { key: 'xhigh', before: false, after: true },
  ]);
});
