import { Marked, marked } from 'marked';
import { displayMath, inlineMath } from './markdownMath';
import { parseImageLabel } from './markdownImages';
import DOMPurify from 'dompurify';
import { FORBIDDEN_ATTRS, FORBIDDEN_TAGS, sanitizeRenderedHtml } from '../../utils/sanitizeHtml';
import { headingDomId, markdownHeading } from '../../utils/markdownHeadings';
import { isMarkdownHref } from '../../utils/textFiles';
import { t } from '../../i18n';

export type TocItem = { id: string; text: string; depth: number };
export type RenderedMarkdown = { html: string; toc: TocItem[]; sections?: string[]; partial?: boolean };
interface ProgressiveRender {
  signal: AbortSignal;
  first: (doc: RenderedMarkdown) => void;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg)([#?].*)?$/i;

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value: string) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

function firstLang(value?: string) {
  return (value || '').trim().split(/\s+/)[0] || '';
}

function isExternalHref(href: string) {
  return /^(https?:|mailto:|data:|blob:|#)/i.test(href) || href.startsWith('//');
}

function isDisplayImage(href: string) {
  return /^https?:\/\//i.test(href) || /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i.test(href);
}

function isRelativeImageHref(href: string) {
  return !!href && !isExternalHref(href) && IMAGE_EXT_RE.test(href);
}

export async function buildMarkdown(markdown: string, locale = 'en', progress?: ProgressiveRender): Promise<RenderedMarkdown> {
  const renderer = new marked.Renderer();
  // Mark only viewer-generated nodes when the document includes raw HTML.
  // Sanitizing each raw token separately would close containers at blank lines.
  let marker = '';
  let trusted = '';
  const toc: TocItem[] = [];
  const seen = new Map<string, number>();
  // Use an isolated parser so enabling math here cannot change AI messages.
  const math = markdown.includes('$') && new Marked({ extensions: [{
    name: 'displayMath', level: 'block',
    start: text => {
      const newline = text.indexOf('\n$$');
      return newline < 0 ? -1 : newline + 1;
    },
    tokenizer(text) {
      const match = displayMath.exec(text);
      if (match) return { type: 'displayMath', raw: match[0], text: match[1].trim() };
    },
    renderer: token => '<div class="md-formula"' + sourceAttr(token) + '>' + escapeHtml(token.text || '') + '</div>\n',
  }, {
    name: 'inlineMath', level: 'inline',
    start: text => text.indexOf('$'),
    tokenizer(text, tokens) {
      if (!text.startsWith('$') || tokens.at(-1)?.raw.endsWith('$')) return;
      const match = inline.exec(text);
      if (match) return { type: 'inlineMath', raw: match[0], text: match[1] };
    },
    renderer: token => '<span' + trusted + ' class="md-formula">' + escapeHtml(token.text || '') + '</span>',
  }] });
  const inline = new RegExp('^' + inlineMath.source, 'u');
  const options = { ...(math && math.defaults), renderer, gfm: true, breaks: false };
  const tokens = marked.lexer(markdown, options);
  if (markdown.includes('<')) {
    marked.walkTokens(tokens, token => {
      if (token.type === 'html' && !marker) {
        marker = 'data-gx-' + crypto.randomUUID();
        trusted = ' ' + marker;
      }
    });
  }
  // Marked keeps the source of each top-level block, including whitespace.
  // Use those spans instead of searching for rendered text, which loses
  // formatting and cannot distinguish identical paragraphs. Nested content
  // inherits the offset of its containing quote or list item.
  const offsets = new WeakMap<object, number>();
  let from = 0;
  for (const token of tokens) {
    offsets.set(token, from);
    if (token.type === 'list') {
      let itemFrom = from;
      for (const item of token.items) {
        offsets.set(item, itemFrom);
        itemFrom += item.raw.length;
      }
    }
    from += token.raw.length;
  }
  function sourceAttr(token: { raw: string }) {
    const offset = offsets.get(token);
    return offset == null ? trusted : trusted + ` data-md-from="${offset}" data-md-to="${offset + token.raw.length}"`;
  }
  const base = marked.Renderer.prototype;
  if (marker) {
    renderer.checkbox = function (token) {
      return base.checkbox.call(this, token).replace('<input', '<input' + trusted);
    };
  }
  renderer.paragraph = function (token) {
    return base.paragraph.call(this, token).replace('<p>', `<p${sourceAttr(token)}>`);
  };
  renderer.listitem = function (token) {
    return base.listitem.call(this, token).replace('<li>', `<li${sourceAttr(token)}>`);
  };
  renderer.blockquote = function (token) {
    return base.blockquote.call(this, token).replace('<blockquote>', `<blockquote${sourceAttr(token)}>`);
  };
  renderer.table = function (token) {
    return base.table.call(this, token).replace('<table>', `<table${sourceAttr(token)}>`);
  };

  renderer.heading = function heading(token: any) {
    const depth = token.depth || 1;
    const { id, text } = markdownHeading(token.text || '', seen);
    toc.push({ id, text, depth });
    const inner = this.parser.parseInline(token.tokens || []);
    // The DOM id is prefixed so a heading whose slug is a DOM property name
    // (`## Scripts`, `## Title`, `## Name`) survives sanitizing — DOMPurify
    // drops such an id to prevent clobbering, which left the outline and the
    // fragment links pointing at nothing. `data-md-heading` keeps the plain
    // slug: the outline, the active-heading tracker, and hand-written
    // `[jump](#scripts)` fragments all address headings by slug.
    return `<h${depth}${sourceAttr(token)} id="${escapeAttr(headingDomId(id))}" data-md-heading="${escapeAttr(id)}"><a${trusted} class="md-heading-anchor" href="#${escapeAttr(id)}">#</a>${inner}</h${depth}>\n`;
  };

  renderer.code = function code(token: any) {
    const lang = firstLang(token.lang || '');
    const text = token.text || '';
    if (lang.toLowerCase() === 'mermaid') {
      // XML-safe sanitization rejects literal --> inside attribute values.
      // URI encoding preserves Mermaid arrows and Chinese labels in metadata.
      return `<div class="md-mermaid"${sourceAttr(token)} data-mermaid-source="${escapeAttr(encodeURIComponent(text))}">${escapeHtml(text)}</div>`;
    }
    const label = lang || 'text';
    // Preformatted text has one line box per newline, plus the final line
    // only when it has content. This keeps off-screen scroll geometry stable.
    const lines = (text.match(/\n/g)?.length ?? 0) + Number(!!text && !text.endsWith('\n'));
    // The copy control is chrome, not document content, so its label follows the
    // UI language. Callers must include the locale in whatever caches the
    // rendered HTML, or a language switch would keep the old label.
    return [
      `<div class="md-code-block"${sourceAttr(token)}>`,
      '<div' + trusted + ' class="md-code-header">',
      `<span>${escapeHtml(label)}</span>`,
      `<button${trusted} type="button" class="md-code-copy" data-code-copy="true" aria-label="${escapeAttr(t(locale, 'copyCode'))}">`,
      `<span>${escapeHtml(t(locale, 'copy'))}</span>`,
      '</button>',
      '</div>',
      `<pre${trusted} data-md-lines="${lines}"><code${trusted} class="hljs language-${escapeAttr(label)}" data-md-lang="${escapeAttr(lang)}">${escapeHtml(text)}</code></pre>`,
      '</div>\n',
    ].join('');
  };

  renderer.link = function link(token: any) {
    const href = token.href || '';
    const label = this.parser.parseInline(token.tokens || []);
    const title = token.title ? ` title="${escapeAttr(token.title)}"` : '';
    if (isMarkdownHref(href)) {
      return `<a${trusted} href="#" data-md-link="${escapeAttr(href)}"${title}>${label}</a>`;
    }
    const external = isExternalHref(href) && !href.startsWith('#');
    const attrs = external ? ' target="_blank" rel="noreferrer noopener"' : '';
    return `<a${trusted} href="${escapeAttr(href)}"${title}${attrs}>${label}</a>`;
  };

  renderer.image = function image(token: any) {
    const href = token.href || '';
    const title = token.title ? ` title="${escapeAttr(token.title)}"` : '';
    const { label, width } = parseImageLabel(token.text || '');
    const alt = escapeAttr(label);
    const size = width ? ' width="' + width + '"' : '';
    if (isRelativeImageHref(href)) {
      return `<img${trusted} data-md-src="${escapeAttr(href)}" alt="${alt}"${size}${title} class="md-image-loading">`;
    }
    if (!isDisplayImage(href)) return alt;
    return `<img${trusted} src="${escapeAttr(href)}" alt="${alt}"${size}${title}>`;
  };

  const render = (group: typeof tokens | typeof tokens[number][]) => {
    const html = marked.parser(group, options);
    if (marker) return sanitizeMixedMarkdown(html, marker);
    return sanitizeRenderedHtml(html, { ADD_ATTR: ['target', 'rel'] });
  };
  // Lex once so references and duplicate heading IDs work across sections.
  // Only split at top-level token boundaries. A raw HTML container can span
  // multiple Markdown blocks and must be sanitized in one piece.
  if (!progress || !tokens.length || tokens.some(token => token.type === 'html')) {
    return { html: render(tokens), toc };
  }
  // A long task list or table can be a single token. Show a small, valid
  // version first, then render the intact list/table so numbering, column
  // alignment, copying and accessibility match an ordinary document.
  const prefix: typeof tokens[number][] = [];
  let prefixLength = 0;
  for (const token of tokens) {
    const sample = token.type === 'list' && token.items.length > 240 ? { ...token, items: token.items.slice(0, 40) }
      : token.type === 'table' && token.rows.length > 240 ? { ...token, rows: token.rows.slice(0, 40) } : null;
    if (sample) {
      offsets.set(sample, prefixLength);
      const html = render([...prefix, sample]);
      progress.first({ html, toc: toc.slice(), partial: true });
      toc.length = 0;
      seen.clear();
      await new Promise(resolve => window.setTimeout(resolve, 16));
      progress.signal.throwIfAborted();
      return { html: render(tokens), toc };
    }
    prefixLength += token.raw.length;
    if (prefixLength >= 12 * 1024 || prefix.length >= 80) break;
    prefix.push(token);
  }
  if (tokens.length === 1 || (tokens.length <= 80 && markdown.length <= 64 * 1024)) {
    return { html: render(tokens), toc };
  }
  const sections: string[] = [];
  let start = 0;
  let chars = 0;
  let lastYield = performance.now();
  for (let index = 0; index < tokens.length; index++) {
    chars += tokens[index].raw.length;
    const last = index === tokens.length - 1;
    const first = sections.length === 0;
    if (!last && chars < (first ? 12 : 48) * 1024 && index - start < (first ? 80 : 240)) continue;
    progress.signal.throwIfAborted();
    const html = render(tokens.slice(start, index + 1));
    sections.push(html);
    start = index + 1;
    chars = 0;
    if (last) break;
    if (first) progress.first({ html, sections: [html], toc: toc.slice(), partial: true });
    if (first || performance.now() - lastYield > 9) {
      // Yield to input and paint before parsing the rest of a code-heavy file.
      await new Promise(resolve => window.setTimeout(resolve, first ? 16 : 0));
      lastYield = performance.now();
    }
  }
  return { html: sections.join(''), sections, toc };
}

const rawMarkupAttributes = new Set(['href', 'src', 'alt', 'title', 'width', 'height', 'align', 'colspan', 'rowspan', 'open', 'start']);

function sanitizeMixedMarkdown(html: string, marker: string) {
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
    ADD_ATTR: ['target', 'rel'],
    FORBID_TAGS: [...FORBIDDEN_TAGS, 'audio', 'video', 'source', 'track', 'textarea', 'select', 'template'],
    FORBID_ATTR: FORBIDDEN_ATTRS,
  });
  if (!fragment) return '';
  for (const node of fragment.querySelectorAll('*')) {
    if (node.hasAttribute(marker)) {
      node.removeAttribute(marker);
      continue;
    }
    if (node.matches('button, input')) {
      node.replaceWith(...node.childNodes);
      continue;
    }
    for (const attr of Array.from(node.attributes)) {
      if (!rawMarkupAttributes.has(attr.name)) node.removeAttributeNode(attr);
    }
    if (node.localName === 'img') {
      const href = node.getAttribute('src') || '';
      if (isRelativeImageHref(href)) node.setAttribute('data-md-src', href);
      if (!isDisplayImage(href)) node.removeAttribute('src');
    } else {
      node.removeAttribute('src');
    }
  }
  const template = document.createElement('template');
  template.content.append(fragment);
  return template.innerHTML;
}

export function sanitizeMermaidSVG(svg: string) {
  const fragment = DOMPurify.sanitize(svg, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { svg: true, svgFilters: true },
    ALLOW_DATA_ATTR: false,
    // Mermaid measures and renders HTML labels inside SVG foreignObject.
    // Retain that small text vocabulary without enabling arbitrary HTML.
    // `style=` has to stay: Mermaid writes it on its own nodes (a flowchart
    // emits a couple of dozen), so forbidding it would flatten every diagram.
    // Diagram *text* cannot reach it — labels are escaped, and htmlLabels is
    // pinned by the `secure` list in mermaidRenderer.
    ADD_TAGS: ['foreignObject', 'div', 'span', 'p', 'br', 'b', 'i', 'strong', 'em', 'code', 's', 'sub', 'sup'],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
  });
  if (!fragment) return '';
  const template = document.createElement('template');
  template.content.append(fragment);
  for (const element of template.content.querySelectorAll('*')) {
    if (element.localName === 'style') {
      const css = stripAnimationKeyframes(element.textContent || '');
      element.textContent = unsafeDiagramStyle(css) ? '' : css;
    }
    for (const attr of Array.from(element.attributes)) {
      if (attr.localName === 'href' ? !attr.value.startsWith('#') : unsafeDiagramStyle(attr.value)) {
        element.removeAttributeNode(attr);
      }
    }
  }
  return template.innerHTML;
}

// Keep only fragment-based paint servers such as url(#arrowhead).
function unsafeDiagramStyle(value: string) {
  const css = value.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\(\s*['"]?#[\w.:-]+['"]?\s*\)/gi, '');
  return /@import|url\s*\(|image-set\s*\(|\\|<\/style/i.test(css);
}

// Remove every @keyframes block from a stylesheet.
//
// Mermaid wraps each generated selector in `#<svg-id>`, so an ordinary rule
// cannot reach outside its own diagram — but it emits keyframe *names*
// verbatim, and an animation name is global to the document. A diagram could
// therefore define `@keyframes` for a name the application animates and, being
// defined later, win: an entrance animation could be turned into one that ends
// at `opacity: 0`.
//
// Nothing here needs those keyframes. Mermaid emits them for animated edges,
// which these documents do not use, and an `animation` whose name has no
// `@keyframes` simply does not run. Removing them means no animation name can
// come from a diagram at all, so no future styling choice in the app has to
// stay clear of a name an attacker could guess.
export function stripAnimationKeyframes(css: string): string {
  const start = /@(?:-\w+-)?keyframes\b/i;
  let out = '';
  let index = 0;
  while (index < css.length) {
    const match = start.exec(css.slice(index));
    if (!match || match.index === undefined) {
      out += css.slice(index);
      break;
    }
    const at = index + match.index;
    out += css.slice(index, at);
    const open = css.indexOf('{', at);
    if (open < 0) break;
    // Keyframe bodies nest (`100% { ... }`), so the block ends at the brace
    // that closes the at-rule, not at the first one.
    let depth = 0;
    let end = open;
    for (; end < css.length; end += 1) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}') {
        depth -= 1;
        if (depth === 0) { end += 1; break; }
      }
    }
    index = end;
  }
  return out;
}
