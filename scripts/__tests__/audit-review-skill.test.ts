// @file: Tests for deterministic review-skill universality leak scanner.
// @consumers: node:test runner

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scanReviewSkillText } from '../audit-review-skill.ts';

describe('audit-review-skill', () => {
  it('flags known source-project identifiers and keeps clean universal rules', () => {
    const leaks = scanReviewSkillText(
      'sample.xml',
      'Rule derives from superapp flow: isMaxRestricted blocks the branch.'
    );
    assert.ok(leaks.some((l) => l.kind === 'source-project-token'));
    assert.ok(
      leaks.some((l) => l.token.includes('superapp') || l.token.includes('isMaxRestricted'))
    );

    const clean = scanReviewSkillText(
      'clean.xml',
      'A choice branch must leave a diagnostic trail; use the repository own logger.'
    );
    assert.deepStrictEqual(clean, []);
  });
});
