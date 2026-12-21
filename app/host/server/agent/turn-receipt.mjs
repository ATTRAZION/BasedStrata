/** Machine-readable evidence for handing a completed turn to another chat or agent. */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const safe = value => value === undefined ? null : value;
export function turnReceipt({ chatId, requestId, workspacePath, model, contextMax, engine = null, startedAt, finishedAt, failure = null, stopping = false, deliverables = [], tests = [], review = null } = {}) {
  const receipt = {
    schema: 'basedstrata.turn-receipt/1',
    chatId: safe(chatId), requestId: safe(requestId), workspacePath: safe(workspacePath),
    startedAt: safe(startedAt), finishedAt: safe(finishedAt ?? new Date().toISOString()),
    model: safe(model), contextMax: safe(contextMax), engine: engine ? { version: safe(engine.version), outputTps: safe(engine.outputTps), promptTps: safe(engine.promptTps) } : null,
    status: failure ? 'failed' : stopping ? 'stopped' : 'completed', failure: safe(failure),
    deliverables: (Array.isArray(deliverables) ? deliverables : []).map(d => ({ path: safe(d.path), name: safe(d.name), kind: safe(d.kind), status: safe(d.status), added: safe(d.added), removed: safe(d.removed), size: safe(d.size) })),
    tests: (Array.isArray(tests) ? tests : []).map(t => ({ command: safe(t.command), exitCode: safe(t.exitCode), durationMs: safe(t.durationMs) })),
    review: review && typeof review === 'object' ? { status: safe(review.status), summary: safe(String(review.summary ?? '').slice(0, 20_000)), files: Array.isArray(review.files) ? review.files.slice(0, 32).map(file => String(file).slice(0, 500)) : [], durationMs: safe(review.durationMs) } : null,
  };
  const digest = createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
  return Object.freeze({ ...receipt, sha256: digest });
}

export function writeTurnReceipt(root, receipt) {
  if (!root) throw new Error('receipt root is required');
  const dir = resolve(root);
  mkdirSync(dir, { recursive: true });
  const filename = `${String(receipt.chatId ?? 'chat').replace(/[^a-zA-Z0-9_.-]/g, '_')}--${String(receipt.requestId ?? Date.now()).replace(/[^a-zA-Z0-9_.-]/g, '_')}.json`;
  const path = join(dir, filename);
  writeFileSync(path, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  return path;
}
