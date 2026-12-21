/** Build a secret-free routing audit from host-owned state. */
const safeConnection = connection => ({ id: connection?.id ?? null, name: connection?.name ?? null, provider: connection?.provider ?? null, kind: connection?.kind ?? null, baseUrl: connection?.baseUrl ?? null, protocol: connection?.protocol ?? null, apiKeySet: connection?.apiKeySet === true, models: Array.isArray(connection?.models) ? connection.models.map(model => ({ id: model?.id ?? null, name: model?.name ?? null, contextMax: model?.contextMax ?? null, vision: model?.vision ?? null, reasoning: model?.reasoning ?? null })) : [] });

export function buildRoutingAudit({ backend = null, providers = null, agent = null, basalt = null, serving = null, at = new Date().toISOString() } = {}) {
  return Object.freeze({
    schema: 'basedstrata.routing-audit/1',
    at,
    agent: { state: agent?.state ?? null, harness: agent?.harness ?? null, runtime: agent?.runtime ?? null, routes: Array.isArray(agent?.routes) ? agent.routes.map(route => ({ route: route.route ?? null, kind: route.kind ?? null, modelId: route.modelId ?? null, name: route.name ?? null, contextWindow: route.contextWindow ?? null })) : [], activeTurns: Number(agent?.activeTurns) || 0, pendingApprovals: Number(agent?.pendingApprovals) || 0, paused: agent?.paused === true },
    ordinaryInference: backend ? { kind: backend.kind ?? null, name: backend.name ?? null, baseUrl: backend.baseUrl ?? null, models: Array.isArray(backend.models) ? backend.models.map(String) : [] } : null,
    connections: Array.isArray(providers?.connections) ? providers.connections.map(safeConnection) : [],
    managedBasalt: basalt ? { configured: basalt.configured === true, running: basalt.running === true, loaded: basalt.loaded === true, loading: basalt.loading === true, model: basalt.model?.id ?? null, context: basalt.settings?.context ?? null, version: basalt.info?.version ?? null, capabilities: basalt.capabilities ?? null } : null,
    serving: serving ? { running: serving.running === true, baseUrl: serving.baseUrl ?? null, activeRequests: Number(serving.stats?.running) || 0, waitingRequests: Number(serving.stats?.waiting) || 0 } : null,
  });
}
