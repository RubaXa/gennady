// @file: Data model for the persistent markdown review-research knowledge graph.
// @consumers: inbox-research core, research CLI, agent-inbox review research gate
// @tasks: N/A

/** @purpose Supported graph node types with stable ID prefixes and storage folders. */
export type ReviewResearchNodeType =
  | 'concept'
  | 'pattern'
  | 'pitfall'
  | 'practice'
  | 'source'
  | 'case'
  | 'decision'
  | 'map';

/** @purpose Lifecycle status of a knowledge node. */
export type ReviewResearchStatus = 'active' | 'needs-review' | 'deprecated';

/** @purpose Confidence level of a knowledge claim. */
export type ReviewResearchConfidence = 'high' | 'medium' | 'low';

/** @purpose Typed edge from one node to another stable node ID. */
export type ReviewResearchRelation = {
  /** @purpose Relation predicate from taxonomy (supports, contradicts, depends_on, ...). */
  rel: string;
  /** @purpose Target node ID. */
  to: string;
};

/** @purpose External source attached to a node. */
export type ReviewResearchSource = {
  /** @purpose Source URL when the source is online. */
  url?: string;
  /** @purpose Human-readable source title. */
  title?: string;
  /** @purpose Publication/access date (ISO or YYYY-MM-DD). */
  date?: string;
  /** @purpose Free-form provenance note. */
  note?: string;
};

/** @purpose Provenance of a node created/updated by a research track. */
export type ReviewResearchOrigin = {
  /** @purpose MR reference that produced the knowledge. */
  mr?: string;
  /** @purpose Report/research artifact path. */
  report?: string;
  /** @purpose Research topic ID (T-01, ...). */
  topic?: string;
  /** @purpose Run timestamp or worker ID. */
  run?: string;
  /** @purpose Worker identity when supplied. */
  worker?: string;
  /** @purpose Local repository root used while researching (for stale-code checks). */
  repo?: string;
  /** @purpose Repository commit SHA observed while researching. */
  commit?: string;
};

/** @purpose Parsed frontmatter of a markdown node. */
export type ReviewResearchFrontmatter = {
  /** @purpose Schema version of the node frontmatter. */
  schema?: number;
  /** @purpose Stable node ID (PAT-0001, SRC-0001, ...). */
  id: string;
  /** @purpose Node type. */
  type: ReviewResearchNodeType;
  /** @purpose Lifecycle status. */
  status: ReviewResearchStatus;
  /** @purpose Human-readable title. */
  title: string;
  /** @purpose Search aliases (RU/EN synonyms, abbreviations). */
  aliases: string[];
  /** @purpose Normalized topic tags. */
  tags: string[];
  /** @purpose Claim confidence. */
  confidence: ReviewResearchConfidence;
  /** @purpose Typed graph relations. */
  relations: ReviewResearchRelation[];
  /** @purpose External sources backing the node. */
  sources: ReviewResearchSource[];
  /** @purpose Origin/provenance metadata. */
  origin: ReviewResearchOrigin;
  /** @purpose Creation timestamp. */
  created?: string;
  /** @purpose Last update timestamp. */
  updated?: string;
  /** @purpose Date/time when the research content was produced or last materially changed. */
  researched?: string;
  /** @purpose Date/time when freshness/actuality was last verified without rewriting content. */
  verified?: string;
};

/** @purpose In-memory representation of one parsed markdown node. */
export type ReviewResearchNote = ReviewResearchFrontmatter & {
  /** @purpose Path relative to the research root, POSIX separators. */
  path: string;
  /** @purpose Markdown body after frontmatter. */
  body: string;
  /** @purpose Deterministic content hash of the source file. */
  contentHash: string;
  /** @purpose Short claim extracted from the summary `##` section (for compact briefs). */
  summary: string;
  /** @purpose Heading line anchors for navigation. */
  headings: Array<{ heading: string; line: number }>;
};

/** @purpose Input accepted by node add/upsert commands. */
export type ReviewResearchNodeInput = {
  /** @purpose Optional explicit ID (validated against type prefix). */
  id?: string;
  /** @purpose Node type. */
  type?: ReviewResearchNodeType;
  /** @purpose Lifecycle status. */
  status?: ReviewResearchStatus;
  /** @purpose Title. */
  title?: string;
  /** @purpose Search aliases. */
  aliases?: string[];
  /** @purpose Topic tags. */
  tags?: string[];
  /** @purpose Confidence. */
  confidence?: ReviewResearchConfidence;
  /** @purpose Typed relations. */
  relations?: ReviewResearchRelation[];
  /** @purpose External sources. */
  sources?: ReviewResearchSource[];
  /** @purpose Provenance metadata. */
  origin?: ReviewResearchOrigin;
  /** @purpose Explicit research date/time (ISO). */
  researched?: string;
  /** @purpose Explicit verification date/time (ISO). */
  verified?: string;
  /** @purpose Short summary for the summary section. */
  summary?: string;
  /** @purpose Section overrides keyed by heading text (without `## `). */
  sections?: Record<string, string>;
  /** @purpose Full markdown body override when supplied explicitly. */
  body?: string;
};
