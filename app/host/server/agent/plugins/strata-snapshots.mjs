/**
 * Strata snapshots plugin: takes a workspace snapshot before every tool call that may change files (edit, write, a shell
 * command that is not proven read-only, background jobs). The host (agent-bridge.mjs) records the diff after the call
 * from the same snapshot and uses the snapshots for /undo and /undo step.
 *
 * Plain ESM, loaded by absolute path from the profile. config.dataDir is the host's data directory.
 */
import { READ_ONLY_TOOLS, WEB_TOOLS, isReadOnlyShell } from './strata-gate.mjs';
import { captureSnapshot } from '../snapshots.mjs';

export const name = 'strata-snapshots';
export const inject = ['tools'];

const SHELL_TOOLS = new Set(['pwsh', 'bash']);

/** Whether this call can change the workspace: everything that is not proven read-only or plain web access. */
export function isMutating(exec) {
  const tool = String(exec?.name ?? '');
  if (tool === 'run_code') return false;
  if (READ_ONLY_TOOLS.has(tool) || WEB_TOOLS.has(tool)) return false;
  if (SHELL_TOOLS.has(tool)) {
    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
    return !isReadOnlyShell(args.command);
  }
  return true;
}

export function apply(ctx, config = {}) {
  const dataDir = config?.dataDir;
  if (!dataDir || !ctx?.on) return;
  const chatOf = (session, depth = 0) => {
    const parentId = session.header?.parentSession;
    if (session.header?.origin === 'subagent' && parentId && depth < 6) {
      const parent = ctx.sessions?.get?.(parentId);
      if (parent) return chatOf(parent, depth + 1);
    }
    return session.id;
  };
  ctx.on('tools/pre-execute', async (exec, next) => {
    const agent = exec?.agent;
    if (agent && exec.callId && isMutating(exec)) {
      try {
        const chat = chatOf(agent.session);
        let cwd = config.root?.(chat) ?? null;
        if (!cwd) cwd = ctx.workingDirectory?.get?.(agent.session) ?? process.cwd();
        captureSnapshot(cwd, dataDir, chat, { kind: 'tool', tool: exec.name, callId: exec.callId });
      } catch { /* a snapshot never blocks a tool call */ }
    }
    return next();
  }, { prepend: true });
}
