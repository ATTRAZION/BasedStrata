/**
 * Strata's goal artifact check: a small Harness plugin (plain ESM, loaded by absolute path from the profile).
 *
 * Before the model may mark a goal complete with `update_goal`, every required artifact the host wrote for
 * the session is checked on disk. A missing file or missing line refuses the tool call with a plain reason,
 * so the goal stays active and the model can fix the work first. When there is no record, or no artifacts
 * are required, the call passes through unchanged.
 */
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

export const name = 'strata-goal-check';
export const inject = ['tools'];

/** Check the required files for one session record. Exported for tests. */
export function verifyGoalArtifacts(record) {
  const artifacts = Array.isArray(record?.artifacts) ? record.artifacts : [];
  const workspacePath = record?.workspacePath || '.';
  const bad = [];
  for (const artifact of artifacts) {
    const path = String(artifact?.path ?? '').trim();
    const target = isAbsolute(path) ? resolve(path) : resolve(workspacePath, path);
    let ok = false; let reason = null;
    try {
      if (!path) reason = 'no path';
      else {
        const st = statSync(target);
        if (st.isDirectory()) ok = artifact.line === undefined;
        else if (st.isFile()) {
          if (artifact.line === undefined) ok = true;
          else {
            const wanted = String(artifact.line);
            ok = readFileSync(target, 'utf8').split(/\r?\n/).some(line => line === wanted || line.trim() === wanted.trim());
            if (!ok) reason = 'the required line is not in the file';
          }
        } else reason = 'not a file';
      }
    } catch (e) { reason = e?.code === 'ENOENT' ? 'the file does not exist' : String(e?.message ?? e); }
    if (!ok) bad.push(`${artifact.path || '(empty path)'} (${reason ?? 'not verified'})`);
  }
  return { ok: bad.length === 0, bad };
}

export function apply(ctx, config = {}) {
  const file = config?.file;
  if (!file || typeof ctx?.on !== 'function') return;
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec?.name !== 'update_goal') return next();
    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
    if (String(args.action ?? '') !== 'complete') return next();
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id;
    if (!sessionId) return next();
    let record = null;
    try { record = JSON.parse(readFileSync(file, 'utf8'))?.[sessionId] ?? null; } catch { record = null; }
    if (!record || !Array.isArray(record.artifacts) || !record.artifacts.length) return next();
    const check = verifyGoalArtifacts(record);
    if (check.ok) return next();
    return {
      kind: 'deny',
      reason: `The goal cannot be marked complete yet. Check these artifacts with the tools first: ${check.bad.join('; ')}. Fix or create what is missing, verify it, then call update_goal complete again.`,
    };
  });
}
