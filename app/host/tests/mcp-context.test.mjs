import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpContextBudget, normalizeMcpPrompts, normalizeMcpResources } from '../server/mcp-context.mjs';

test('MCP resources are bounded and keep provenance', () => {
  const resources = normalizeMcpResources({ resources: [{ uri: 'file://a', name: 'A', text: 'x'.repeat(20) }, { uri: 'file://b', text: 'y'.repeat(20) }] }, { items: 10, itemChars: 10, totalChars: 15 });
  assert.equal(resources.length, 2);
  assert.equal(resources[0].text.length, 10);
  assert.equal(resources[1].text.length, 5);
  assert.equal(resources[0].source, 'mcp-resource');
  assert.equal(resources[1].truncated, true);
});

test('MCP prompts normalize message text and budget', () => {
  const prompts = normalizeMcpPrompts({ prompts: [{ name: 'docs', description: 'Use docs', messages: [{ content: 'Answer with citations.' }] }] });
  assert.deepEqual(prompts[0], { id: 'docs', description: 'Use docs', text: 'Answer with citations.', source: 'mcp-prompt' });
  assert.deepEqual(mcpContextBudget(prompts, [], 10), { items: 1, chars: 22, maxChars: 10, over: true, remaining: 0 });
});
