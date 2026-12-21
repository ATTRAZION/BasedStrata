import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_ROLES, canUseRole, roleById, roleIds, rolePrompt } from '../server/agent/role-registry.mjs';

test('role registry exposes bounded roles', () => {
  assert.deepEqual(roleIds(), ['reviewer', 'researcher', 'tester', 'developer', 'release']);
  assert.equal(roleById('REVIEWER').mode, 'plan');
  assert.equal(roleById('unknown'), null);
  assert.equal(AGENT_ROLES.developer.limits.maxMinutes, 120);
});

test('reviewer cannot edit or shell, developer can', () => {
  assert.equal(canUseRole('reviewer', 'read'), true);
  assert.equal(canUseRole('reviewer', 'edit'), false);
  assert.equal(canUseRole('reviewer', 'pwsh'), false);
  assert.equal(canUseRole('developer', 'edit'), true);
  assert.equal(canUseRole('developer', 'pwsh'), true);
});

test('role prompt is explicit and bounded', () => {
  const prompt = rolePrompt('tester', 'Run the host tests');
  assert.match(prompt, /tester helper/);
  assert.match(prompt, /Allowed tool families/);
  assert.match(prompt, /Run the host tests/);
});
