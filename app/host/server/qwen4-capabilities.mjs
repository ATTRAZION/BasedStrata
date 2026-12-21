/** Qwen4-specific route contract layered on top of observed engine capabilities.
 * This is the single place where UI/request code can ask what a local Qwen4 route may expose.
 */
import { QWEN4_DEFAULT_EFFORT, QWEN4_EFFORTS, qwen4EffortWord, qwen4LoopReady, qwen4MtpReady } from './qwen4.mjs';

const text = value => String(value ?? '').toLowerCase();
export const isLocalQwen4Route = route => !!route && (text(route.arch) === 'qwen4exp_q4_lite' || /^qwen4-35b-a3b/i.test(String(route.modelId ?? route.model ?? route.id ?? '')));

export function qwen4RouteCapabilities(route = {}, observed = {}) {
  const local = isLocalQwen4Route(route);
  if (!local) return null;
  const build = route.build ?? route.qwen4Build ?? 'Compact';
  const backend = text(route.backend ?? route.engineBackend ?? 'cuda');
  const vision = route.vision === true && observed.vision !== false;
  const mtp = qwen4MtpReady(build, undefined, backend);
  const loop = qwen4LoopReady(build, backend);
  const efforts = QWEN4_EFFORTS.map(level => level.id);
  return Object.freeze({
    family: 'qwen4-35b-a3b',
    local: true,
    build: String(build),
    backend,
    contextMax: Number.isFinite(Number(route.contextWindow ?? observed.maxContext)) ? Number(route.contextWindow ?? observed.maxContext) : null,
    vision,
    reasoning: true,
    reasoningEfforts: efforts,
    defaultEffort: QWEN4_DEFAULT_EFFORT,
    mtp,
    loop,
    parallel: backend !== 'metal' && observed.parallel !== false,
    tools: observed.tools !== false,
    jsonSchema: observed.jsonSchema === true,
    cancellation: observed.cancellation === true,
  });
}

export function qwen4RequestEffort(value) {
  const effort = qwen4EffortWord(value);
  return effort === 'off' ? { enableThinking: false, reasoningEffort: null } : { enableThinking: true, reasoningEffort: effort };
}
