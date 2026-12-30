// @file: Pure classifier of an MR's stage from its discussion notes + my identity.
// @consumers: inbox.cmd
// @tasks: N/A

import type { VcsActionableRole } from '../../../../../services/vcs-client/entities/vcs-actionable-mr.type.ts';

/** @purpose Actionable stage of an MR derived from discussion state. */
export type MrStage = 'review_needed' | 'reply_needed' | 'awaiting_reply' | 'idle';

/** @purpose Minimal note shape we read from GitLab discussions. */
export type RawNote = {
  /** @purpose Note author */
  author?: { username?: string } | null;
  /** @purpose System-generated note (status change, etc.) — ignored for stage */
  system?: boolean;
  /** @purpose Creation timestamp */
  created_at?: string;
  /** @purpose Last-update timestamp */
  updated_at?: string;
  /** @purpose Note text */
  body?: string;
};

type RawDiscussion = { notes?: RawNote[] | null };

const SERVICE_ACCOUNT_RE = /^(?:svc[-_.]|bot[-_.])|(?:^|[-_.])bot(?:[-_.]|$)|\[bot\]|securitygate/i;

/**
 * @purpose Detect service/bot accounts whose informational notes must not drive human stage/actions.
 * @param [username] VCS note author username.
 * @returns true for service/bot accounts (svc-prefixed, bot-like usernames, securitygate).
 */
export function isServiceAccount(username?: string | null): boolean {
  if (!username) return false;
  return SERVICE_ACCOUNT_RE.test(username.trim());
}

function humanNotes(notes: RawNote[]): RawNote[] {
  return notes.filter((n) => !n.system && !isServiceAccount(n.author?.username));
}

/** @purpose One note the user still needs to respond to. */
export type OpenNote = {
  /** @purpose Author username */
  author: string;
  /** @purpose Timestamp of the note */
  at: string;
  /** @purpose Note text */
  body: string;
};

/** @purpose Assembled context for acting on one MR. */
export type WorkPacket = {
  /** @purpose Computed stage */
  stage: MrStage;
  /** @purpose My role on the MR */
  role: VcsActionableRole | null;
  /** @purpose Whether this is a first review (no notes from me yet) */
  needsReview: boolean;
  /** @purpose Notes by others awaiting my response */
  openNotes: OpenNote[];
};

/**
 * @purpose Flatten GitLab discussions (unknown[]) into a flat list of notes.
 * @param discussions Raw discussions array from the VCS client.
 * @returns Flat list of notes.
 * @consumer classifyMrStage
 */
export function flattenNotes(discussions: unknown[]): RawNote[] {
  return (discussions as RawDiscussion[]).flatMap((d) => d?.notes ?? []);
}

/**
 * @purpose Classify MR stage from discussion notes — review_needed, reply_needed, awaiting_reply, idle. Silent commits after my last note trigger reply_needed.
 * @param notes Flattened discussion notes.
 * @param myLogin My GitLab username.
 * @param role My role on the MR.
 * @param [forceReview] When true, force `review_needed` regardless of discussion state — enables re-review, double review, fresh adversarial pass.
 * @returns Stage: review_needed, reply_needed, awaiting_reply, or idle.
 * @consumer inbox.cmd
 */
export function classifyMrStage(
  notes: RawNote[],
  myLogin: string,
  role: VcsActionableRole | null,
  forceReview = false
): MrStage {
  if (forceReview) return 'review_needed';
  const ts = (n: RawNote) => Date.parse(n.updated_at ?? n.created_at ?? '') || 0;
  const real = humanNotes(notes);
  const mine = real.filter((n) => n.author?.username === myLogin);
  const others = real.filter((n) => n.author?.username && n.author.username !== myLogin);

  const myLast = mine.length > 0 ? Math.max(...mine.map(ts)) : null;
  const otherLast = others.length > 0 ? Math.max(...others.map(ts)) : null;

  // A reviewer who has not said anything yet still owes a first review.
  if (role === 'reviewer' && myLast === null) return 'review_needed';
  // Someone wrote after me (or I never replied) → the ball is in my court.
  if (otherLast !== null && (myLast === null || otherLast > myLast)) return 'reply_needed';

  // System notes about new commits after my last note → the author pushed code
  // without commenting; treat as needing my attention.
  if (myLast !== null) {
    const hasNewSystemActivity = notes
      .filter((n) => n.system && n.body)
      .some((n) => {
        const t = ts(n);
        return t > myLast && /added \d+ commit/.test(n.body ?? '');
      });
    if (hasNewSystemActivity) return 'reply_needed';
  }

  // I spoke last → waiting on others.
  if (myLast !== null) return 'awaiting_reply';
  return 'idle';
}

/**
 * @purpose Username of the most recent non-system note author (who replied last).
 * @param notes Flattened discussion notes.
 * @returns Last author's username, or empty string when there are no real notes.
 * @consumer inbox.cmd
 */
export function lastNoteAuthor(notes: RawNote[]): string {
  const ts = (n: RawNote) => Date.parse(n.updated_at ?? n.created_at ?? '') || 0;
  const real = humanNotes(notes).filter((n) => n.author?.username);
  if (real.length === 0) return '';
  return real.reduce((a, b) => (ts(b) >= ts(a) ? b : a)).author?.username ?? '';
}

/**
 * @purpose Assemble context for acting on MR: stage plus notes from others I must answer (after my last note, or all if I never spoke).
 * @param notes Flattened discussion notes.
 * @param myLogin My GitLab username.
 * @param role My role on the MR.
 * @param [forceReview] When true, force `review_needed` regardless of discussion state.
 * @returns Work packet with stage, role, review flag, and open notes.
 * @consumer inbox.cmd
 */
export function buildWorkPacket(
  notes: RawNote[],
  myLogin: string,
  role: VcsActionableRole | null,
  forceReview = false
): WorkPacket {
  const ts = (n: RawNote) => Date.parse(n.updated_at ?? n.created_at ?? '') || 0;
  const real = humanNotes(notes);
  const mine = real.filter((n) => n.author?.username === myLogin);
  const myLast = mine.length > 0 ? Math.max(...mine.map(ts)) : null;

  const openNotes: OpenNote[] = real
    .filter((n) => n.author?.username && n.author.username !== myLogin)
    .filter((n) => myLast === null || ts(n) > myLast)
    .map((n) => ({
      author: n.author?.username ?? '',
      at: n.updated_at ?? n.created_at ?? '',
      body: n.body ?? '',
    }));

  const stage = classifyMrStage(notes, myLogin, role, forceReview);
  return { stage, role, needsReview: stage === 'review_needed', openNotes };
}
