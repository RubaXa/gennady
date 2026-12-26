// @file: Resolve Swift Testing cases from declarations, never from detached test comments.
// @spec: SHARED
// @consumers: sdd-check.cmd

// Mask comments and literals before looking for declarations. Keep offsets for display names
// and adjacent legacy requirement aliases. Swift block comments may be nested.
function codeOnly(source: string): string {
  const masked = source.split('');
  let depth = 0,
    quote = '';
  for (let i = 0; i < source.length; ) {
    const c = source[i]!;
    let n = 1;
    if (depth) {
      if (source.startsWith('/*', i)) {
        depth++;
        n = 2;
      } else if (source.startsWith('*/', i)) {
        depth--;
        n = 2;
      }
    } else if (quote) {
      if (source.startsWith(quote, i)) {
        n = quote.length;
        quote = '';
      } else if (c === '\\\\') n = 2;
    } else if (source.startsWith('/*', i)) {
      depth = 1;
      n = 2;
    } else if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i);
      n = (end < 0 ? source.length : end) - i;
    } else if (c === '"') {
      quote = source.startsWith('"""', i) ? '"""' : '"';
      n = quote.length;
    } else {
      i++;
      continue;
    }
    for (let k = 0; k < n && i < source.length; k++, i++) if (source[i] !== '\n') masked[i] = ' ';
  }
  return masked.join('');
}

/** @purpose Recognize Swift Testing declarations and conventional XCTest methods. A display name is
 * source evidence only, never proof that a runner executed the test.
 * @param source Swift test source.
 * @returns Declared titles, method names and adjacent aliases for the same active method.
 */
export function swiftCases(source: string): string[] {
  const code = codeOnly(source);
  const names = new Set<string>();
  const testing = /\bimport\s+Testing\b/.test(code);
  const declaration =
    /^[ \t]*@Test\b(?:\s*\((?:[^()]|\([^()]*\))*\))?\s*(?:@\w+\s+)*(?:(?:private|internal|public|static|mutating)\s+)*func\s+(\w+)\s*\(/gm;
  for (const match of code.matchAll(declaration)) {
    const method = match[1]!;
    if (/\.disabled\s*\(/.test(match[0])) continue;
    names.add(method);
    const annotation = source.slice(match.index, match.index + match[0].length);
    const title = annotation.match(/@Test\s*\(\s*"((?:\\.|[^"\\])*)"/)?.[1];
    if (title) names.add(title);
    // A historic title may carry fewer requirement IDs or a localized display title.
    const prior = source.slice(0, match.index).trimEnd().split('\n');
    while (prior.length) {
      const alias = prior
        .pop()
        ?.trim()
        .match(/^\/\/\s*test\("([^"]+)"\)$/)?.[1];
      if (!alias) break;
      if (alias.split(/\s+/).at(-1) === method) names.add(alias);
    }
  }
  if (!testing || /\bXCTestCase\b/.test(code)) {
    for (const m of code.matchAll(/^\s*func\s+(test\w+)\s*\(\s*\)/gm)) names.add(m[1]!);
  }
  return [...names];
}
