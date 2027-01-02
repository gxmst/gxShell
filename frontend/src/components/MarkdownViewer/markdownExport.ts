import { buildMarkdown } from './markdownRenderer';
import { renderMermaid } from './mermaidRenderer';
import { findHeadingElement, headingFragment } from '../../utils/markdownHeadings';
import { sanitizeRenderedHtml } from '../../utils/sanitizeHtml';
import type { DocumentAppearance } from '../../utils/documentReadingState';
import { isMarkdownHref } from '../../utils/textFiles';
import { t } from '../../i18n';
import documentCSS from '../../styles/document-page.css?inline';
import exportCSS from '../../styles/document-export.css?inline';

const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|bmp|webp|gif);base64,/i;

async function renderBlocks(root: HTMLElement, signal: AbortSignal) {
  let lastFrame = performance.now();
  for (const block of root.querySelectorAll<HTMLElement>('code[data-md-lang], .md-formula, .md-mermaid')) {
    signal.throwIfAborted();
    const source = block.textContent || '';
    try {
      if (block.matches('code')) {
        if (source.length > 32 * 1024) continue;
        const { highlightCode } = await import('./markdownHighlight');
        const highlighted = highlightCode(source, block.dataset.mdLang || '');
        if (highlighted) block.innerHTML = sanitizeRenderedHtml(highlighted.html);
      } else if (block.classList.contains('md-formula')) {
        if (source.length > 8192) continue;
        // Native MathML keeps the exported file independent of app fonts.
        const { default: katex } = await import('katex');
        block.innerHTML = katex.renderToString(source, {
          output: 'mathml', displayMode: block.tagName === 'DIV', trust: false,
          maxSize: 16, maxExpand: 500, throwOnError: true,
        });
      } else {
        const drawing = await renderMermaid(source, 'default', signal);
        if (!drawing) continue;
        const svg = document.createElement('template');
        svg.innerHTML = drawing.svg;
        const element = svg.content.querySelector('svg');
        if (!element) continue;
        // Keep vector markup out of downloaded HTML, including data URLs.
        const image = new Image();
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(element));
        await image.decode();
        const scale = Math.min(2, 4096 / drawing.width, 4096 / drawing.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(drawing.width * scale));
        canvas.height = Math.max(1, Math.ceil(drawing.height * scale));
        const context = canvas.getContext('2d');
        if (!context) continue;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const img = document.createElement('img');
        img.src = canvas.toDataURL('image/png');
        img.width = Math.ceil(drawing.width);
        img.alt = 'Mermaid';
        block.replaceChildren(img);
      }
    } catch {
      // The original code, TeX or diagram source is still a complete fallback.
      block.textContent = source;
    }
    if (performance.now() - lastFrame > 12) {
      await new Promise(resolve => window.setTimeout(resolve, 0));
      lastFrame = performance.now();
    }
  }
}

export async function buildExport({ text, title, locale, appearance, readImage, signal, lightweight }: {
  text: string; title: string; locale: string; appearance: DocumentAppearance;
  readImage: (href: string) => Promise<string>; signal: AbortSignal; lightweight: boolean;
}) {
  // Template contents stay inert: parsing a source image must never cause an
  // extra network request or a relative request to the Wails asset server.
  const template = document.createElement('template');
  const root = template.content.ownerDocument.createElement('article');
  root.className = 'md-document';
  if (lightweight) {
    const source = document.createElement('pre');
    source.textContent = text;
    root.append(source);
  } else {
    root.innerHTML = (await buildMarkdown(text, locale)).html;
  }
  signal.throwIfAborted();
  root.querySelectorAll('button, .md-heading-anchor, script, style, iframe, object, embed, video, audio, source, svg, form, input:not([type=checkbox])')
    .forEach(node => node.remove());
  root.querySelectorAll('input').forEach(node => { node.disabled = true; });
  root.querySelectorAll('a').forEach(anchor => {
    const actual = anchor.getAttribute('href') || '';
    const local = actual === '#' && anchor.dataset.mdLink;
    const href = local && isMarkdownHref(local) ? local : actual;
    anchor.removeAttribute('href');
    anchor.removeAttribute('target');
    if (href.startsWith('#')) {
      const target = findHeadingElement(root, headingFragment(href));
      if (target?.id) anchor.setAttribute('href', '#' + target.id);
    } else if (/^(?:https?:|mailto:)/i.test(href)) {
      anchor.setAttribute('href', href);
      anchor.rel = 'noopener noreferrer';
    } else if (local && isMarkdownHref(href) && !/^[\\/]|:/.test(href)) {
      anchor.setAttribute('href', href);
    } else anchor.removeAttribute('href');
  });
  let missing = 0;
  let embedded = 0;
  for (const img of root.querySelectorAll('img')) {
    signal.throwIfAborted();
    const relative = img.dataset.mdSrc;
    let src = img.getAttribute('src') || '';
    if (relative) {
      try { src = await readImage(relative); } catch { src = ''; }
    }
    if (!DATA_IMAGE.test(src)) {
      img.replaceWith(document.createTextNode(img.alt || relative || src || t(locale, 'mdPicture')));
      missing++;
      continue;
    }
    embedded += src.length;
    if (embedded > MAX_EXPORT_BYTES) throw new Error(t(locale, 'mdExportLimit'));
    img.src = src;
    img.removeAttribute('srcset');
    img.removeAttribute('loading');
    img.classList.remove('md-image-loading');
  }
  await renderBlocks(root, signal);
  signal.throwIfAborted();
  for (const element of root.querySelectorAll('*')) {
    for (const attr of Array.from(element.attributes)) {
      if (/^(?:on|data-|contenteditable|tabindex|autofocus|srcset|ping)/i.test(attr.name)) element.removeAttribute(attr.name);
    }
  }
  const result = document.implementation.createHTMLDocument(title);
  result.documentElement.lang = locale === 'zh-CN' ? 'zh-CN' : 'en';
  result.head.innerHTML = '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
  const policy = result.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
  result.head.append(policy);
  result.title = title;
  const style = result.createElement('style');
  style.textContent = documentCSS + '\n' + exportCSS;
  result.head.append(style);
  result.body.className = 'markdown-viewer';
  result.body.dataset.presentation = 'markdown';
  result.body.dataset.mdFont = appearance.font || 'sans';
  result.body.style.setProperty('--md-size', (appearance.bodySize || 17) + 'px');
  result.body.style.setProperty('--md-leading', String(appearance.leading));
  result.body.append(root);
  const html = '<!doctype html>\n' + result.documentElement.outerHTML;
  if (new Blob([html]).size > MAX_EXPORT_BYTES) throw new Error(t(locale, 'mdExportLimit'));
  return { html, missing };
}

// Print a separate, script-free page so split panes, terminals, portals and
// virtualized scroll containers cannot enter the system print preview.
export async function printDocument(html: string, signal: AbortSignal) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.setAttribute('aria-hidden', 'true');
  frame.className = 'md-print-frame';
  frame.tabIndex = -1;
  signal.throwIfAborted();
  let fallback = 0;
  const cleanup = () => {
    window.clearTimeout(fallback);
    signal.removeEventListener('abort', cleanup);
    frame.onload = frame.onerror = null;
    frame.remove();
  };
  const loaded = new Promise<void>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener('abort', aborted, { once: true });
    frame.onload = () => {
      const ready = frame.contentDocument?.fonts?.ready ?? Promise.resolve();
      void ready.then(() => {
        signal.removeEventListener('abort', aborted);
        resolve();
      });
    };
    frame.onerror = () => {
      signal.removeEventListener('abort', aborted);
      reject(new Error('Print preview failed'));
    };
  });
  signal.addEventListener('abort', cleanup, { once: true });
  frame.srcdoc = html;
  document.body.append(frame);
  try {
    await loaded;
    signal.throwIfAborted();
    const target = frame.contentWindow!;
    target.addEventListener('afterprint', cleanup, { once: true });
    target.print();
    // Some WebView2 versions dismiss a cancelled dialog without afterprint.
    if (frame.isConnected) fallback = window.setTimeout(cleanup, 60_000);
  } catch (error) {
    cleanup();
    throw error;
  }
}
