/** Bounded, read-only post-run review on the same Harness runtime and model.
 * The reviewer receives changed paths and the goal. It cannot write because its session is put into
 * the host's read-only permission preset before the prompt is sent.
 */
import { randomUUID } from 'node:crypto';

export const AUTO_REVIEW_MAX_FILES = 32;
export const AUTO_REVIEW_MAX_PROMPT = 12_000;
export const AUTO_REVIEW_TIMEOUT_MS = 60_000;

const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const deferred = () => { let resolve; let reject; const promise = new Promise((r, j) => { resolve = r; reject = j; }); return { promise, resolve, reject }; };

export function reviewFiles(deliverables, max = AUTO_REVIEW_MAX_FILES) {
  const seen = new Set();
  return (Array.isArray(deliverables) ? deliverables : [])
    .filter(file => file && ['changed', 'created', 'new'].includes(String(file.status ?? 'changed')))
    .map(file => ({ path: clip(file.path, 500), added: Number(file.added) || 0, removed: Number(file.removed) || 0, kind: clip(file.kind, 40) }))
    .filter(file => file.path && !seen.has(file.path) && seen.add(file.path))
    .slice(0, Math.max(0, max));
}

export function shouldAutoReview({ enabled = true, mode = 'manual', stopping = false, failure = null, deliverables = [] } = {}) {
  return enabled && !stopping && !failure && mode !== 'plan' && reviewFiles(deliverables).length > 0;
}

export function buildReviewPrompt({ goal = '', workspacePath = '', files = [] } = {}) {
  const rows = reviewFiles(files).map(file => `- ${file.path} (+${file.added}/-${file.removed})`).join('\n');
  const prompt = [
    'Perform a read-only code review of the files changed by the preceding assistant turn.',
    'Do not edit, write, delete, run commands, install packages, or ask for approval.',
    'Read only the listed files and nearby code when needed. Report concrete findings in severity order.',
    'For each finding include severity, file, line if known, problem, and a short fix suggestion.',
    'If there are no findings, say exactly: No material findings.',
    `Workspace: ${clip(workspacePath, 500) || '(current workspace)'}`,
    `Goal: ${clip(goal, 1200) || '(not supplied)'}`,
    `Changed files:\n${rows || '- none'}`,
  ].join('\n\n');
  return prompt.slice(0, AUTO_REVIEW_MAX_PROMPT);
}

function textFromItem(item) {
  if (item?.type === 'assistant-stream') return String(item.frame?.text ?? item.frame?.content ?? '');
  if (item?.type === 'event' && item.event?.type === 'assistant-stream') return String(item.event.data?.text ?? item.event.data?.content ?? '');
  return '';
}

export function reviewCard(result, files = []) {
  const text = clip(result?.text, 20_000);
  return {
    status: result?.status === 'completed' ? 'completed' : result?.status === 'timed-out' ? 'timed-out' : 'failed',
    summary: text || (result?.status === 'timed-out' ? 'Review timed out before returning findings.' : 'Review did not return findings.'),
    files: reviewFiles(files).map(file => file.path),
    durationMs: Number.isFinite(result?.durationMs) ? result.durationMs : null,
  };
}

export async function runAutoReview({ runtime, cwd, provider, model, reasoningEffort = null, goal = '', files = [], timeoutMs = AUTO_REVIEW_TIMEOUT_MS, signal } = {}) {
  if (!runtime?.gw || !cwd || !provider || !model) throw new Error('Auto-review needs a runtime, workspace, provider and model.');
  const selected = reviewFiles(files);
  if (!selected.length) return { status: 'skipped', text: '', durationMs: 0, files: [] };
  const started = Date.now();
  const limit = Math.max(5_000, Math.min(Number(timeoutMs) || AUTO_REVIEW_TIMEOUT_MS, AUTO_REVIEW_TIMEOUT_MS));
  const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(limit)]) : AbortSignal.timeout(limit);
  let sessionId = null, stream = null;
  const ended = deferred();
  let text = '';
  try {
    const created = await runtime.gw.rpc('session/create', { request: { cwd } }, { signal: stop });
    sessionId = created?.sessionId;
    if (!sessionId) throw new Error('The review session was not created.');
    await runtime.gw.rpc('session/selectModel', { request: { sessionId, provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) } }, { signal: stop });
    const permission = await runtime.gw.rpc('commands/execute', { agentId: sessionId, line: '/permission strata-plan', submittedAttachments: [] }, { signal: stop });
    if (permission?.result?.kind && permission.result.kind !== 'success') throw new Error('The review session did not enter read-only mode.');
    const projection = await runtime.gw.rpc('session/projections', { request: { sessionId, keys: ['permissions'] } }, { signal: stop });
    const currentPermission = projection?.values?.permissions?.currentValue;
    if (currentPermission !== 'strata-plan') throw new Error('The review session did not confirm read-only mode.');
    stream = runtime.gw.openStream('session/follow', { request: { address: { kind: 'session', sessionId }, assistantStream: true } }, {
      onItem(item) {
        const part = textFromItem(item);
        if (part) text += part;
        if (item?.type === 'event' && item.event?.type === 'turn/end') ended.resolve();
      },
      onEnd() { ended.resolve(); },
      onError(error) { ended.reject(error); },
    });
    await runtime.gw.rpc('session/prompt', { request: { requestId: `review-${randomUUID()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: buildReviewPrompt({ goal, workspacePath: cwd, files: selected }) }] } }, { signal: stop });
    await Promise.race([ended.promise, new Promise((_, reject) => stop.addEventListener('abort', () => reject(Object.assign(new Error('Auto-review timed out.'), { code: 'AUTO_REVIEW_TIMEOUT' })), { once: true }))]);
    return { status: 'completed', text, durationMs: Date.now() - started, files: selected };
  } catch (error) {
    return { status: error?.code === 'AUTO_REVIEW_TIMEOUT' || stop.aborted ? 'timed-out' : 'failed', text, error: String(error?.message ?? error), durationMs: Date.now() - started, files: selected };
  } finally {
    try { stream?.close?.(); } catch { /* best effort */ }
    if (sessionId) void runtime.gw.rpc('session/cancel', { request: { sessionId } }).catch(() => {});
  }
}
