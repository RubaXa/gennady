// @file: Conservative cleanup tests for one invocation-owned SDD scratch directory.
// @spec: CLI-SDD-VERIFY
// @consumers: node:test
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  linkSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createSddScratch, releaseSddScratch } from '../sdd-artifact-scratch.ts';

const darwinOnly = process.platform !== 'darwin';
test('refuses a modified lease and preserves protected data', { skip: darwinOnly }, () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-scratch-project-'));
  const control = join(root, 'control');
  writeFileSync(control, 'protected');
  const scratch = createSddScratch(root);
  const lease = join(dirname(scratch.path), 'lease.json');
  const original = readFileSync(lease, 'utf8');
  const altered = { ...JSON.parse(original), name: '../../outside' };
  writeFileSync(lease, JSON.stringify(altered));
  try {
    assert.equal(releaseSddScratch(scratch).status, 'retained');
    assert.equal(readFileSync(control, 'utf8'), 'protected');
  } finally {
    writeFileSync(lease, original);
  }
  const released = releaseSddScratch(scratch);
  assert.equal(released.status, 'removed', released.reason);
  unlinkSync(control);
  rmdirSync(root);
});

test('respects the configured live-slot limit', { skip: darwinOnly }, () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-scratch-project-'));
  const previous = process.env.GENNADY_SDD_SCRATCH_MAX_SLOTS;
  process.env.GENNADY_SDD_SCRATCH_MAX_SLOTS = '0';
  try {
    assert.throws(() => createSddScratch(root), /SDD_SCRATCH_CAPACITY/);
  } finally {
    if (previous === undefined) delete process.env.GENNADY_SDD_SCRATCH_MAX_SLOTS;
    else process.env.GENNADY_SDD_SCRATCH_MAX_SLOTS = previous;
    rmdirSync(root);
  }
});
test(
  'releases Cargo-style hardlinks entirely contained in scratch and counts bytes once',
  { skip: darwinOnly },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'sdd-scratch-project-'));
    const scratch = createSddScratch(root);
    const first = join(scratch.path, 'first');
    writeFileSync(first, 'owned');
    linkSync(first, join(scratch.path, 'second'));
    const result = releaseSddScratch(scratch);
    assert.equal(result.status, 'removed', result.reason);
    assert.equal(result.logicalBytesBefore, 5);
    assert.equal(existsSync(scratch.path), false);
    rmdirSync(root);
  }
);

test('retains hardlinks with any name outside scratch', { skip: darwinOnly }, () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-scratch-project-'));
  const scratch = createSddScratch(root);
  const first = join(scratch.path, 'first');
  const external = join(root, 'external');
  writeFileSync(first, 'preserve');
  linkSync(first, external);
  try {
    const result = releaseSddScratch(scratch);
    assert.equal(result.status, 'retained');
    assert.match(result.reason, /hardlink/);
    assert.equal(readFileSync(external, 'utf8'), 'preserve');
  } finally {
    unlinkSync(external);
  }
  const released = releaseSddScratch(scratch);
  assert.equal(released.status, 'removed', released.reason);
  rmdirSync(root);
});
test('retains scratch while an open file has a live holder', { skip: darwinOnly }, () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-scratch-project-'));
  const scratch = createSddScratch(root);
  const file = join(scratch.path, 'marker');
  writeFileSync(file, 'open');
  const fd = openSync(file, 'r');
  try {
    const blocked = releaseSddScratch(scratch);
    assert.equal(blocked.status, 'retained');
    assert.equal(readFileSync(file, 'utf8'), 'open');
  } finally {
    closeSync(fd);
  }
  const released = releaseSddScratch(scratch);
  assert.equal(released.status, 'removed', released.reason);
  assert.equal(existsSync(scratch.path), false);
  rmdirSync(root);
});

test(
  'retains a replaced root and does not touch the external destination',
  { skip: darwinOnly },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'sdd-scratch-project-'));
    const external = mkdtempSync(join(tmpdir(), 'sdd-scratch-external-'));
    const protectedFile = join(external, 'control');
    writeFileSync(protectedFile, 'preserve');
    const scratch = createSddScratch(root);
    const displaced = `${scratch.path}-displaced`;
    renameSync(scratch.path, displaced);
    symlinkSync(external, scratch.path);
    try {
      const blocked = releaseSddScratch(scratch);
      assert.equal(blocked.status, 'retained');
      assert.equal(readFileSync(protectedFile, 'utf8'), 'preserve');
    } finally {
      unlinkSync(scratch.path);
      renameSync(displaced, scratch.path);
      const released = releaseSddScratch(scratch);
      assert.equal(released.status, 'removed', released.reason);
      unlinkSync(protectedFile);
      rmdirSync(external);
      rmdirSync(root);
    }
  }
);

test(
  'retains a scratch containing a symlink and preserves its target',
  { skip: darwinOnly },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'sdd-scratch-project-'));
    const external = mkdtempSync(join(tmpdir(), 'sdd-scratch-external-'));
    const protectedFile = join(external, 'control');
    writeFileSync(protectedFile, 'preserve');
    const scratch = createSddScratch(root);
    const link = join(scratch.path, 'link');
    symlinkSync(external, link);
    try {
      const blocked = releaseSddScratch(scratch);
      assert.equal(blocked.status, 'retained');
      assert.equal(readFileSync(protectedFile, 'utf8'), 'preserve');
    } finally {
      unlinkSync(link);
      const released = releaseSddScratch(scratch);
      assert.equal(released.status, 'removed', released.reason);
      unlinkSync(protectedFile);
      rmdirSync(external);
      rmdirSync(root);
    }
  }
);
