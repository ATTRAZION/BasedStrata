/** Own the optional Basalt server. The model is loaded by its first inference request. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CONTEXTS, initialSettings, readSettings, runConfiguration, writeSettings } from './basalt-settings.mjs';
import { basaltReading, basaltSummary } from './basalt-metrics.mjs';
import { engineCapabilities } from './engine-capabilities.mjs';
import { probeEngine } from './engine-canary.mjs';

export const BASALT_ID = 'strata-managed-basalt';
/** Where the `.basalt` package is: relative to the staged config first, then by name in Strata's models folder. */
function resolveModelFile(declared, configPath, modelsDir) {
  const direct = resolve(dirname(configPath), declared);
  if (existsSync(direct) || !modelsDir) return direct;
  const named = join(modelsDir, basename(declared));
  return existsSync(named) ? named : direct;
}

/** The one sentence a person can act on when the package was never copied next to the engine. */
function missingModelMessage(declared, resolved, modelsDir) {
  const folder = modelsDir || 'the models folder in Settings';
  return `The Basalt model ${basename(declared)} is not there. Put it in ${folder} or inside the install (basalt/models) and start Basalt again. Looked for ${resolved}.`;
}


const bridge = fileURLToPath(new URL('./basalt-server.py', import.meta.url));

export function createBasaltRuntime({ installFile, dataDir, modelsDir, releaseStrata, strataInUse, changed = () => {} }) {
  if (!existsSync(installFile)) return null;
  const root = dirname(installFile);
  const getPath = value => resolve(root, value);
  const local = JSON.parse(readFileSync(installFile, 'utf8'));
  const configPath = getPath(local.config);
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const configured = config.models ?? [];
  const port = local.port;
  if (!configured.length || configured.some(model => !model.alias || !(model['max-context'] > 0)) ||
      new Set(configured.map(model => model.alias)).size !== configured.length ||
      !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('The managed Basalt profile needs named models, a context size, and a private port.');
  }
  /* The installer names the package, not the machine it was built on: a path inside the release resolves as staged,
   * a bare file name is looked up in Strata's own models folder. Weights are too large to ship, so this is the only
   * piece of the engine that may live outside the install. */
  const modelDir = modelsDir ?? '';
  const modelFiles = configured.map(model => resolveModelFile(model.model, configPath, modelDir));
  const settingsFile = join(dataDir, 'basalt-settings.json');
  const runConfig = join(dataDir, 'basalt-run.json');
  const logFile = join(dataDir, 'managed-basalt.log');
  const pythonPath = getPath(local.python);
  const releasePath = getPath(local.release);
  const enginePath = join(releasePath, 'bin', 'basalt.exe');
  const defaults = initialSettings(config);
  let saved = readSettings(settingsFile, defaults);
  /* The settings file is shared by every Basalt profile this installation has served, so a context chosen for
   * an earlier package can be larger than this model's own ceiling. Take the profile's default instead of
   * asking the engine for a window the package cannot hold. */
  const selectedIndex = () => Math.max(0, configured.findIndex(model => model.alias === saved.modelId));
  const limitContext = (values, index = selectedIndex()) => ({ ...values, context: Math.min(values.context, configured[index]['max-context']) });
  saved = { ...saved, values: limitContext(saved.values) };
  const requestedValues = () => ({ ...saved.values, contextsByModel: saved.contextsByModel ?? {} });
  let runningSettings = null;
  const origin = `http://127.0.0.1:${port}`;
  const apiKey = randomBytes(32).toString('hex');
  const headers = { authorization: `Bearer ${apiKey}` };
  const connection = {
    id: BASALT_ID, managed: true, kind: 'custom', provider: null, name: 'Basalt', baseUrl: origin + '/v1',
    protocol: 'openai-chat', apiKey, models: configured.map(model => ({
      id: model.alias, name: model.alias, contextMax: Math.min(saved.contextsByModel?.[model.alias] ?? saved.values.context, model['max-context']),
      maxOutput: null, vision: saved.values.vision, reasoning: true,
    })),
  };
  let child = null, finished = null, action = null, closing = false;
  /* What the engine is doing now, in the words the rest of Strata already speaks. Basalt answers this itself
   * (`/health` without a key, `/metrics` with the one this host made), so the host asks its own server every
   * couple of seconds and keeps the last reading for the Monitor, the sidebar chip and the Models card. */
  let reading = null, liveHealth = null, liveCapabilities = null, poller = null, published = '';
  async function sample() {
    const owned = child;
    if (!owned || closing) { reading = null; liveHealth = null; published = ''; return; }
    const h = await health();
    if (child !== owned) return;
    liveHealth = h;
    const answer = h ? await request('/metrics', undefined, 3000).catch(() => null) : null;
    const metrics = answer?.ok ? await answer.json().catch(() => null) : null;
    if (child !== owned) return;
    reading = basaltReading({ metrics, health: h, label: h?.model ?? connection.models[selectedIndex()].name });
    liveCapabilities = engineCapabilities({ health: h, models: { data: connection.models }, metrics, version: reading?.version });
    const summary = summaryValue();
    const signature = JSON.stringify(summary);
    if (signature !== published) { published = signature; changed(summary); }
  }
  function liveValue() {
    return reading ? {
      state: reading.model.state, loaded: reading.model.loaded, loading: reading.model.loading,
      outputTps: reading.outputTps, promptTps: reading.promptTps,
      usedTokens: reading.context.usedTokens, maxTokens: reading.context.maxTokens,
      queued: reading.queue.waiting, requests: reading.totals.requests,
    } : null;
  }
  function summaryValue() {
    return basaltSummary({
      state: reading ? { running: true, liveState: reading.model.state, outputTps: reading.outputTps, usedTokens: reading.context.usedTokens } : { running: !!child },
      health: liveHealth,
      model: connection.models.find(model => model.id === liveHealth?.model) ?? connection.models[selectedIndex()],
      port, settings: liveHealth?.max_context ? { ...saved.values, context: liveHealth.max_context } : saved.values,
    });
  }
  if (poller === null) { poller = setInterval(() => void sample(), 1500); poller.unref?.(); }
  const pendingSettings = () => runningSettings !== null && JSON.stringify(runningSettings) !== JSON.stringify(requestedValues());
  function advertise(values) {
    connection.models.forEach((model, index) => Object.assign(model, { contextMax: limitContext({ context: values.contextsByModel?.[model.id] ?? values.context }, index).context, vision: values.vision }));
  }

  const request = (path, options, timeout = 4000) => fetch(origin + path, {
    ...options, headers: { ...headers, ...options?.headers }, redirect: 'error', signal: AbortSignal.timeout(timeout),
  });
  async function health() {
    try {
      const response = await request('/health');
      return response.ok ? await response.json() : null;
    } catch { return null; }
  }
  async function state() {
    const h = child ? await health() : null;
    return { configured: true, connectionId: BASALT_ID, model: connection.models[selectedIndex()],
      /* Every package this profile lists, each with where its file is: the Models card offers all of them
       * and marks the one whose weights were never copied. */
      models: configured.map((model, index) => ({ id: model.alias, name: model.alias,
        contextMax: connection.models[index].contextMax, packagePath: modelFiles[index], packageMissing: !existsSync(modelFiles[index]) })), action,
      settings: saved.values, presets: saved.presets, contexts: CONTEXTS.filter(context => context <= configured[selectedIndex()]['max-context']), pendingSettings: pendingSettings(),
      packagePath: modelFiles[selectedIndex()],
      packageMissing: !existsSync(modelFiles[selectedIndex()]),
      // What this app knows about the engine it runs itself: where its files are and the version it answered with.
      info: { port, version: reading?.version ?? null, release: releasePath, engine: enginePath, python: pythonPath,
        logFile, settingsFile, runConfig, configPath },
      capabilities: liveCapabilities,
      live: liveValue(),
      running: !!child && h?.service === 'basalt', loaded: h?.loaded === true && h.model === configured[selectedIndex()].alias, loading: h?.loading === true };
  }
  async function exclusive(name, task) {
    if (closing || action) throw new Error('An engine switch is already in progress.');
    action = name;
    try { return await task(); } finally { action = null; }
  }
  async function closeChild(force = false) {
    const owned = child, done = finished;
    if (!owned) return;
    if (!force) {
      const h = await health();
      if (child !== owned) return;
      if (!h) throw new Error('Basalt did not reply. Wait for it to finish starting.');
      if (h.loading) throw new Error('Wait for Basalt to finish loading before switching engines.');
      const response = await request('/v1/unload', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: h.model }),
      }, 60000).catch(err => {
        if (child === owned) throw err;
        return null;
      });
      if (child !== owned) return;
      if (response.status === 409) throw new Error('Finish or stop the Basalt request before switching engines.');
      if (!response.ok) throw new Error('Basalt did not confirm that it unloaded the model.');
    }
    owned.stdin.end();
    if (!await Promise.race([done.then(() => true), delay(15000, false, { ref: false })])) {
      owned.kill();
      if (!await Promise.race([done.then(() => true), delay(4000, false, { ref: false })])) {
        throw new Error('The Basalt server did not stop.');
      }
    }
  }
  async function start() {
    await exclusive('starting', async () => {
      if (child && !pendingSettings()) return;
      if (strataInUse()) throw new Error('Finish the current operation before applying Basalt settings.');
      const python = pythonPath, release = releasePath, engine = enginePath;
      for (const [path, label] of [[python, 'Python'], [engine, 'Basalt']]) {
        if (!existsSync(path)) throw new Error(`${label} was not found at ${path}.`);
      }
      configured.forEach((model, index) => {
        if (!existsSync(modelFiles[index])) throw new Error(missingModelMessage(model.model, modelFiles[index], modelDir));
      });
      if (child) await closeChild();
      if (await health()) throw new Error('The managed Basalt port is already in use.');
      mkdirSync(dataDir, { recursive: true });
      const values = requestedValues();
      // The run config lives with the data, so it gets the package path resolved here rather than a relative name.
      const runSource = { ...config, models: configured.map((model, index) => ({ ...model, model: modelFiles[index] })) };
      writeFileSync(runConfig, JSON.stringify(runConfiguration(runSource, configPath, values), null, 2) + '\n');
      const log = openSync(logFile, 'a');
      let proc;
      try {
        proc = spawn(python, ['-u', bridge, release, '--engine-bin', engine, '--config', runConfig,
          '--host', '127.0.0.1', '--port', String(port), '--lazy'],
        { cwd: release, windowsHide: true, stdio: ['pipe', log, log],
          env: { ...process.env, STRATA_MANAGED_BASALT_KEY: apiKey } });
      } finally { closeSync(log); }
      child = proc;
      proc.stdin.on('error', () => {});
      finished = new Promise(done => {
        function exited() {
          if (child === proc) {
            child = null;
            runningSettings = null;
            advertise(requestedValues());
          }
          done();
        }
        proc.once('error', exited);
        proc.once('exit', exited);
      });
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline && child === proc && !closing) {
        const h = await health();
        if (h?.service === 'basalt' && configured.some(model => model.alias === h.model) && h.api_key) {
          const models = await request('/v1/models').catch(() => null);
          const listed = models?.ok ? (await models.json().catch(() => null))?.data : null;
          const registered = item => ['unloaded', 'loading', 'loaded', 'asleep', 'idle'].includes(item?.status?.value);
          const failed = Array.isArray(listed) ? listed.find(item => item.status?.value === 'failed') : null;
          if (failed) {
            await closeChild(true);
            throw new Error(failed.status.error || ('Basalt could not register ' + failed.id));
          }
          if (Array.isArray(listed) && configured.every(model => registered(listed.find(item => item.id === model.alias)))) {
            try {
              if (strataInUse()) throw new Error('Finish the Strata operation before switching engines.');
              await releaseStrata();
              if (child !== proc || closing) throw new Error('Basalt stopped during the engine switch.');
            } catch (err) {
              await closeChild(true);
              throw err;
            }
            runningSettings = values;
            advertise(values);
            return;
          }
        }
        await delay(450);
      }
      await closeChild(true);
      if (!closing) throw new Error('Basalt did not start. See managed-basalt.log in the Strata data folder.');
    });
    return state();
  }
  return { connection, state, start,
    async canary({ includeChat = false } = {}) {
      const current = await state();
      if (!current.running) throw new Error('Basalt is stopped. Start it in Models before running a canary.');
      if (includeChat && !current.loaded) throw new Error('Load the selected Basalt model before running a chat canary.');
      return probeEngine({ origin, apiKey, includeChat });
    },
    telemetry: () => reading,
    live: liveValue,
    summary: summaryValue,
    available: () => !!child && !action && !closing,
    // The id the chat picker names when it chooses this engine; the host needs it to answer a chat that
    // was given no model of its own.
    modelId: () => liveHealth?.loaded ? liveHealth.model : connection.models[selectedIndex()].id,
    async configure(body) {
      if (closing || action) throw new Error('Wait for the current Basalt operation to finish.');
      const index = body.modelId == null ? selectedIndex() : configured.findIndex(model => model.alias === body.modelId);
      if (index < 0) throw new Error("Unknown Basalt model.");
      const previous = selectedIndex();
      const modelId = configured[index].alias;
      const contextsByModel = { ...saved.contextsByModel,
        [configured[previous].alias]: limitContext(body.values, previous).context,
      };
      const values = previous === index ? limitContext(body.values, index)
        : limitContext({ ...body.values, context: contextsByModel[modelId] ?? body.values.context }, index);
      contextsByModel[modelId] = values.context;
      saved = writeSettings(settingsFile, saved, { ...body, modelId, values, contextsByModel });
      if (!runningSettings) advertise(requestedValues());
      return state();
    },
    /* Which package the Models card asks for next. The engine already has every package of the profile
     * registered, so a running server changes by name (`POST /v1/load {"model": NAME}`): the engine parks or
     * ends the model it leaves by its own memory floors, and the conversations stay on disk. With nothing
     * loaded the choice simply waits for the first message. Each model keeps the context it was last given.
     * Nothing is rewritten in the shipped basalt_config.json. */
    async selectModel(alias) {
      if (closing || action) throw new Error('Wait for the current Basalt operation to finish.');
      const index = configured.findIndex(model => model.alias === alias);
      if (index < 0) throw new Error('That model is not in this Basalt profile.');
      const previous = selectedIndex();
      const contextsByModel = { ...saved.contextsByModel, [configured[previous].alias]: saved.values.context };
      const values = limitContext({ ...saved.values, context: contextsByModel[alias] ?? saved.values.context }, index);
      contextsByModel[alias] = values.context;
      saved = writeSettings(settingsFile, saved, { values, modelId: alias, contextsByModel });
      if (!runningSettings) advertise(requestedValues());
      if (child) {
        const h = await health();
        if (child && (h?.loaded || h?.loading)) {
          await exclusive('loading', async () => {
            const response = await request('/v1/load', {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: alias }),
            }, 900000);
            if (!response.ok) {
              const failure = await response.json().catch(() => null);
              throw new Error(failure?.error?.message ?? 'Basalt could not load the model.');
            }
            runningSettings = requestedValues();
            advertise(requestedValues());
          });
        }
      }
      return state();
    },
    async load() {
      await start();
      await exclusive('loading', async () => {
        if (!child) throw new Error('Basalt has stopped. Start it again in Models.');
        const response = await request('/v1/load', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: configured[selectedIndex()].alias }),
        }, 900000);
        if (!response.ok) {
          const failure = await response.json().catch(() => null);
          throw new Error(failure?.error?.message ?? 'Basalt could not load the model.');
        }
      });
      return state();
    },
    async stop() { await exclusive('stopping', () => closeChild()); return state(); },
    async close() { closing = true; await closeChild(true); },
  };
}
