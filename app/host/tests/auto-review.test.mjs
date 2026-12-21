import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReviewPrompt, reviewCard, reviewFiles, runAutoReview, shouldAutoReview } from '../server/agent/auto-review.mjs';

test('review eligibility is bounded and skips plan/failure/stopping turns', () => {
  const files = [{ path: 'src/a.ts', status: 'changed', added: 4, removed: 2 }, { path: 'src/a.ts', status: 'changed' }, { path: 'image.png', status: 'other' }];
  assert.deepEqual(reviewFiles(files), [{ path: 'src/a.ts', added: 4, removed: 2, kind: '' }]);
  assert.equal(shouldAutoReview({ deliverables: files }), true);
  assert.equal(shouldAutoReview({ mode: 'plan', deliverables: files }), false);
  assert.equal(shouldAutoReview({ stopping: true, deliverables: files }), false);
  assert.equal(shouldAutoReview({ failure: 'failed', deliverables: files }), false);
});

test('review prompt names files and forbids writes', () => {
  const prompt = buildReviewPrompt({ goal: 'Fix the parser', workspacePath: 'D:/work', files: [{ path: 'src/a.ts', added: 2, removed: 1, status: 'changed' }] });
  assert.match(prompt, /read-only code review/);
  assert.match(prompt, /Do not edit/);
  assert.match(prompt, /src\/a\.ts/);
  assert.match(prompt, /Fix the parser/);
  assert.ok(prompt.length <= 12000);
});

test('review card normalizes result for the UI', () => {
  const card = reviewCard({ status: 'completed', text: 'No material findings.', durationMs: 42 }, [{ path: 'a.ts', status: 'changed' }]);
  assert.deepEqual(card, { status: 'completed', summary: 'No material findings.', files: ['a.ts'], durationMs: 42 });
});

test('auto-review uses a separate session, plan permission and same model', async () => {
  const calls = [];
  const items = [];
  const runtime = { gw: {
    async rpc(method, payload) {
      calls.push({ method, payload });
      if (method === 'session/create') return { sessionId: 'review-session' };
      if (method === 'session/projections') return { values: { permissions: { currentValue: 'strata-plan' } } };
      if (method === 'session/prompt') { queueMicrotask(() => { items.stream?.({ type: 'assistant-stream', frame: { text: 'No material findings.' } }); items.stream?.({ type: 'event', event: { type: 'turn/end' } }); }); }
      return { result: { kind: 'success' } };
    },
    openStream(method, payload, handlers) { items.stream = handlers.onItem; return { close() { calls.push({ method: 'stream-close' }); } }; },
  } };
  const result = await runAutoReview({ runtime, cwd: 'D:/work', provider: 'strata', model: 'qwen4', files: [{ path: 'a.ts', status: 'changed' }], timeoutMs: 5000 });
  assert.equal(result.status, 'completed');
  assert.match(result.text, /No material findings/);
  assert.equal(calls.find(c => c.method === 'session/selectModel').payload.request.model, 'qwen4');
  assert.equal(calls.find(c => c.method === 'commands/execute').payload.line, '/permission strata-plan');
});
