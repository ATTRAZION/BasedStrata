/**
 * Strata undo plugin: remembers the text of a file right before the assistant edits or writes it, so `/undo` in the
 * chat can put the file back (see ../undo-changes.mjs). Loaded by absolute path from the profile.
 */
import { recordBefore } from '../undo-changes.mjs';

export const name = 'strata-undo';
export const inject = ['tools'];

export function apply(ctx, config = {}) {
  const dir = config?.dir;
  if (!dir || typeof ctx?.on !== 'function') return;
  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec?.name !== 'edit' && exec?.name !== 'write') return next();
    const session = exec.agent?.session;
    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
    const file = args.file_path ?? args.path;
    if (!session || typeof file !== 'string' || !file.trim()) return next();
    let cwd = process.cwd();
    try { cwd = ctx.workingDirectory?.get?.(session) ?? cwd; } catch { /* keep cwd */ }
    const target = /^[A-Za-z]:[\\/]/.test(file) || file.startsWith('/') ? file : `${cwd}/${file}`;
    try { recordBefore(dir, session.id, target); } catch { /* undo is best effort and never blocks an edit */ }
    return next();
  });
}
