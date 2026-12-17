// @file: Deterministic human-readability checker for chat/GitLab messages — enforces compact
//   visible text, no raw unlinked file:line, no internal machine jargon, no pipe-chain walls.
// @consumers: vcs-reply, readability CLI
// @tasks: N/A

/** @purpose Destination surface whose readability budget applies. */
export type ReadabilitySurface = 'chat' | 'gitlab';

/** @purpose One readability violation or warning found in a message. */
export type ReadabilityIssue = {
  /** @purpose Severity: errors block posting, warnings are advisory. */
  severity: 'error' | 'warn';
  /** @purpose Stable rule id (e.g. raw-location, line-too-long). */
  code: string;
  /** @purpose Human-readable explanation of the violation. */
  message: string;
};

/** @purpose Quantitative metrics used by the readability check. */
export type ReadabilityMetrics = {
  /** @purpose Visible characters outside folded details and code blocks. */
  visibleChars: number;
  /** @purpose Visible word count outside folded details and code blocks. */
  visibleWords: number;
  /** @purpose Longest visible non-table line after collapsing markdown link URLs. */
  maxLineLength: number;
  /** @purpose Longest visible paragraph block in characters. */
  maxParagraphChars: number;
  /** @purpose Number of fenced code blocks visible before details. */
  codeBlocks: number;
  /** @purpose Number of visible Mermaid/PlantUML diagram blocks. */
  diagramBlocks: number;
  /** @purpose Count of raw unlinked path:line references in visible text. */
  rawLocations: number;
  /** @purpose Count of internal machine tokens in visible text. */
  internalTokens: number;
};

/** @purpose Result of checking one message for human readability. */
export type ReadabilityResult = {
  /** @purpose True when no error-severity issues were found. */
  ok: boolean;
  /** @purpose Surface used for the budgets. */
  surface: ReadabilitySurface;
  /** @purpose All errors and warnings found. */
  issues: ReadabilityIssue[];
  /** @purpose Measured metrics for diagnostics. */
  metrics: ReadabilityMetrics;
};

/** @purpose Options accepted by checkReadability. */
export type ReadabilityOptions = {
  /** @purpose Target surface; defaults to gitlab. */
  surface?: ReadabilitySurface;
};

const INTERNAL_TOKEN_RE =
  /\b(?:proven|plausible|refuted|no-test|wrong-assertion|mocked-away|synthetic|untestable-at-this-level|point-fix|arch-suspect|undecided|blocker|major|minor|trivial|medium)\b|\bAX_[A-Z0-9_]+\b|\b(?:D|I|G)-[A-Z0-9]+(?:-[A-Z0-9]+)+\b/g;

const RAW_LOCATION_RE =
  /(?<![\w:/.-])(?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z][A-Za-z0-9]*:\d+(?:-\d+)?/g;

const DETAILS_RE = /<details\b[^>]*>[\s\S]*?<\/details>/gi;
const CODE_FENCE_RE = /```([^\n`]*)\n([\s\S]*?)```/g;

/** @purpose Extract visible text after removing folded details and fenced code blocks. */
function extractVisible(text: string): {
  visible: string;
  detailsCount: number;
  detailsClosed: boolean;
  codeBlocks: number;
  diagramBlocks: number;
  maxCodeLines: number;
} {
  const detailsOpen = (text.match(/<details\b/gi) ?? []).length;
  const detailsClose = (text.match(/<\/details>/gi) ?? []).length;
  let visible = text.replace(DETAILS_RE, ' ');
  const codeBlocks: string[] = [];
  let diagramBlocks = 0;
  visible = visible.replace(CODE_FENCE_RE, (_m, lang: string, body: string) => {
    codeBlocks.push(body);
    const l = lang.trim().toLowerCase();
    if (l === 'mermaid' || l === 'plantuml') diagramBlocks += 1;
    return '\n';
  });
  const maxCodeLines = codeBlocks.reduce((max, body) => Math.max(max, body.split('\n').length), 0);
  return {
    visible,
    detailsCount: detailsOpen,
    detailsClosed: detailsOpen === detailsClose,
    codeBlocks: codeBlocks.length,
    diagramBlocks,
    maxCodeLines,
  };
}

/** @purpose Remove markdown links (their text stays) so link URLs do not inflate lines. */
function stripLinkTargets(text: string): string {
  return text.replace(/\[([^\]]*)\]\([^)]+\)/g, '$1');
}

/**
 * @purpose Check one message against human-readability criteria for chat or GitLab.
 * @param text Message markdown/plain text (one comment body, reply, or chat report).
 * @param [options] Surface and optional kind; defaults to gitlab surface.
 * @returns Pass/fail result with issues and measured metrics.
 * @sideEffect None; pure text analysis.
 */
export function checkReadability(
  text: string,
  options: ReadabilityOptions = {}
): ReadabilityResult {
  const surface: ReadabilitySurface = options.surface ?? 'gitlab';
  const issues: ReadabilityIssue[] = [];
  const extracted = extractVisible(text);
  const visibleRaw = extracted.visible;
  const visible = stripLinkTargets(visibleRaw);
  const visibleChars = visible.trim().length;
  const visibleWords = (visible.trim().match(/[A-Za-zА-Яа-яЁё0-9_]+/g) ?? []).length;

  if (!extracted.detailsClosed) {
    issues.push({
      severity: 'error',
      code: 'details-unclosed',
      message: 'unclosed <details> block — fold heavy proof/tests cleanly',
    });
  }

  const maxChars = surface === 'gitlab' ? 1600 : 12000;
  const warnChars = surface === 'gitlab' ? 1000 : 7000;
  if (visibleChars > maxChars) {
    issues.push({
      severity: 'error',
      code: 'visible-too-long',
      message: `visible text is ${visibleChars} chars (max ${maxChars}) — shorten visible part and fold details`,
    });
  } else if (visibleChars > warnChars) {
    issues.push({
      severity: 'warn',
      code: 'visible-long',
      message: `visible text is ${visibleChars} chars (target <= ${warnChars}) — prefer shorter visible block`,
    });
  }

  const hasFoldedDetails = /<details\b/i.test(text);
  const visibleWithoutCode = visible;
  const lines = visibleWithoutCode.split('\n');
  let maxLineLength = 0;
  let maxParagraphChars = 0;
  let paragraph: string[] = [];
  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    const joined = paragraph.join(' ').trim();
    if (joined.length > maxParagraphChars) maxParagraphChars = joined.length;
    if (joined.length > 450 && !paragraph.every((l) => l.trim().startsWith('|'))) {
      issues.push({
        severity: 'error',
        code: 'paragraph-too-long',
        message: `paragraph is ${joined.length} chars (max 450) — split into short lines/blocks or fold details`,
      });
    }
    paragraph = [];
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const isTable = line.startsWith('|') && line.endsWith('|');
    if (line === '' || line.startsWith('#')) {
      flushParagraph();
    } else if (!isTable) {
      paragraph.push(line);
    }
    if (!isTable && line.length > maxLineLength) maxLineLength = line.length;
    if (!isTable && line.length > 160) {
      issues.push({
        severity: 'error',
        code: 'line-too-long',
        message: `line is ${line.length} chars (max 160) — break into short sentences`,
      });
    }
    if (!isTable && (line.match(/\s\|\s/g) ?? []).length >= 2) {
      issues.push({
        severity: 'error',
        code: 'chain-wall',
        message:
          'pipe-separated chain (цепочка: ... | триггер: ... | ...) — use short bullets/details or a diagram',
      });
    }
  }
  flushParagraph();

  const rawLocationsMatch = [...visible.matchAll(RAW_LOCATION_RE)];
  if (rawLocationsMatch.length > 0) {
    issues.push({
      severity: 'error',
      code: 'raw-location',
      message: `visible text contains ${rawLocationsMatch.length} raw file:line reference(s) — use module/entity names or clickable links; paths belong in details`,
    });
  }
  if (surface === 'chat' && rawLocationsMatch.length > 0) {
    // same rule id covers chat; message above already applies.
  }

  const internalMatches = [...visible.matchAll(INTERNAL_TOKEN_RE)];
  if (internalMatches.length > 0) {
    const sample = [...new Set(internalMatches.map((m) => m[0]))].slice(0, 5).join(', ');
    issues.push({
      severity: 'error',
      code: 'internal-jargon',
      message: `visible text contains internal tokens (${sample}) — use plain Russian labels; put machine tokens in details/artifact`,
    });
  }

  const sectionLabels = (visible.match(/^\s*\*\*[^*\n]+:\*\*/gm) ?? []).length;
  if (sectionLabels > 4) {
    issues.push({
      severity: 'error',
      code: 'too-many-sections',
      message: `visible block has ${sectionLabels} bold sections (max 4) — condense or fold details`,
    });
  }

  const codeBlocksVisible = extracted.codeBlocks;
  if (codeBlocksVisible > 2) {
    issues.push({
      severity: 'error',
      code: 'too-many-code-blocks',
      message: `visible block has ${codeBlocksVisible} code blocks (max 2) — keep one reproduction/example`,
    });
  }
  if (extracted.maxCodeLines > 14) {
    issues.push({
      severity: 'error',
      code: 'code-block-too-long',
      message: `visible code block has ${extracted.maxCodeLines} lines (max 14) — trim to a minimal example/reproduction`,
    });
  }
  if (extracted.diagramBlocks > 1) {
    issues.push({
      severity: 'error',
      code: 'too-many-diagrams',
      message: `visible block has ${extracted.diagramBlocks} diagrams (max 1) — move extra schemes to details`,
    });
  }
  if (codeBlocksVisible > 0 && visibleChars > 0 && hasFoldedDetails) {
    // fine: one code snippet + optional folded details
  }

  const metrics: ReadabilityMetrics = {
    visibleChars,
    visibleWords,
    maxLineLength,
    maxParagraphChars,
    codeBlocks: extracted.codeBlocks,
    diagramBlocks: extracted.diagramBlocks,
    rawLocations: rawLocationsMatch.length,
    internalTokens: internalMatches.length,
  };
  return {
    ok: issues.every((i) => i.severity !== 'error'),
    surface,
    issues,
    metrics,
  };
}
