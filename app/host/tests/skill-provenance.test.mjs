import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { skillProvenance } from '../server/skill-provenance.mjs';

test('skill provenance hashes deterministic bundle files and reports sizes', () => {
  const root = mkdtempSync(join(tmpdir(), 'basedstrata-skill-'));
  try {
    const dir = join(root, 'review');
    mkdirSync(join(dir, 'references'), { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: review\n---\nInspect changes.\n');
    writeFileSync(join(dir, 'references', 'policy.md'), 'Read-only policy.\n');
    const a = skillProvenance(root, 'review');
    const b = skillProvenance(root, 'review');
    assert.equal(a.source, 'local-materialized-skill');
    assert.equal(a.digest, b.digest);
    assert.deepEqual(a.files, ['references/policy.md', 'SKILL.md']);
    assert.ok(a.bytes > 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('invalid skill ids are rejected without filesystem access', () => {
  assert.equal(skillProvenance('D:/skills', '../secret'), null);
  assert.equal(skillProvenance('', 'review'), null);
});
