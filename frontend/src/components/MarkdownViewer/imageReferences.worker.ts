import { GFM, parser } from '@lezer/markdown';

export type ImageReferences = Map<string, { from: number; to: number }[]>;

// Parse image destinations off the UI thread. Neither a fenced example, a
// plain link nor an identically named file in another folder is a reference.
self.onmessage = ({ data }: MessageEvent<{ text: string; windows: boolean }>) => {
  const { text, windows } = data;
  const refs: ImageReferences = new Map();
  parser.configure(GFM).parse(text).iterate({ enter(node) {
    if (node.name !== 'Image') return;
    const url = node.node.getChild('URL');
    if (!url) return false;
    const raw = text.slice(url.from, url.to);
    const angle = raw.startsWith('<') && raw.endsWith('>');
    const href = (angle ? raw.slice(1, -1) : raw).split(/[?#]/, 1)[0];
    let path: string;
    try {
      path = decodeURIComponent(href).replace(/\\([()])/g, '$1').replace(/\\/g, '/').replace(/^(\.\/)+/, '');
    } catch { return false; }
    if (windows) path = path.toLowerCase();
    if (!path.startsWith('assets/')) return false;
    const from = url.from + Number(angle);
    const matches = refs.get(path) || [];
    matches.push({ from, to: from + href.length });
    refs.set(path, matches);
    return false;
  } });
  self.postMessage(refs);
};
