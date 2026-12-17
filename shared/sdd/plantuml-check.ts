// @file: PlantUML validation for review reports — extract ```plantuml blocks and render-check them
//   against the GitLab PlantUML endpoint (or an explicit endpoint for tests/self-managed installs).
// @consumers: inbox-review-plan.cmd
// @tasks: N/A

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import zlib from 'node:zlib';

/**
 * @purpose Extract every closed ```plantuml … ``` block body from a document. Pure.
 * @param content Full document text.
 * @returns Block bodies (fence markers stripped); empty when no plantuml block exists.
 */
export function extractPlantUmlBlocks(content: string): string[] {
  const blocks: string[] = [];
  const lines = content.split('\n');
  let i = 0;
  while (i < lines.length) {
    const open = /^(\s*)(`{3,})\s*plantuml\b/i.exec(lines[i]!);
    if (!open) {
      i += 1;
      continue;
    }
    const fenceLen = open[2]!.length;
    const closeRe = new RegExp(`^\\s*\`{${fenceLen},}\\s*$`);
    const buf: string[] = [];
    let j = i + 1;
    while (j < lines.length && !closeRe.test(lines[j]!)) {
      buf.push(lines[j]!);
      j += 1;
    }
    if (j < lines.length) blocks.push(buf.join('\n'));
    i = j + 1;
  }
  return blocks;
}

/**
 * @purpose True when a ```plantuml block was opened but never closed.
 * @param content Markdown content to scan.
 * @returns true when a plantuml block is unclosed.
 */
export function hasUnclosedPlantUmlBlock(content: string): boolean {
  const lines = content.split('\n');
  let fenceLen: number | null = null;
  for (const line of lines) {
    if (fenceLen === null) {
      const open = /^(\s*)(`{3,})\s*plantuml\b/i.exec(line);
      if (open) fenceLen = open[2]!.length;
    } else if (new RegExp(`^\\s*\`{${fenceLen},}\\s*$`).test(line)) {
      fenceLen = null;
    }
  }
  return fenceLen !== null;
}

function encode6bit(b: number): string {
  if (b < 10) return String.fromCharCode(48 + b);
  b -= 10;
  if (b < 26) return String.fromCharCode(65 + b);
  b -= 26;
  if (b < 26) return String.fromCharCode(97 + b);
  b -= 26;
  if (b === 0) return '-';
  if (b === 1) return '_';
  return '?';
}

/**
 * @purpose PlantUML's custom base64 encoding over DEFLATE-compressed source.
 * @param source PlantUML diagram source.
 * @returns Encoded path segment for the PlantUML render endpoint.
 */
export function encodePlantUml(source: string): string {
  const buf = zlib.deflateSync(Buffer.from(source, 'utf8')).toString('binary');
  let out = '';
  for (let i = 0; i < buf.length; i += 3) {
    const b1 = buf.charCodeAt(i);
    const b2 = i + 1 < buf.length ? buf.charCodeAt(i + 1) : 0;
    const b3 = i + 2 < buf.length ? buf.charCodeAt(i + 2) : 0;
    const c1 = b1 >> 2;
    const c2 = ((b1 & 3) << 4) | (b2 >> 4);
    const c3 = ((b2 & 15) << 2) | (b3 >> 6);
    const c4 = b3 & 63;
    out += encode6bit(c1 & 63) + encode6bit(c2 & 63) + encode6bit(c3 & 63) + encode6bit(c4 & 63);
  }
  return out;
}

/**
 * @purpose Resolve the PlantUML check endpoint: explicit env → ~/.gennady/config.json vcsHost.
 * @returns Endpoint URL base ending before the encoded source, or null when unknown.
 */
export function resolvePlantUmlEndpoint(): string | null {
  const explicit = process.env.GENNADY_PLANTUML_ENDPOINT?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const envHost = process.env.GENNADY_VCS_HOST?.trim();
  let host = envHost;
  if (!host) {
    const cfg = join(homedir(), '.gennady', 'config.json');
    if (!existsSync(cfg)) return null;
    try {
      const parsed = JSON.parse(readFileSync(cfg, 'utf8')) as { vcsHost?: string };
      host = parsed.vcsHost;
    } catch {
      return null;
    }
  }
  if (!host) return null;
  return `https://${host}/-/plantuml/svg`;
}

/**
 * @purpose Render-check one PlantUML diagram body against the GitLab PlantUML endpoint.
 * @param text Diagram body (without fence markers).
 * @param [endpoint] Override endpoint (tests); default resolves via resolvePlantUmlEndpoint().
 * @returns `null` when the endpoint returns 2xx; otherwise the error message.
 * @sideEffect Network: GET the render endpoint (with timeout).
 */
export async function validatePlantUml(text: string, endpoint?: string): Promise<string | null> {
  const base = endpoint ?? resolvePlantUmlEndpoint();
  if (!base) {
    return 'plantuml validation unavailable: no endpoint (set GENNADY_PLANTUML_ENDPOINT or vcsHost in ~/.gennady/config.json)';
  }
  const source = /@startuml/.test(text) ? text : `@startuml\n${text}\n@enduml`;
  const encoded = encodePlantUml(source);
  try {
    const token = process.env.GITLAB_PERSONAL_TOKEN?.trim();
    const res = await fetch(`${base}/${encoded}`, {
      signal: AbortSignal.timeout(10000),
      redirect: 'manual',
      headers: token ? { 'PRIVATE-TOKEN': token } : undefined,
    });
    if (res.status >= 300 && res.status < 400) {
      return `plantuml render check failed: redirected (HTTP ${res.status}) — endpoint/auth unavailable`;
    }
    if (!res.ok) return `plantuml render check failed: HTTP ${res.status}`;
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (
      contentType.includes('text/html') ||
      (!contentType.includes('svg') && !contentType.includes('image'))
    ) {
      return `plantuml render check failed: unexpected content-type "${contentType || 'none'}"`;
    }
    const body = await res.text();
    if (!/<svg\b/i.test(body)) return 'plantuml render check failed: response is not SVG';
    if (/Syntax Error|could not be rendered|An error has occured/i.test(body)) {
      return 'plantuml render check failed: syntax error in SVG response';
    }
    return null;
  } catch (cause) {
    return `plantuml render check failed: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
}

/**
 * @purpose Validate every ```plantuml block in one artifact.
 * @param file Artifact path — carried into each error.
 * @param content Full artifact markdown.
 * @param [endpoint] Override endpoint (tests).
 * @returns One message per block that fails the render check; empty when all pass.
 */
export async function checkSpecPlantUml(
  file: string,
  content: string,
  endpoint?: string
): Promise<Array<{ file: string; message: string }>> {
  const blocks = extractPlantUmlBlocks(content);
  if (blocks.length === 0) return [];
  const errors: Array<{ file: string; message: string }> = [];
  for (const body of blocks) {
    const err = await validatePlantUml(body, endpoint);
    if (err !== null) errors.push({ file, message: `plantuml diagram is invalid: ${err}` });
  }
  return errors;
}
