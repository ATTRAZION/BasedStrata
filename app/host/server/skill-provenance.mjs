/** Provenance for a materialized skill bundle. Hashes instructions and supporting files so a saved reply can explain exactly which bundle it used. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_FILES = 500;
const MAX_BYTES = 64 * 1024 * 1024;
const safePart = value => /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(String(value ?? '')) ? String(value) : null;

export function skillProvenance(root, slug) {
  const id = safePart(slug);
  if (!root || !id) return null;
  const folder = join(root, id), files = [], hash = createHash('sha256');
  let bytes = 0;
  const walk = (dir, rel, depth) => {
    if (depth > 6 || files.length >= MAX_FILES || bytes >= MAX_BYTES) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return; }
    for (const entry of entries) {
      if (files.length >= MAX_FILES || bytes >= MAX_BYTES) break;
      if (entry.name.startsWith('.') && entry.name !== 'SKILL.md') continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const child = join(dir, entry.name);
      if (entry.isDirectory()) { walk(child, childRel, depth + 1); continue; }
      if (!entry.isFile()) continue;
      let content;
      try { content = readFileSync(child); } catch { continue; }
      if (bytes + content.length > MAX_BYTES) continue;
      bytes += content.length;
      files.push(childRel);
      hash.update(childRel).update('\0').update(content);
    }
  };
  walk(folder, '', 0);
  if (!files.length) return null;
  return Object.freeze({ source: 'local-materialized-skill', slug: id, digest: hash.digest('hex'), files, bytes });
}
