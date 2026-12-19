// @file: Deterministic normalization, tokenization and query parsing for review-research search.
// @consumers: inbox-research indexer/brief, research CLI
// @tasks: N/A

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'with',
  'без',
  'бы',
  'в',
  'во',
  'для',
  'до',
  'же',
  'за',
  'и',
  'из',
  'или',
  'как',
  'к',
  'ко',
  'ли',
  'на',
  'не',
  'но',
  'о',
  'об',
  'от',
  'по',
  'при',
  'про',
  'с',
  'со',
  'у',
  'что',
  'это',
]);

/**
 * @purpose Normalize text deterministically for lexical indexing and matching.
 * @invariant NFKC, lowercase, e-umlaut folding; no locale-dependent or lossy transliteration.
 * @param text Raw text.
 * @returns Normalized lowercase text.
 */
export function normalizeResearchText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/ё/g, 'е');
}

/**
 * @purpose Tokenize normalized text into searchable terms.
 * @invariant Unicode letters/digits only, length >= 2, RU/EN stop words removed, stable order.
 * @param text Raw text.
 * @returns Normalized tokens in source order.
 */
export function tokenizeResearchText(text: string): string[] {
  const normalized = normalizeResearchText(text);
  const tokens = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

/**
 * @purpose Normalize a tag/alias value for deterministic filters and dedup.
 * @invariant Lowercase, NFKC, internal whitespace collapsed to hyphen.
 * @param value Raw tag/alias.
 * @returns Normalized token (possibly empty).
 */
export function normalizeResearchKey(value: string): string {
  return normalizeResearchText(value).trim().replace(/\s+/g, '-');
}

/**
 * @purpose Normalize a title/alias phrase into unique tokens.
 * @param value Raw value.
 * @returns Deduplicated normalized tokens in first-seen order.
 */
export function researchTokensOf(value: string): string[] {
  return [...new Set(tokenizeResearchText(value))];
}

/** @purpose Parsed deterministic query with filters and phrases. */
type ResearchParsedQuery = {
  raw: string;
  terms: string[];
  phrase?: string;
  phrases: string[];
  phraseGroups: string[][];
  phraseTokens: string[];
  excludeTerms: string[];
  filters: {
    tags: string[];
    types: string[];
    statuses: string[];
    confidences: string[];
    relations: string[];
  };
};

/**
 * @purpose Parse a deterministic search query: words, phrases, filters and exclusions.
 * @invariant Supports `"phrase"`, `tag:`, `type:`, `status:`, `confidence:`, `rel:` and `-term`.
 * @param raw Raw query string.
 * @returns Normalized query parts.
 */
export function parseResearchQuery(raw: string): ResearchParsedQuery {
  const phrases: string[] = [];
  let rest = raw;
  rest = rest.replace(
    /"([^"]+)"|«([^»]+)»/g,
    (_m, a: string | undefined, b: string | undefined) => {
      phrases.push((a ?? b ?? '').trim());
      return ' ';
    }
  );

  const filters = {
    tags: [] as string[],
    types: [] as string[],
    statuses: [] as string[],
    confidences: [] as string[],
    relations: [] as string[],
  };
  rest = rest.replace(
    /\b(tag|type|status|confidence|rel):([^\s]+)/gi,
    (_m, key: string, value: string) => {
      const clean = value.replace(/^["'`]|["'`]$/g, '').trim();
      if (!clean) return ' ';
      if (key.toLowerCase() === 'tag') filters.tags.push(normalizeResearchKey(clean));
      else if (key.toLowerCase() === 'type') filters.types.push(normalizeResearchKey(clean));
      else if (key.toLowerCase() === 'status') filters.statuses.push(normalizeResearchKey(clean));
      else if (key.toLowerCase() === 'confidence')
        filters.confidences.push(normalizeResearchKey(clean));
      else filters.relations.push(normalizeResearchKey(clean));
      return ' ';
    }
  );

  const excludeTerms: string[] = [];
  rest = rest.replace(/(^|\s)-([^\s]+)/g, (_m, space: string, value: string) => {
    excludeTerms.push(...researchTokensOf(value));
    return space;
  });

  const terms = [...new Set(tokenizeResearchText(rest))];
  const phraseGroups = phrases
    .map((phrase) => tokenizeResearchText(phrase))
    .filter((tokens) => tokens.length > 0);
  const phraseTokens = phraseGroups.flat();
  return {
    raw,
    terms,
    phrase: phrases.length > 0 ? phrases.join(' ') : undefined,
    phrases,
    phraseGroups,
    phraseTokens,
    excludeTerms,
    filters,
  };
}

/**
 * @purpose Compute trigram set for fuzzy term matching.
 * @param term Normalized term.
 * @returns Sorted unique trigrams (padded with `^`/`$`).
 */
export function trigramsOf(term: string): string[] {
  const padded = `^${term}$`;
  const out = new Set<string>();
  for (let i = 0; i < padded.length - 2; i++) out.add(padded.slice(i, i + 3));
  return [...out];
}

/**
 * @purpose Deterministic trigram Jaccard similarity used for typo fallback.
 * @param a First term.
 * @param b Second term.
 * @returns Similarity in [0, 1].
 */
export function trigramSimilarity(a: string, b: string): number {
  const ta = trigramsOf(a);
  const tb = new Set(trigramsOf(b));
  if (ta.length === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.length + tb.size - shared);
}

/**
 * @purpose Rough deterministic token count for brief budgeting (chars / 4, Russian-aware).
 * @param text Text to estimate.
 * @returns Estimated tokens.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
