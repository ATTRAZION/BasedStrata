/** Local chat search, timeline and bounded references. No model or network is involved. */
const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const termsOf = query => [...new Set((String(query ?? '').toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? []).slice(0, 24))];

function sessionMessages(session) { return Array.isArray(session?.messages) ? session.messages : []; }
function score(text, terms) { const value = String(text ?? '').toLowerCase(); return terms.reduce((n, term) => n + (value.includes(term) ? 1 : 0), 0); }

export async function searchChatSessions({ store, query, limit = 30 } = {}) {
  const terms = termsOf(query);
  if (!store || !terms.length) return [];
  const entries = store.list()?.chats ?? [];
  const rows = [];
  for (const entry of entries.slice(0, 500)) {
    let session;
    try { const raw = await store.read(entry.id); session = raw ? JSON.parse(raw).session : null; } catch { continue; }
    const messages = sessionMessages(session);
    let best = 0, hit = null;
    for (const message of messages) {
      const current = score(`${message?.content ?? ''} ${message?.title ?? ''}`, terms);
      if (current > best) { best = current; hit = message; }
    }
    const titleScore = score(session?.title, terms);
    if (!best && !titleScore) continue;
    rows.push({ id: session?.id ?? entry.id, title: clip(session?.title || entry.title || 'Untitled chat', 200), score: best + titleScore, updatedAt: session?.updatedAt ?? entry.updatedAt ?? null, messageId: hit?.id ?? null, role: hit?.role ?? null, snippet: clip(hit?.content ?? session?.title ?? '', 280) });
  }
  return rows.sort((a, b) => b.score - a.score || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))).slice(0, Math.max(1, Math.min(100, Number(limit) || 30)));
}

export function chatTimeline(session, { limit = 200 } = {}) {
  const rows = [];
  for (const message of sessionMessages(session).slice(-Math.max(1, Math.min(1000, Number(limit) || 200)))) {
    rows.push({ at: message?.at ?? null, kind: message?.role === 'user' ? 'user-message' : 'assistant-message', messageId: message?.id ?? null, text: clip(message?.content, 400), files: Array.isArray(message?.deliverables) ? message.deliverables.slice(0, 32).map(file => clip(file?.path, 500)).filter(Boolean) : [], review: message?.review ? { status: message.review.status, summary: clip(message.review.summary, 500) } : null, tools: Array.isArray(message?.tools) ? message.tools.slice(0, 32).map(tool => clip(tool?.name, 120)).filter(Boolean) : [] });
  }
  return rows;
}

export function referenceFromSession(session, messageId, { maxChars = 8_000 } = {}) {
  const message = sessionMessages(session).find(item => item?.id === messageId);
  if (!message) return null;
  const text = clip(message.content, Math.max(200, Math.min(32_000, Number(maxChars) || 8_000)));
  return { messageId, role: message.role === 'user' ? 'user' : 'assistant', at: message.at ?? null, title: clip(session?.title, 200), text, source: `chat:${session?.id ?? 'unknown'}#${messageId}` };
}
