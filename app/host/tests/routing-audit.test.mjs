import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRoutingAudit } from '../server/routing-audit.mjs';

test('routing audit exposes routes and redacts credentials', () => {
  const audit = buildRoutingAudit({
    backend: { kind: 'openai-compatible', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:4b'] },
    providers: { connections: [{ id: 'codex', name: 'CodexSale', baseUrl: 'https://codex.sale/v1', protocol: 'openai-responses', apiKey: 'secret', apiKeySet: true, models: [{ id: 'gpt-6.3-astra', contextMax: 512000 }] }] },
    agent: { state: 'ready', harness: { version: '0.2.1-alpha.3' }, routes: [{ kind: 'api', modelId: 'gpt-6.3-astra', contextWindow: 512000 }], activeTurns: 1 },
    basalt: { configured: true, running: false, loaded: false, model: { id: 'Qwen4-35B-A3B' }, settings: { context: 786432 } },
  });
  assert.equal(audit.ordinaryInference.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(audit.agent.routes[0].modelId, 'gpt-6.3-astra');
  assert.equal(audit.managedBasalt.model, 'Qwen4-35B-A3B');
  assert.equal(JSON.stringify(audit).includes('secret'), false);
});
