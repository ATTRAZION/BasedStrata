import test from 'node:test';
import assert from 'node:assert/strict';
import { chatTimeline, referenceFromSession, searchChatSessions } from '../server/chat-search.mjs';

const sessions = {
  list: () => ({ chats: [{ id: 'a', title: 'Parser work', updatedAt: '2026-12-21' }, { id: 'b', title: 'Other', updatedAt: '2026-12-20' }] }),
  async read(id) { return JSON.stringify({ session: id === 'a' ? { id: 'a', title: 'Parser work', updatedAt: '2026-12-21', messages: [{ id: 'u', role: 'user', at: '2026-12-21', content: 'Review parser boundary checks' }, { id: 'r', role: 'assistant', at: '2026-12-21', content: 'Changed parser.ts', deliverables: [{ path: 'parser.ts' }], review: { status: 'completed', summary: 'No material findings.' }, tools: [{ name: 'edit' }] }] } : { id: 'b', title: 'Other', messages: [{ id: 'x', role: 'user', content: 'Unrelated' }] } }); },
};

test('search finds chats and returns bounded matching snippets', async () => {
  const rows = await searchChatSessions({ store: sessions, query: 'parser boundary' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'a');
  assert.equal(rows[0].messageId, 'u');
  assert.match(rows[0].snippet, /Review parser/);
});

test('timeline preserves messages, deliverables, review and tools', () => {
  const session = { id: 'a', title: 'Parser', messages: [{ id: 'r', role: 'assistant', at: 'now', content: 'done', deliverables: [{ path: 'a.ts' }], review: { status: 'completed', summary: 'clean' }, tools: [{ name: 'edit' }] }] };
  assert.deepEqual(chatTimeline(session), [{ at: 'now', kind: 'assistant-message', messageId: 'r', text: 'done', files: ['a.ts'], review: { status: 'completed', summary: 'clean' }, tools: ['edit'] }]);
});

test('reference is explicit and bounded', () => {
  const ref = referenceFromSession({ id: 'a', title: 'Parser', messages: [{ id: 'm', role: 'assistant', at: 'now', content: 'important result' }] }, 'm');
  assert.equal(ref.source, 'chat:a#m');
  assert.equal(ref.text, 'important result');
  assert.equal(referenceFromSession({ messages: [] }, 'missing'), null);
});
