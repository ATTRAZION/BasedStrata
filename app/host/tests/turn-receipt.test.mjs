import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { turnReceipt, writeTurnReceipt } from '../server/agent/turn-receipt.mjs';

test('turn receipt is stable, bounded and hashed', () => {
  const receipt = turnReceipt({ chatId: 'chat/1', requestId: 'req:2', workspacePath: 'D:/work', model: 'Qwen4', contextMax: 1048576, failure: null, deliverables: [{ path: 'a.ts', name: 'a.ts', kind: 'code', status: 'changed', added: 2, removed: 1, size: 30 }] });
  assert.equal(receipt.schema, 'basedstrata.turn-receipt/1');
  assert.equal(receipt.status, 'completed');
  assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
  assert.equal(receipt.deliverables[0].added, 2);
});

test('receipt writer uses safe filenames and writes JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'basedstrata-receipt-'));
  try {
    const receipt = turnReceipt({ chatId: 'chat/1', requestId: 'req:2' });
    const path = writeTurnReceipt(dir, receipt);
    assert.match(path, /chat_1--req_2\.json$/);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).sha256, receipt.sha256);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
