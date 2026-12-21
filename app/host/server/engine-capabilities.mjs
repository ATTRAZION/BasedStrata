/** Normalize engine self-description into stable feature flags.
 * Basalt changes its JSON shape between releases. The host should gate UI and probes by observed
 * capabilities, never by a version string alone.
 */
const obj = value => value && typeof value === 'object' ? value : {};
const array = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' ? value : '';
const hasAny = (source, names) => names.some(name => source[name] !== undefined && source[name] !== null);
const nestedHas = (source, path) => path.reduce((cur, key) => cur && typeof cur === 'object' ? cur[key] : undefined, source) !== undefined;

export function engineCapabilities({ health = null, models = null, metrics = null, version = null } = {}) {
  const h = obj(health), m = obj(metrics), e = obj(m.engine), modelRows = array(models?.data ?? models);
  const first = obj(modelRows[0]);
  const allModels = modelRows.map(obj);
  const names = new Set(allModels.flatMap(row => [
    ...array(row.capabilities), ...array(row.modalities), ...array(row.input_modalities),
  ].map(text).map(v => v.toLowerCase())));
  const supportedEfforts = allModels.flatMap(row => array(row.reasoning?.supported_efforts ?? row.supported_efforts)).filter(Boolean);
  const hasVision = names.has('vision') || names.has('image') || names.has('multimodal') || names.has('images') || h.vision === true || first.vision === true;
  const hasTools = names.has('tools') || first.tools === true || nestedHas(first, ['capabilities', 'tools']);
  const hasSchema = names.has('json_schema') || names.has('structured_output') || first.json_schema === true || nestedHas(first, ['capabilities', 'json_schema']);
  const hasReasoning = supportedEfforts.length > 0 || h.reasoning === true || e.reasoning === true;
  return Object.freeze({
    version: text(version ?? e.version ?? h.version) || null,
    source: 'observed',
    health: Object.keys(h).length > 0,
    loaded: h.loaded === true,
    vision: hasVision,
    tools: hasTools,
    jsonSchema: hasSchema,
    reasoning: hasReasoning,
    reasoningEfforts: [...new Set(supportedEfforts.map(String))],
    xhigh: supportedEfforts.some(v => String(v).toLowerCase() === 'xhigh'),
    fitMaxTokens: e['fit-max-tokens'] === true || e.fit_max_tokens === true || h['fit-max-tokens'] === true,
    conversationCache: !!m.conversation_cache || e.conversation_cache === true || h.conversation_cache === true,
    conversationCacheDisk: m.conversation_cache?.disk_on === true || e.conversation_cache_disk === true,
    liveContextResize: e.live_context_resize === true || e.elastic_kv === true || h.live_context_resize === true,
    imagePrefixReuse: e.image_prefix_reuse === true || m.image_prefix_reuse === true || h.image_prefix_reuse === true,
    cancellation: hasAny(m, ['cancellation', 'cancelled_requests']) || e.cancellation === true || h.cancellation === true,
    maxContext: Number.isFinite(Number(e.max_context ?? h.max_context ?? first.context_length)) ? Number(e.max_context ?? h.max_context ?? first.context_length) : null,
    models: allModels.map(row => ({ id: text(row.id) || null, context: Number.isFinite(Number(row.context_length ?? row.max_model_len)) ? Number(row.context_length ?? row.max_model_len) : null, vision: row.vision === true || array(row.modalities).some(v => String(v).toLowerCase() === 'image') })),
  });
}

export function capabilityDiff(before, after) {
  const a = obj(before), b = obj(after), changes = [];
  for (const key of ['vision', 'tools', 'jsonSchema', 'reasoning', 'xhigh', 'fitMaxTokens', 'conversationCache', 'conversationCacheDisk', 'liveContextResize', 'imagePrefixReuse', 'cancellation']) {
    if (Boolean(a[key]) !== Boolean(b[key])) changes.push({ key, before: Boolean(a[key]), after: Boolean(b[key]) });
  }
  if (a.maxContext !== b.maxContext) changes.push({ key: 'maxContext', before: a.maxContext ?? null, after: b.maxContext ?? null });
  return changes;
}
