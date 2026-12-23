import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const CONTEXTS = [32768, 65536, 131072, 196608, 262144, 393216, 524288, 786432, 1048576];

/* The sampling a request leaves out takes these defaults (Basalt's own `sampling` block in the run config). A value
 * starts as the model file's when the person never touched the group, so `null` keeps the pack's tuned defaults. */
export const SAMPLING_DEFAULTS = Object.freeze({
  temperature: 0.6, top_p: 0.95, top_k: 40, min_p: 0,
  presence_penalty: 0, frequency_penalty: 0, repetition_penalty: 1.05,
  penalty_last_n: 64, seed: -1,
});

export const KV_MODES = ['fp16', 'int8', 'nvfp4', 'q4_0', 'k8v4', 'fp8'];
export const EFFORTS = ['', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];
export const PREFILLS = ['auto', '8192', '16384', '32768'];
export const ROPE_SCALINGS = ['auto', 'none', 'linear', 'yarn'];

/** Every setting the Basalt card edits. A missing one takes the value here, which is the engine's own default. */
export const DEFAULT_SETTINGS = Object.freeze({
  context: 262144, drafting: 'auto', profile: 'work', vision: true,
  ramReserve: 10240, vramReserve: 1344, idleUnload: 600,
  sampling: null,
  reasoningEffort: '', reasoningBudget: 0, thinkingLoop: 256,
  kv: 'int8', kvResident: 0, parallel: 1, expertCache: 0, mmapExperts: false, residentExperts: true,
  spec: 0, prefill: 'auto', suffixDraft: 3, ropeScaling: 'auto', ropeScale: 0,
  grammar: true, fitMaxTokens: false,
});

const SAMPLING_RULES = {
  temperature: [0, 10], top_p: [Number.MIN_VALUE, 1], top_k: [0, 4096], min_p: [0, 1],
  presence_penalty: [-10, 10], frequency_penalty: [-10, 10], repetition_penalty: [Number.MIN_VALUE, 10],
  penalty_last_n: [0, 4096], seed: [-1, Number.MAX_SAFE_INTEGER],
};
const WHOLE_SAMPLING = new Set(['top_k', 'penalty_last_n', 'seed']);

export function initialSettings(config) {
  const model = config.models[0], engine = config.engine ?? {};
  const prefill = String(engine.prefill ?? 'auto');
  return {
    context: model['max-context'], drafting: model.spec === 0 || model.spec === 1 ? 'off' : 'auto',
    profile: 'work', vision: model.vision !== 'off' && model.vision != null,
    ramReserve: model['ram-reserve-mib'] ?? engine['ram-reserve-mib'] ?? 10240,
    vramReserve: model['vram-reserve-mib'] ?? engine['vram-reserve-mib'] ?? 1344,
    idleUnload: model['idle-unload'] ?? 600,
    sampling: null,
    reasoningEffort: model['reasoning-effort'] ?? '',
    reasoningBudget: model['reasoning-budget-tokens'] ?? 0,
    thinkingLoop: model['thinking-loop-tokens'] ?? 256,
    kv: model.kv ?? 'int8',
    kvResident: model['kv-resident'] ?? 0,
    parallel: model.parallel ?? 1,
    expertCache: Number(engine['expert-cache']) || 0,
    mmapExperts: engine['mmap-experts'] === true,
    residentExperts: engine['resident-experts'] !== false,
    spec: model.spec ?? engine.spec ?? 0,
    prefill: PREFILLS.includes(prefill) ? prefill : 'auto',
    suffixDraft: model['suffix-draft'] ?? 3,
    ropeScaling: 'auto', ropeScale: 0,
    grammar: model.grammar !== false,
    fitMaxTokens: model['fit-max-tokens'] === true,
  };
}

export function validateSettings(value, defaults = DEFAULT_SETTINGS) {
  const v = { ...DEFAULT_SETTINGS, ...(defaults ?? {}), ...(value ?? {}) };
  const between = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
  const number = (n, min, max) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
  const flag = n => typeof n === 'boolean';
  if (!CONTEXTS.includes(v.context) || !['auto', 'off'].includes(v.drafting) ||
      !['work', 'performance'].includes(v.profile) || !flag(v.vision) ||
      !between(v.ramReserve, 4096, 32768) || !between(v.vramReserve, 1024, 8192) ||
      !between(v.idleUnload, 0, 86400)) throw new Error('Check the context, drafting and memory settings.');

  let sampling = null;
  if (v.sampling != null) {
    if (typeof v.sampling !== 'object' || Array.isArray(v.sampling)) throw new Error('Check the sampling settings.');
    const mixed = { ...SAMPLING_DEFAULTS, ...v.sampling };
    for (const [key, [min, max]] of Object.entries(SAMPLING_RULES)) {
      const n = mixed[key];
      const ok = WHOLE_SAMPLING.has(key) ? between(n, min, max) : number(n, min, max);
      if (!ok) throw new Error('Check the sampling settings.');
    }
    sampling = Object.fromEntries(Object.keys(SAMPLING_RULES).map(key => [key, mixed[key]]));
  }

  if (!EFFORTS.includes(v.reasoningEffort) || !between(v.reasoningBudget, 0, 1048576) ||
      !between(v.thinkingLoop, 0, 1048576) || !KV_MODES.includes(v.kv) ||
      !between(v.kvResident, 0, 1048576) || !between(v.parallel, 1, 8) ||
      !between(v.expertCache, 0, 65536) || !flag(v.mmapExperts) || !flag(v.residentExperts) ||
      !between(v.spec, 0, 32) || !PREFILLS.includes(v.prefill) || !between(v.suffixDraft, 0, 64) ||
      !ROPE_SCALINGS.includes(v.ropeScaling) || !number(v.ropeScale, 0, 16) ||
      !flag(v.grammar) || !flag(v.fitMaxTokens)) throw new Error('Check the engine settings.');

  return {
    context: v.context, drafting: v.drafting, profile: v.profile, vision: v.vision,
    ramReserve: v.ramReserve, vramReserve: v.vramReserve, idleUnload: v.idleUnload,
    sampling,
    reasoningEffort: v.reasoningEffort, reasoningBudget: v.reasoningBudget, thinkingLoop: v.thinkingLoop,
    kv: v.kv, kvResident: v.kvResident, parallel: v.parallel, expertCache: v.expertCache,
    mmapExperts: v.mmapExperts, residentExperts: v.residentExperts, spec: v.spec, prefill: v.prefill,
    suffixDraft: v.suffixDraft, ropeScaling: v.ropeScaling, ropeScale: v.ropeScale,
    grammar: v.grammar, fitMaxTokens: v.fitMaxTokens,
  };
}

export function readSettings(file, defaults) {
  if (!existsSync(file)) return { values: defaults, presets: [] };
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data.values || typeof data.values !== 'object') throw new Error('No settings in the file.');
    const values = validateSettings(data.values, defaults);
    return {
      values, modelId: data.modelId,
      contextsByModel: Object.fromEntries(Object.entries(data.contextsByModel ?? {}).filter(([, value]) => CONTEXTS.includes(value))),
      presets: (Array.isArray(data.presets) ? data.presets : []).map(({ name, values }) => ({ name, values: validateSettings(values, values) })),
    };
  } catch {
    console.warn('Basalt settings could not be read. The original configuration will be used.');
    return { values: defaults, presets: [] };
  }
}

export function writeSettings(file, saved, { values, preset, modelId = saved.modelId, contextsByModel = saved.contextsByModel }) {
  const next = { values: validateSettings(values, saved.values), presets: saved.presets, modelId, contextsByModel };
  if (preset != null) {
    const name = typeof preset === 'string' ? preset.trim() : '';
    if (!name || name.length > 60) throw new Error('Give the preset a name of at most 60 characters.');
    const existing = next.presets.some(item => item.name === name);
    if (!existing && next.presets.length >= 20) throw new Error('The Basalt preset list is full.');
    next.presets = [...next.presets.filter(item => item.name !== name), { name, values: next.values }];
  }
  const temporary = file + '.tmp';
  writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n');
  renameSync(temporary, file);
  return next;
}

/** The running config: the card's settings over the profile, each package with its own ceiling and name. */
export function runConfiguration(config, configPath, values) {
  const settings = { ...DEFAULT_SETTINGS, ...(values ?? {}) };
  const engine = {
    ...config.engine,
    'ram-reserve-mib': settings.ramReserve, 'vram-reserve-mib': settings.vramReserve,
    'resident-experts': settings.residentExperts, 'mmap-experts': settings.mmapExperts,
  };
  if (settings.expertCache > 0) engine['expert-cache'] = settings.expertCache;
  else delete engine['expert-cache'];
  const models = config.models.map(configured => {
    const model = {
      ...configured,
      model: resolve(dirname(configPath), configured.model),
      'max-context': Math.min(values?.contextsByModel?.[configured.alias] ?? settings.context, configured['max-context']),
      vision: settings.vision ? 'dynamic' : 'off',
      'idle-unload': settings.idleUnload, 'ram-reserve-mib': settings.ramReserve,
      'vram-reserve-mib': settings.vramReserve,
      kv: settings.kv,
    };
    if (settings.kvResident > 0) model['kv-resident'] = settings.kvResident;
    else delete model['kv-resident'];
    if (settings.drafting === 'off') model.spec = 0;
    else {
      if (settings.spec > 0) model.spec = settings.spec; else delete model.spec;
      delete engine.spec;
    }
    if (settings.reasoningEffort) model['reasoning-effort'] = settings.reasoningEffort;
    else delete model['reasoning-effort'];
    if (settings.reasoningBudget > 0) model['reasoning-budget-tokens'] = settings.reasoningBudget;
    if (settings.thinkingLoop !== 256) model['thinking-loop-tokens'] = settings.thinkingLoop;
    if (settings.prefill !== 'auto') model.prefill = Number(settings.prefill);
    else delete model.prefill;
    if (settings.suffixDraft !== 3) model['suffix-draft'] = settings.suffixDraft;
    if (!settings.grammar) model.grammar = false;
    else delete model.grammar;
    if (settings.fitMaxTokens) model['fit-max-tokens'] = true;
    else delete model['fit-max-tokens'];
    if (settings.ropeScaling !== 'auto') {
      model['rope-scaling'] = settings.ropeScaling;
      if (settings.ropeScaling === 'none') delete model['rope-scale'];
      else model['rope-scale'] = settings.ropeScale || 1;
      if (settings.ropeScaling === 'yarn') model['yarn-orig-ctx'] = model['yarn-orig-ctx'] ?? 262144;
      else delete model['yarn-orig-ctx'];
    } else if (model['max-context'] > 262144 && !/^Qwen4[- ]/i.test(model.alias)) {
      model['rope-scaling'] = 'yarn';
      model['rope-scale'] = model['max-context'] / 262144;
      model['yarn-orig-ctx'] = 262144;
    }
    return model;
  });
  /* Sampling defaults go to the engine block as its own flags: a top-level "sampling" object is not part of the
   * run config format (the engine refuses it), while these names are model settings that the engine block shares. */
  const SAMPLING_FLAGS = {
    temperature: 'temperature', top_p: 'top-p', top_k: 'top-k', min_p: 'min-p',
    presence_penalty: 'presence-penalty', frequency_penalty: 'frequency-penalty',
    repetition_penalty: 'repetition-penalty', penalty_last_n: 'penalty-last-n', seed: 'seed',
  };
  if (settings.sampling) for (const [key, flag] of Object.entries(SAMPLING_FLAGS)) engine[flag] = settings.sampling[key];
  const run = { ...config, engine, models };
  return run;
}
