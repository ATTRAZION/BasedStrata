/** Static canary matrices for candidate upgrades. They describe checks only and never start a model. */
export const CANARY_COMPONENTS = Object.freeze(['strata', 'basalt', 'harness']);
const STRATA = Object.freeze(['health', 'models', 'streamed-chat', 'cancel-prefill', 'nan-logit-guard']);
const BASALT = Object.freeze(['health', 'models', 'metrics', 'thinking-stream', 'mcp-schema', 'session-pinning', 'cancel', 'disconnect', 'image', 'fit-max-tokens']);
const HARNESS = Object.freeze(['session-create', 'select-model', 'permission-plan', 'prompt', 'follow-stream', 'approval-request', 'cancel', 'child-session', 'compact', 'mcp-reconnect', 'preset-drift']);

export function canaryMatrix(component, { localQwen4 = false } = {}) {
  const key = String(component ?? '').toLowerCase();
  if (!CANARY_COMPONENTS.includes(key)) throw new Error(`Unknown canary component: ${component}`);
  const checks = key === 'strata' ? STRATA : key === 'basalt' ? BASALT : HARNESS;
  return Object.freeze({ schema: 'basedstrata.canary-matrix/1', component: key, modelRoute: localQwen4 ? 'local-qwen4' : null, checks: [...checks, ...(localQwen4 && key === 'basalt' ? ['qwen4-efforts', 'qwen4-context', 'qwen4-vision-gate'] : [])] });
}

export function evaluateCanaryMatrix(matrix, results = {}) {
  const checks = Array.isArray(matrix?.checks) ? matrix.checks : [];
  const failed = checks.filter(check => results?.[check] !== true);
  return { accepted: failed.length === 0, component: matrix?.component ?? null, failed, passed: checks.length - failed.length, total: checks.length };
}
