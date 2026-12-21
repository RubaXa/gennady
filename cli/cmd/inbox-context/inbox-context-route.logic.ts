// @file: Pure startup router for inbox-context — maps role/stage/head signals to a deterministic
//   route, trusted review base, route directives and next commands so the agent does not guess.
// @consumers: inbox-context.cmd

/** @purpose Deterministic startup route derived from MR context signals. */
export type InboxStartupRoute = {
  /** @purpose Route intent token, e.g. `update_review_delta`, `reply_factcheck`, `review_full`. */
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
  /** @purpose `myRole` from MR context. */
  myRole: string | null;
  /** @purpose Discussion stage from MR context. */
  stage: string | null;
  /** @purpose `headChanged` kind/count or null. */
  headChanged: { kind?: string; newCommitCount?: number } | null;
  /** @purpose Whether MR context requires a review plan. */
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
};

/**
 * @purpose Resolve one deterministic startup route from MR context signals.
 * @param input Role, stage, head-change and path facts from inbox-context.
 * @returns Route intent, review base, directives to load and exact next commands.
 */
export function resolveInboxRoute(input: InboxRouteInput): InboxStartupRoute {
  const cli = 'npx tsx ~/Developer/gennady/cli/gennady.ts';
  const wt = input.worktreePath || '<worktree>';
  const url = input.webUrl || '<webUrl>';
  const ref = input.ref || '<ref>';
  const deltaBase =
    input.lastReviewedHeadSha && input.headChanged?.kind === 'fast_forward'
      ? input.lastReviewedHeadSha
      : '';
  const base = deltaBase || input.worktreeBase || '';

  const replyStage = input.stage === 'reply_needed' || input.stage === 'awaiting_reply';

  if (input.myRole === 'author') {
    if (deltaBase && input.reviewPlanRequired && input.worktreePath) {
      return {
        intent: 'author_delta_self_review',
        reviewBaseSha: deltaBase,
        directives: [
          'ai/directives/agent-inbox/update-review.directive.xml',
          'ai/directives/agent-inbox/author-handoff.directive.xml',
        ],
        nextCommands: [
          `${cli} vcs-discussions --url ${url} --all --json-file`,
          `${cli} inbox-review-plan --path ${wt} --base ${deltaBase} --scaffold --ref ${ref}`,
        ],
      };
    }
    if (replyStage || !input.reviewPlanRequired || !input.worktreePath) {
      return {
        intent: 'reply_factcheck',
        reviewBaseSha: base || null,
        directives: ['ai/directives/agent-inbox/posting-rules.directive.xml'],
        nextCommands: [`${cli} vcs-discussions --url ${url} --all --json-file`],
      };
    }
    return {
      intent: 'author_self_review',
      reviewBaseSha: base || null,
      directives: [
        'ai/directives/agent-inbox/inbox-flow.directive.xml',
        'ai/directives/agent-inbox/author-handoff.directive.xml',
      ],
      nextCommands: base
        ? [`${cli} inbox-review-plan --path ${wt} --base ${base} --scaffold --ref ${ref}`]
        : [`${cli} vcs-discussions --url ${url} --all --json-file`],
    };
  }

  if (input.myRole === 'reviewer') {
    if (deltaBase && input.reviewPlanRequired && input.worktreePath) {
      return {
        intent: 'update_review_delta',
        reviewBaseSha: deltaBase,
        directives: [
          'ai/directives/agent-inbox/update-review.directive.xml',
          'ai/directives/agent-inbox/posting-rules.directive.xml',
        ],
        nextCommands: [
          `${cli} vcs-discussions --url ${url} --all --json-file`,
          `${cli} inbox-review-plan --path ${wt} --base ${deltaBase} --scaffold --ref ${ref}`,
        ],
      };
    }
    if (replyStage || !input.reviewPlanRequired || !input.worktreePath) {
      return {
        intent: 'reply_factcheck',
        reviewBaseSha: base || null,
        directives: ['ai/directives/agent-inbox/posting-rules.directive.xml'],
        nextCommands: [`${cli} vcs-discussions --url ${url} --all --json-file`],
      };
    }
    return {
      intent: 'review_full',
      reviewBaseSha: base || null,
      directives: ['ai/directives/agent-inbox/inbox-flow.directive.xml'],
      nextCommands: base
        ? [`${cli} inbox-review-plan --path ${wt} --base ${base} --scaffold --ref ${ref}`]
        : [],
    };
  }

  if (replyStage || !input.reviewPlanRequired || !input.worktreePath) {
    return {
      intent: 'reply_factcheck',
      reviewBaseSha: base || null,
      directives: ['ai/directives/agent-inbox/posting-rules.directive.xml'],
      nextCommands: [`${cli} vcs-discussions --url ${url} --all --json-file`],
    };
  }
  return {
    intent: 'review_full',
    reviewBaseSha: base || null,
    directives: ['ai/directives/agent-inbox/inbox-flow.directive.xml'],
    nextCommands: base
      ? [`${cli} inbox-review-plan --path ${wt} --base ${base} --scaffold --ref ${ref}`]
      : [],
  };
}
