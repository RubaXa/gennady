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
    assert.ok(r.nextCommands.some((c) => c.includes('vcs-discussions')));
    assert.ok(
      r.nextCommands.some(
        (c) => c.includes(`--base ${base.lastReviewedHeadSha}`) && c.includes('--scaffold')
      )
    );
  });

  it('forceReview ignores delta and routes to fresh review_full from worktreeBase', () => {
    const r = resolveInboxRoute({
      ...base,
      myRole: 'reviewer',
      stage: 'reply_needed',
      forceReview: true,
    });
    assert.strictEqual(r.intent, 'review_full');
    assert.strictEqual(r.reviewBaseSha, base.worktreeBase);
    assert.ok(r.nextCommands.some((c) => c.includes(`--base ${base.worktreeBase}`)));
    assert.ok(!r.nextCommands.some((c) => c.includes(base.lastReviewedHeadSha)));
  });

  it('author delta self-review routes to author_delta_self_review', () => {
    const r = resolveInboxRoute({ ...base, myRole: 'author', stage: 'reply_needed' });
    assert.strictEqual(r.intent, 'author_delta_self_review');
    assert.strictEqual(r.reviewBaseSha, base.lastReviewedHeadSha);
    assert.ok(r.directives.some((d) => d.includes('author-handoff.directive.xml')));
    assert.ok(r.nextCommands.some((c) => c.includes('--scaffold')));
  });

  it('explicit MR URL always routes to review_full, even for reply_needed bot-only context', () => {
    const r = resolveInboxRoute({
      ...base,
      myRole: 'reviewer',
      stage: 'reply_needed',
      headChanged: { kind: 'none', newCommitCount: 0 },
      lastReviewedHeadSha: null,
      reviewPlanRequired: true,
    });
    assert.strictEqual(r.intent, 'review_full');
    assert.strictEqual(r.reviewBaseSha, base.worktreeBase);
    assert.deepStrictEqual(r.directives, ['ai/directives/agent-inbox/inbox-flow.directive.xml']);
    assert.ok(r.nextCommands.some((c) => c.includes('vcs-discussions')));
    assert.ok(r.nextCommands.some((c) => c.includes('--scaffold')));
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

  it('legacy mentioned/unknown role falls back to reviewer and still reviews', () => {
    const r = resolveInboxRoute({
      ...base,
      myRole: 'mentioned',
      stage: 'reply_needed',
      headChanged: { kind: 'none', newCommitCount: 0 },
      lastReviewedHeadSha: null,
      reviewPlanRequired: true,
    });
    assert.strictEqual(r.intent, 'review_full');
    assert.ok(r.nextCommands.some((c) => c.includes('--scaffold')));
  });

  it('injects the provided absolute CLI command into nextCommands', () => {
    const r = resolveInboxRoute({
      ...base,
      myRole: 'reviewer',
      stage: 'review_needed',
      headChanged: { kind: 'none', newCommitCount: 0 },
      lastReviewedHeadSha: null,
      cliCommand: '"/opt/node" "/repo/node_modules/tsx/dist/cli.mjs" "/repo/cli/gennady.ts"',
    });
    assert.ok(r.nextCommands.every((c) => c.startsWith('"/opt/node"')));
  });
});
