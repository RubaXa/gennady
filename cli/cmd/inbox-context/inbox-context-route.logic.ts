// @file: Pure startup router for inbox-context — maps role/stage/head signals to a deterministic
//   review route, trusted review base, route directives and next commands so the agent does not guess.
// @consumers: inbox-context.cmd

/** @purpose Deterministic startup route derived from MR context signals. */
export type InboxStartupRoute = {
  /** @purpose Route intent token, e.g. `update_review_delta`, `review_full`. */
  intent: string;
  /** @purpose Authoritative base SHA for the next review step, or null when no diff is needed. */
  reviewBaseSha: string | null;
  /** @purpose Directive files relevant to this route (load only these first). */
  directives: string[];
  /** @purpose Exact next CLI commands in execution order. */
  nextCommands: string[];
};

/** @purpose Inputs for `resolveInboxRoute` from assembled MR context. */
export type InboxRouteInput = {
  /** @purpose `myRole` from MR context (author or reviewer; unknown defaults to reviewer). */
  myRole: string | null;
  /** @purpose Discussion stage from MR context (informational; never disables review). */
  stage: string | null;
  /** @purpose `headChanged` kind/count or null. */
  headChanged: { kind?: string; newCommitCount?: number } | null;
  /** @purpose Whether MR context requires a review plan (explicit MR URL always reviews). */
  reviewPlanRequired: boolean;
  /** @purpose Last reviewed head SHA from registry, if any. */
  lastReviewedHeadSha?: string | null;
  /** @purpose Absolute local worktree path. */
  worktreePath?: string;
  /** @purpose Local merge-base / diff base of the current MR. */
  worktreeBase?: string;
  /** @purpose MR web URL for CLI commands. */
  webUrl?: string;
  /** @purpose MR ref (`group/project!iid`) for CLI commands. */
  ref?: string;
  /** @purpose Force a fresh full review, ignoring a previous delta snapshot. */
  forceReview?: boolean;
  /** @purpose CLI invocation prefix (absolute node/tsx command when available). */
  cliCommand?: string;
};

/**
 * @purpose Resolve one deterministic startup route from MR context signals.
 * @invariant Explicit MR context always routes to full or delta review; there is no reply-only fast track.
 * @param input Role, stage, head-change and path facts from inbox-context.
 * @returns Route intent, review base, directives to load and exact next commands.
 */
export function resolveInboxRoute(input: InboxRouteInput): InboxStartupRoute {
  const cli = input.cliCommand ?? 'npx tsx ~/Developer/gennady/cli/gennady.ts';
  const wt = input.worktreePath || '<worktree>';
  const url = input.webUrl || '<webUrl>';
  const ref = input.ref || '<ref>';
  const deltaBase =
    !input.forceReview && input.lastReviewedHeadSha && input.headChanged?.kind === 'fast_forward'
      ? input.lastReviewedHeadSha
      : '';
  const base = input.worktreeBase || '';
  const discussionsCommand = `${cli} vcs-discussions --url ${url} --all --json-file`;
  const scaffoldCommand = (reviewBase: string): string =>
    `${cli} inbox-review-plan --path ${wt} --base ${reviewBase} --ref ${ref} --scaffold`;
  const canDelta = Boolean(deltaBase && input.worktreePath && !input.forceReview);

  if (input.myRole === 'author') {
    if (canDelta) {
      return {
        intent: 'author_delta_self_review',
        reviewBaseSha: deltaBase,
        directives: [
          'ai/directives/agent-inbox/update-review.directive.xml',
          'ai/directives/agent-inbox/author-handoff.directive.xml',
        ],
        nextCommands: [discussionsCommand, scaffoldCommand(deltaBase)],
      };
    }
    return {
      intent: 'author_self_review',
      reviewBaseSha: base || null,
      directives: [
        'ai/directives/agent-inbox/inbox-flow.directive.xml',
        'ai/directives/agent-inbox/author-handoff.directive.xml',
      ],
      nextCommands: base ? [scaffoldCommand(base)] : [],
    };
  }

  if (canDelta) {
    return {
      intent: 'update_review_delta',
      reviewBaseSha: deltaBase,
      directives: [
        'ai/directives/agent-inbox/update-review.directive.xml',
        'ai/directives/agent-inbox/posting-rules.directive.xml',
      ],
      nextCommands: [discussionsCommand, scaffoldCommand(deltaBase)],
    };
  }
  return {
    intent: 'review_full',
    reviewBaseSha: base || null,
    directives: ['ai/directives/agent-inbox/inbox-flow.directive.xml'],
    nextCommands: base ? [discussionsCommand, scaffoldCommand(base)] : [discussionsCommand],
  };
}
