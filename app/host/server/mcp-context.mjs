/** Context-safe MCP resource/prompt normalization. External MCP clients may return large or malformed payloads.
 * This module keeps only bounded text and provenance. It does not auto-inject content into prompts.
 */
export const MCP_CONTEXT_LIMITS = Object.freeze({ itemChars: 12_000, totalChars: 48_000, items: 32 });
const clip = (value, max) => String(value ?? '').slice(0, max);
const textOf = item => typeof item === 'string' ? item : item && typeof item.text === 'string' ? item.text : item && typeof item.content === 'string' ? item.content : '';

export function normalizeMcpResources(raw, limits = MCP_CONTEXT_LIMITS) {
  const list = Array.isArray(raw?.resources) ? raw.resources : Array.isArray(raw) ? raw : [];
  let total = 0;
  return list.slice(0, Math.max(0, limits.items)).flatMap((item, index) => {
    const text = clip(textOf(item), limits.itemChars);
    if (!text) return [];
    const room = Math.max(0, limits.totalChars - total);
    const bounded = text.slice(0, room);
    total += bounded.length;
    return bounded ? [{ id: String(item?.uri ?? item?.id ?? `resource-${index + 1}`).slice(0, 300), title: clip(item?.name ?? item?.title ?? item?.uri ?? `Resource ${index + 1}`, 200), text: bounded, truncated: bounded.length < text.length, source: 'mcp-resource' }] : [];
  });
}

export function normalizeMcpPrompts(raw, limits = MCP_CONTEXT_LIMITS) {
  const list = Array.isArray(raw?.prompts) ? raw.prompts : Array.isArray(raw) ? raw : [];
  return list.slice(0, Math.max(0, limits.items)).flatMap((item, index) => {
    const description = clip(item?.description ?? item?.name ?? `Prompt ${index + 1}`, 300);
    const text = clip(textOf(item?.text ?? item?.content ?? item?.messages?.[0]?.content), limits.itemChars);
    return text ? [{ id: String(item?.name ?? item?.id ?? `prompt-${index + 1}`).slice(0, 200), description, text, source: 'mcp-prompt' }] : [];
  });
}

export function mcpContextBudget(resources, prompts, maxChars = MCP_CONTEXT_LIMITS.totalChars) {
  const all = [...(Array.isArray(resources) ? resources : []), ...(Array.isArray(prompts) ? prompts : [])];
  const total = all.reduce((sum, item) => sum + String(item?.text ?? '').length, 0);
  return { items: all.length, chars: total, maxChars: Math.max(0, Number(maxChars) || MCP_CONTEXT_LIMITS.totalChars), over: total > maxChars, remaining: Math.max(0, maxChars - total) };
}
