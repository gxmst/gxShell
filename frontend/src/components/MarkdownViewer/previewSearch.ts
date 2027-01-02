// CSS, diagram controls and hidden source text are not document search results.
const IGNORED = 'script, style, button, [hidden], [aria-hidden="true"], [data-md-search-ignore], .md-heading-anchor, .md-code-header, .katex-mathml';
const SEARCH_BLOCK = 'p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,pre,div,text,tspan';
export const MAX_SEARCH_MATCHES = 100000;

export type SearchOptions = { matchCase?: boolean; wholeWord?: boolean; regex?: boolean };
export type SearchResult = { offsets: Uint32Array; limited: boolean; replacements?: string[] };
export type SearchRequest = { text: string; query: string; options: SearchOptions; replacement?: string };

function patternFor(query: string, options: SearchOptions) {
  const value = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = '[\\p{L}\\p{M}\\p{N}_]';
  const pattern = options.wholeWord ? '(?<!' + word + ')(?:' + value + ')(?!' + word + ')' : value;
  return new RegExp(pattern, options.matchCase ? 'gmu' : 'gimu');
}

function expandReplacement(template: string, match: RegExpMatchArray) {
  return template.replace(/\$(\$|&|\d{1,2}|<[^>]+>)/g, (literal, group: string) => {
    if (group === '$') return '$';
    if (group === '&') return match[0];
    if (group.startsWith('<')) return match.groups ? match.groups[group.slice(1, -1)] ?? '' : literal;
    const index = Number(group);
    if (index > 0 && index < match.length) return match[index] ?? '';
    // As in String.replace, $12 means capture 1 followed by a literal 2
    // when there are fewer than twelve captures.
    const first = Number(group[0]);
    return group.length === 2 && first > 0 && first < match.length ? (match[first] ?? '') + group[1] : literal;
  });
}

export function findTextMatches(text: string, query: string, options: SearchOptions = {}, replacement?: string): SearchResult {
  const replacements = options.regex && replacement !== undefined ? [] as string[] : undefined;
  let replacementLength = 0;
  const offsets: number[] = [];
  if (!query) return { offsets: new Uint32Array(), limited: false };
  const pattern = patternFor(query, options);
  for (const match of text.matchAll(pattern)) {
    if (offsets.length === MAX_SEARCH_MATCHES * 2) return { offsets: Uint32Array.from(offsets), limited: true, replacements };
    if (replacements) {
      const result = expandReplacement(replacement!, match);
      replacementLength += result.length;
      if (replacementLength > 20 * 1024 * 1024) throw new RangeError('replacement limit');
      replacements.push(result);
    }
    offsets.push(match.index!, match.index! + match[0].length);
  }
  return { offsets: Uint32Array.from(offsets), limited: false, replacements };
}

export function findPreviewRanges(root: HTMLElement, query: string, limit = MAX_SEARCH_MATCHES, options: SearchOptions = {}): Range[] {
  if (!query) return [];
  // Matching against the original string keeps Range offsets correct when
  // Unicode lowercasing would change the number of UTF-16 code units (e.g. İ).
  const pattern = patternFor(query, { ...options, regex: false });
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  // Inline formatting and lazy syntax highlighting split a logical match
  // across text nodes. Join only runs in the same block, mapping matches back
  // to DOM boundaries in a single forward pass.
  let block: Element | null = null;
  let text = '';
  const nodes: { node: Text; from: number }[] = [];
  const flush = () => {
    let index = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index!;
      const end = start + match[0].length;
      while (index + 1 < nodes.length && nodes[index + 1].from <= start) index++;
      const range = document.createRange();
      range.setStart(nodes[index].node, start - nodes[index].from);
      while (index + 1 < nodes.length && nodes[index + 1].from < end) index++;
      range.setEnd(nodes[index].node, end - nodes[index].from);
      ranges.push(range);
      if (ranges.length >= limit) break;
    }
    text = '';
    nodes.length = 0;
  };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    const ignored = !parent || parent.closest(IGNORED);
    const next = ignored ? null : parent.closest(SEARCH_BLOCK);
    if (ignored || block !== next) {
      if (nodes.length) flush();
      if (ranges.length >= limit) return ranges;
      block = next;
    }
    if (ignored || !node.nodeValue) continue;
    nodes.push({ node: node as Text, from: text.length });
    text += node.nodeValue;
  }
  if (nodes.length) flush();
  return ranges;
}
