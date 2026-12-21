/** Safe Basalt canary. Default mode only reads health, models and metrics. Chat/image/cancel probes are opt-in.
 * A deployment script can persist the returned JSON as an evidence receipt before replacing an engine.
 */
import { writeFileSync } from 'node:fs';
import { engineCapabilities } from './engine-capabilities.mjs';

const json = async response => response?.json ? response.json() : response;
const ok = response => response?.ok !== false && (response?.status === undefined || response.status < 400);

export async function probeEngine({ origin, apiKey = '', fetcher = fetch, includeChat = false, signal } = {}) {
  if (!origin) throw new Error('origin is required');
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  const startedAt = new Date().toISOString();
  const get = async path => {
    const response = await fetcher(`${origin.replace(/\/$/, '')}${path}`, { headers, signal: signal ?? AbortSignal.timeout(5000) });
    if (!ok(response)) throw new Error(`${path} returned ${response?.status ?? 'error'}`);
    return json(response);
  };
  const health = await get('/health');
  const models = await get('/v1/models');
  const metrics = apiKey ? await get('/metrics').catch(() => null) : null;
  const capabilities = engineCapabilities({ health, models, metrics });
  const receipt = { schema: 'basedstrata.engine-canary/1', startedAt, finishedAt: new Date().toISOString(), origin, health: { service: health?.service ?? null, loaded: health?.loaded === true, model: health?.model ?? null }, modelCount: Array.isArray(models?.data) ? models.data.length : 0, capabilities, checks: { health: true, models: Array.isArray(models?.data), metrics: !!metrics, chat: false } };
  if (includeChat) {
    const model = models?.data?.[0]?.id;
    if (!model) throw new Error('No model available for chat canary');
    const response = await fetcher(`${origin.replace(/\/$/, '')}/v1/chat/completions`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with exactly one word: canary' }], max_tokens: 8, temperature: 0, stream: false }), signal: signal ?? AbortSignal.timeout(30000) });
    const body = await json(response);
    if (!ok(response)) throw new Error(body?.error?.message ?? 'chat canary failed');
    receipt.checks.chat = String(body?.choices?.[0]?.message?.content ?? '').toLowerCase().includes('canary');
  }
  receipt.finishedAt = new Date().toISOString();
  return receipt;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}`) {
  const [origin = 'http://127.0.0.1:8080', output = ''] = process.argv.slice(2);
  const receipt = await probeEngine({ origin, apiKey: process.env.STRATA_ENGINE_KEY ?? '', includeChat: process.argv.includes('--chat') });
  const text = JSON.stringify(receipt, null, 2) + '\n';
  if (output) writeFileSync(output, text, 'utf8'); else process.stdout.write(text);
}
