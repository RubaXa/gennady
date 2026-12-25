// @file: Derived index and query result types for the review-research knowledge graph.
// @consumers: inbox-research core, research CLI
// @tasks: N/A

import type { ReviewResearchNote } from './review-research-node.type.ts';

/** @purpose Posting statistics for one node and one normalized term. */
export type ReviewResearchTermPosting = {
  /** @purpose Term frequency per indexed field. */
  f: {
    /** @purpose Title occurrences. */
    title: number;
    /** @purpose Alias occurrences. */
    aliases: number;
    /** @purpose Tag occurrences. */
    tags: number;
    /** @purpose Summary occurrences. */
    summary: number;
    /** @purpose Body occurrences. */
    body: number;
  };
};

/** @purpose Term -> node posting map stored in the terms index. */
export type ReviewResearchTermsIndex = Record<string, Record<string, ReviewResearchTermPosting>>;

/** @purpose One directed edge in the derived graph. */
export type ReviewResearchEdge = {
  /** @purpose Source node ID. */
  from: string;
  /** @purpose Target node ID. */
  to: string;
  /** @purpose Relation predicate or `mentions` for bare wikilinks. */
  rel: string;
  /** @purpose Edge origin: typed frontmatter relation or inline wikilink. */
  kind: 'relation' | 'mention';
};

/** @purpose Derived graph adjacency lists. */
export type ReviewResearchLinksIndex = {
  /** @purpose Edges grouped by source ID. */
  forward: Record<string, ReviewResearchEdge[]>;
  /** @purpose Edges grouped by target ID. */
  backlinks: Record<string, ReviewResearchEdge[]>;
  /** @purpose Relation targets not present in the node set. */
  unresolved: ReviewResearchEdge[];
};

/** @purpose Summary counters stored in the derived stats index. */
export type ReviewResearchStats = {
  /** @purpose Number of indexed markdown note files. */
  files: number;
  /** @purpose Number of indexed notes. */
  nodes: number;
  /** @purpose Number of distinct normalized terms. */
  terms: number;
  /** @purpose Number of edges (typed + mentions). */
  edges: number;
  /** @purpose Nodes marked needs-review. */
  needsReview: number;
  /** @purpose Nodes marked deprecated. */
  deprecated: number;
  /** @purpose Nodes without external sources or origin. */
  withoutProvenance: number;
  /** @purpose Unresolved relation targets. */
  brokenLinks: number;
};

/** @purpose Manifest describing the generated index snapshot. */
export type ReviewResearchManifest = {
  /** @purpose Index schema version. */
  schemaVersion: number;
  /** @purpose Generation timestamp. */
  generatedAt: string;
  /** @purpose Hash over sorted file hashes (freshness check). */
  sourceHash: string;
  /** @purpose File-level hashes keyed by relative path. */
  files: Record<string, string>;
  /** @purpose Index counters. */
  counts: {
    /** @purpose Indexed markdown files. */
    files: number;
    /** @purpose Indexed nodes. */
    nodes: number;
    /** @purpose Distinct terms. */
    terms: number;
    /** @purpose Edges. */
    edges: number;
  };
};

/** @purpose Derived dynamic cluster over depersonalized knowledge nodes. */
export type ReviewResearchCluster = {
  /** @purpose Deterministic cluster id derived from member knowledge IDs. */
  id: string;
  /** @purpose Human-readable top terms label (recomputed on each index build). */
  label: string;
  /** @purpose Top distinctive terms shared by cluster members. */
  terms: string[];
  /** @purpose Knowledge node IDs in this cluster. */
  knowledgeIds: string[];
  /** @purpose Precedent/case IDs linked to members of this cluster. */
  precedentIds: string[];
  /** @purpose Source node IDs linked to members/precedents of this cluster. */
  sourceIds: string[];
};

/** @purpose Fully loaded derived index. */
export type ReviewResearchIndex = {
  /** @purpose Snapshot manifest. */
  manifest: ReviewResearchManifest;
  /** @purpose Notes keyed by stable ID. */
  notes: Record<string, ReviewResearchNote>;
  /** @purpose Inverted term index. */
  terms: ReviewResearchTermsIndex;
  /** @purpose Graph adjacency index. */
  links: ReviewResearchLinksIndex;
  /** @purpose Tag -> node IDs. */
  byTag: Record<string, string[]>;
  /** @purpose Type -> node IDs. */
  byType: Record<string, string[]>;
  /** @purpose Dynamic clusters derived from knowledge nodes. */
  clusters: ReviewResearchCluster[];
  /** @purpose Summary counters. */
  stats: ReviewResearchStats;
};

/** @purpose One deterministic search hit. */
export type ReviewResearchSearchHit = {
  /** @purpose Stable node ID. */
  id: string;
  /** @purpose Node type. */
  type: string;
  /** @purpose Node title. */
  title: string;
  /** @purpose Lifecycle status. */
  status: string;
  /** @purpose Confidence level. */
  confidence: string;
  /** @purpose Deterministic relevance score. */
  score: number;
  /** @purpose Relative markdown path. */
  path: string;
  /** @purpose Short claim/summary. */
  gist: string;
  /** @purpose Normalized tags. */
  tags: string[];
  /** @purpose Aliases. */
  aliases: string[];
  /** @purpose Terms that matched the query. */
  matchedTerms: string[];
  /** @purpose Indexed fields with matches. */
  matchedFields: string[];
  /** @purpose Deterministic explanation of why the hit matched. */
  why: string;
  /** @purpose Number of attached external sources. */
  sourcesCount: number;
  /** @purpose Research content date when tracked. */
  researched?: string;
  /** @purpose Last verification date when tracked. */
  verified?: string;
};

/** @purpose Search options accepted by the core search API. */
export type ReviewResearchSearchOptions = {
  /** @purpose Maximum number of hits. */
  limit?: number;
  /** @purpose Tag filter values (AND semantics: node must carry every tag). */
  tags?: string[];
  /** @purpose Type filter values (OR semantics: node type matches any listed value). */
  types?: string[];
  /** @purpose Status filter values (OR semantics: node status matches any listed value). */
  statuses?: string[];
  /** @purpose Confidence filter values (OR semantics: node confidence matches any listed value). */
  confidences?: string[];
  /** @purpose Relation predicate filter (AND: node must have a relation with this predicate). */
  relation?: string;
  /** @purpose Include graph neighbors in hit payload. */
  neighbors?: boolean;
  /** @purpose Search scope: knowledge by default, precedents/sources/all explicitly. */
  scope?: 'knowledge' | 'all' | 'precedents' | 'sources';
};

/** @purpose One neighbor in a graph traversal. */
export type ReviewResearchNeighbor = {
  /** @purpose Neighbor node ID. */
  id: string;
  /** @purpose Neighbor title. */
  title: string;
  /** @purpose Neighbor type. */
  type: string;
  /** @purpose Relation predicate (or mentions). */
  rel: string;
  /** @purpose Traversal direction. */
  direction: 'outgoing' | 'incoming';
  /** @purpose Hop depth. */
  depth: number;
};

/** @purpose Result of deterministic search. */
export type ReviewResearchSearchResult = {
  /** @purpose Raw query. */
  query: string;
  /** @purpose Normalized query terms. */
  terms: string[];
  /** @purpose Terms expanded through taxonomy/aliases. */
  expandedTerms: Record<string, string[]>;
  /** @purpose Phrase query when present. */
  phrase?: string;
  /** @purpose Matching mode actually used. */
  mode: 'all' | 'any' | 'fuzzy' | 'filter';
  /** @purpose Scope actually searched. */
  scope?: 'knowledge' | 'all' | 'precedents' | 'sources';
  /** @purpose Total matching notes before limit. */
  total: number;
  /** @purpose Returned hits. */
  hits: Array<ReviewResearchSearchHit & { neighbors?: ReviewResearchNeighbor[] }>;
  /** @purpose Query terms that found no note. */
  missingTerms: string[];
  /** @purpose True when fuzzy fallback expanded terms. */
  fuzzy: boolean;
};

/** @purpose Compact brief returned to the orchestrator/research gate. */
export type ReviewResearchBrief = {
  /** @purpose Original question/query. */
  query: string;
  /** @purpose Normalized query terms. */
  normalizedTerms: string[];
  /** @purpose Total matching notes. */
  matched: number;
  /** @purpose Aggregate confidence derived deterministically. */
  confidence: 'high' | 'medium' | 'low';
  /** @purpose Coverage diagnostics. */
  coverage: {
    /** @purpose Query terms covered by at least one note. */
    coveredTerms: string[];
    /** @purpose Query terms missing from the base. */
    missingTerms: string[];
    /** @purpose Matched nodes needing review. */
    staleIds: string[];
    /** @purpose Total notes in the base. */
    totalNodes: number;
  };
  /** @purpose Compressed matched claims under the token budget. */
  summary: Array<{
    /** @purpose Stable node ID. */
    id: string;
    /** @purpose Node title. */
    title: string;
    /** @purpose Node type. */
    type: string;
    /** @purpose Compressed claim text. */
    claim: string;
    /** @purpose Confidence level. */
    confidence: string;
    /** @purpose Lifecycle status. */
    status: string;
    /** @purpose Attached source count. */
    sources: number;
    /** @purpose Search relevance score. */
    score: number;
    /** @purpose Relative markdown path. */
    path: string;
    /** @purpose Research date used for freshness. */
    researched?: string;
    /** @purpose Non-aggressive freshness verdict. */
    freshness?: 'fresh' | 'verify' | 'stale' | 'unknown';
    /** @purpose Age in days used for freshness. */
    ageDays?: number | null;
    /** @purpose Machine-readable freshness reasons. */
    freshnessReasons?: string[];
  }>;
  /** @purpose Neighbor nodes around top hits. */
  neighbors: ReviewResearchNeighbor[];
  /** @purpose Dynamic clusters touched by matched knowledge nodes. */
  clusters: ReviewResearchCluster[];
  /** @purpose Precedent references linked to matched knowledge nodes (evidence/history). */
  precedents: Array<{
    id: string;
    title: string;
    ref?: string;
    topic?: string;
    path: string;
  }>;
  /** @purpose Suggested topics to deepen or research honestly. */
  suggestedResearchTopics: string[];
  /** @purpose Exact commands/paths to retrieve full details. */
  howToGet: Array<{ what: string; cmd?: string; path?: string }>;
  /** @purpose Number of hits omitted by token budget. */
  truncatedCount: number;
  /** @purpose Rough token estimate for the compact summary. */
  estimatedTokens: number;
  /** @purpose Operator-facing compact markdown block. */
  summaryText: string;
};

/** @purpose Validation error/warning entry. */
export type ReviewResearchIssue = {
  /** @purpose Severity. */
  severity: 'error' | 'warning';
  /** @purpose Stable issue code. */
  code: string;
  /** @purpose Offending file path when applicable. */
  path?: string;
  /** @purpose Human-readable explanation. */
  message: string;
};

/** @purpose Validation result for the markdown graph. */
export type ReviewResearchValidationResult = {
  /** @purpose True when there are no error-severity issues. */
  ok: boolean;
  /** @purpose All issues. */
  issues: ReviewResearchIssue[];
  /** @purpose Error count. */
  errors: number;
  /** @purpose Warning count. */
  warnings: number;
  /** @purpose Index stats (when available). */
  stats?: ReviewResearchStats;
};

/** @purpose Result of add/upsert/link/ingest mutations. */
export type ReviewResearchMutationResult = {
  /** @purpose Operation outcome. */
  ok: boolean;
  /** @purpose Action performed. */
  action: 'created' | 'updated' | 'linked' | 'ingested' | 'imported' | 'unchanged';
  /** @purpose Stable node ID(s). */
  ids: string[];
  /** @purpose Relative file path(s). */
  paths: string[];
  /** @purpose Optional created/updated node summaries. */
  nodes?: Array<{ id: string; action: string; title: string; path: string }>;
  /** @purpose Already existing ID when deduplication matched. */
  deduplicatedBy?: string;
  /** @purpose Number of sources ingested/imported. */
  sources?: number;
  /** @purpose Topic IDs skipped because their blocks were still scaffold/placeholder text. */
  skippedTopics?: string[];
  /** @purpose Exact command to retrieve compact details later. */
  howToGet?: string[];
};
