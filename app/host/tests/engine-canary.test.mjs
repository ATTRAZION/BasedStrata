import test from 'node:test';
import assert from 'node:assert/strict';
import { probeEngine } from '../server/engine-canary.mjs';

test('engine canary reads endpoints and emits capability receipt', async () => {
  const calls = [];
  const fake = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/health')) return { ok: true, status: 200, json: async () => ({ service: 'basalt', version: '0.10.0', max_context: 131072, loaded: false }) };
    if (url.endsWith('/v1/models')) return { ok: true, status: 200, json: async () => ({ data: [{ id: 'Qwen4', context_length: 131072, capabilities: ['text', 'vision', 'tools'] }] }) };
    if (url.endsWith('/metrics')) return { ok: true, status: 200, json: async () => ({ engine: { fit_max_tokens: true } }) };
    throw new Error(url);
  };
  const receipt = await probeEngine({ origin: 'http://127.0.0.1:18888/', apiKey: 'secret', fetcher: fake });
  assert.equal(receipt.schema, 'basedstrata.engine-canary/1');
  assert.equal(receipt.capabilities.vision, true);
  assert.equal(receipt.capabilities.fitMaxTokens, true);
  assert.equal(receipt.checks.chat, false);
  assert.deepEqual(calls.map(c => new URL(c.url).pathname), ['/health', '/v1/models', '/metrics']);
  assert.match(calls[0].options.headers.authorization, /^Bearer /);
});
