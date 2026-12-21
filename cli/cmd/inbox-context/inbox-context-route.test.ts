// @file: Unit tests for inbox-context startup route resolution.
// @consumers: node:test runner

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveInboxRoute } from './inbox-context-route.logic.ts';

const base = {
  lastReviewedHeadSha: '1111111111111111111111111111111111111111',
  headChanged: { kind: 'fast_forward', newCommitCount: 2 },
  worktreePath: '/tmp/wt',
  worktreeBase: '2222222222222222222222222222222222222222',
  webUrl: 'https://gitlab.example.com/group/proj/-/merge_requests/10',
  ref: 'group/proj!10',
  reviewPlanRequired: true,
};

describe('resolveInboxRoute', () => {
  it('reviewer delta review routes to update_review_delta with lastReviewedHeadSha base', () => {
    const r = resolveInboxRoute({ ...base, myRole: 'reviewer', stage: 'reply_needed' });
    assert.strictEqual(r.intent, 'update_review_delta');
    assert.strictEqual(r.reviewBaseSha, base.lastReviewedHeadSha);
    assert.ok(r.directives.some((d) => d.includes('update-review.directive.xml')));
    assert.ok(
      r.nextCommands.some(
        (c) => c.includes(`--base ${base.lastReviewedHeadSha}`) && c.includes('--scaffold')
      )
    );
  });

  it('author delta self-review routes to author_delta_self_review', () => {
    const r = resolveInboxRoute({ ...base, myRole: 'author', stage: 'reply_needed' });
    assert.strictEqual(r.intent, 'author_delta_self_review');
    assert.strictEqual(r.reviewBaseSha, base.lastReviewedHeadSha);
    assert.ok(r.directives.some((d) => d.includes('author-handoff.directive.xml')));
  });

  it('reviewer reply-only without delta routes to reply_factcheck', () => {
    const r = resolveInboxRoute({
      ...base,
      myRole: 'reviewer',
      stage: 'reply_needed',
      headChanged: { kind: 'none', newCommitCount: 0 },
      reviewPlanRequired: false,
    });
    assert.strictEqual(r.intent, 'reply_factcheck');
    assert.strictEqual(r.reviewBaseSha, base.worktreeBase);
    assert.deepStrictEqual(r.directives, ['ai/directives/agent-inbox/posting-rules.directive.xml']);
  });

  it('first reviewer pass routes to review_full with scaffold command', () => {
    const r = resolveInboxRoute({
      ...base,
      myRole: 'reviewer',
      stage: 'review_needed',
      headChanged: { kind: 'none', newCommitCount: 0 },
      lastReviewedHeadSha: null,
    });
    assert.strictEqual(r.intent, 'review_full');
    assert.strictEqual(r.reviewBaseSha, base.worktreeBase);
    assert.ok(r.nextCommands.some((c) => c.includes('--scaffold')));
  });

  it('mentioned reply-only without plan does not force review scaffold', () => {
    const r = resolveInboxRoute({
      ...base,
      myRole: 'mentioned',
      stage: 'reply_needed',
      headChanged: { kind: 'none', newCommitCount: 0 },
      lastReviewedHeadSha: null,
      reviewPlanRequired: false,
    });
    assert.strictEqual(r.intent, 'reply_factcheck');
    assert.ok(!r.nextCommands.some((c) => c.includes('--scaffold')));
  });

  it('author/reviewer delta with reviewPlanRequired:false falls back to reply_factcheck without scaffold', () => {
    for (const myRole of ['author', 'reviewer']) {
      const r = resolveInboxRoute({
        ...base,
        myRole,
        stage: 'review_needed',
        reviewPlanRequired: false,
      });
      assert.strictEqual(r.intent, 'reply_factcheck');
      assert.ok(!r.nextCommands.some((c) => c.includes('--scaffold')));
    }
  });
});
