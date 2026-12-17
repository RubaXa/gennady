// @file: Async mermaid validation for SDD artifacts — every ```mermaid block parses via the real grammar (honest, not presence-only). Kept out of check.ts (pure + sync).
// @consumers: sdd-check.cmd
// @tasks: N/A

import { extractMermaidBlocks, validateMermaid } from '../mermaid/mermaid.ts';
import type { Finding } from './check.ts';

/** @purpose Parse #rgb/#rrggbb hex into RGB channels; null when not a hex color. */
function parseHex(value: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  const raw =
    m[1]!.length === 3
      ? m[1]!
          .split('')
          .map((c) => c + c)
          .join('')
      : m[1]!;
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
  ];
}

/** @purpose WCAG relative luminance of an RGB color. */
function luminance([r, g, b]: [number, number, number]): number {
  const [rr, gg, bb] = [r, g, b].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
}

/** @purpose WCAG contrast ratio between two RGB colors. */
function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * @purpose Check Mermaid classDef lines for universal light/dark-theme readability.
 * @param body One Mermaid diagram source.
 * @returns Error messages for classDef lines without explicit color/fill or with low text/fill contrast.
 */
function checkClassDefColors(body: string): string[] {
  const errors: string[] = [];
  for (const line of body.split('\n')) {
    const m = /^\s*classDef\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const name = m[1]!;
    const rest = m[2]!;
    const fill = /\bfill\s*:\s*(#[0-9a-fA-F]{3,6})\b/.exec(rest)?.[1];
    const color = /\bcolor\s*:\s*(#[0-9a-fA-F]{3,6})\b/.exec(rest)?.[1];
    if (!fill || !color) {
      errors.push(
        `mermaid classDef "${name}" must set explicit fill:#... and color:#... for light/dark theme contrast`
      );
      continue;
    }
    const fillRgb = parseHex(fill);
    const textRgb = parseHex(color);
    if (fillRgb && textRgb && contrastRatio(fillRgb, textRgb) < 4.5) {
      errors.push(
        `mermaid classDef "${name}" text/fill contrast below 4.5:1 (${fill} / ${color}) — use the universal palette`
      );
    }
  }
  return errors;
}

/**
 * @purpose Validate every mermaid diagram in one artifact through the real mermaid parser.
 * @invariant Fires for any `.md` with a ```mermaid block, regardless of flow version. Diagram-free files skip the heavy parser load.
 * @param file Artifact path — carried into each finding for location.
 * @param content Full artifact markdown.
 * @returns One SDD_DIAGRAM_INVALID (error) per block the parser rejects; empty when all diagrams parse.
 * @sideEffect Lazily loads mermaid + jsdom when at least one block is present.
 */
export async function checkSpecMermaid(file: string, content: string): Promise<Finding[]> {
  const blocks = extractMermaidBlocks(content);
  if (blocks.length === 0) return [];
  const findings: Finding[] = [];
  for (const body of blocks) {
    const err = await validateMermaid(body);
    if (err !== null) {
      findings.push({
        severity: 'error',
        code: 'SDD_DIAGRAM_INVALID',
        file,
        message: `mermaid diagram does not parse: ${err}`,
      });
      continue;
    }
    for (const colorErr of checkClassDefColors(body)) {
      findings.push({
        severity: 'error',
        code: 'SDD_DIAGRAM_COLOR',
        file,
        message: colorErr,
      });
    }
  }
  return findings;
}
