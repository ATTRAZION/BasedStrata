/** A bounded role registry for helper agents. Roles are host policy, not Harness plugins.
 * The registry keeps permissions explicit and gives the UI a stable vocabulary for reviewers.
 */
const ROLE = (id, description, mode, tools, limits) => Object.freeze({ id, description, mode, tools: Object.freeze([...tools]), limits: Object.freeze({ ...limits }) });

export const AGENT_ROLES = Object.freeze({
  reviewer: ROLE('reviewer', 'Reviews changes for correctness and regressions.', 'plan', ['read', 'glob', 'grep', 'read_image'], { maxHelpers: 1, maxMinutes: 30 }),
  researcher: ROLE('researcher', 'Finds and verifies sources without editing the workspace.', 'plan', ['read', 'glob', 'grep', 'web_fetch', 'web_search'], { maxHelpers: 1, maxMinutes: 30 }),
  tester: ROLE('tester', 'Runs the selected test commands and reports their exit codes.', 'manual', ['read', 'glob', 'grep', 'pwsh', 'bash'], { maxHelpers: 1, maxMinutes: 60 }),
  developer: ROLE('developer', 'Implements a bounded change in the current workspace.', 'manual', ['read', 'glob', 'grep', 'write', 'edit', 'pwsh', 'bash'], { maxHelpers: 1, maxMinutes: 120 }),
  release: ROLE('release', 'Prepares release notes and verifies a candidate without changing source.', 'plan', ['read', 'glob', 'grep', 'web_fetch'], { maxHelpers: 1, maxMinutes: 30 }),
});

export function roleById(id) { return AGENT_ROLES[String(id ?? '').toLowerCase()] ?? null; }
export function roleIds() { return Object.keys(AGENT_ROLES); }
export function rolePrompt(role, task) {
  const selected = typeof role === 'string' ? roleById(role) : role;
  if (!selected) throw new Error(`Unknown helper role: ${role}`);
  return [
    `You are the ${selected.id} helper. ${selected.description}`,
    `Permission mode: ${selected.mode}. Allowed tool families: ${selected.tools.join(', ')}.`,
    `Finish with a concise report. Do not exceed ${selected.limits.maxMinutes} minutes or start another helper.`,
    `Task: ${String(task ?? '').trim()}`,
  ].join('\n');
}

export function canUseRole(role, toolName) {
  const selected = typeof role === 'string' ? roleById(role) : role;
  if (!selected) return false;
  const name = String(toolName ?? '');
  return selected.tools.some(tool => name === tool || name.startsWith(`${tool}:`) || (tool === 'pwsh' && name === 'mcp__strata-commands__pwsh'));
}
