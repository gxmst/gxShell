import { findTextMatches, type SearchRequest } from './previewSearch';

self.onmessage = ({ data }: MessageEvent<SearchRequest>) => {
  try {
    const result = findTextMatches(data.text, data.query, data.options, data.replacement);
    self.postMessage({ result }, { transfer: [result.offsets.buffer] });
  } catch (error) {
    self.postMessage({ error: error instanceof SyntaxError ? 'mdBadPattern' : 'mdLargeReplacement' });
  }
};
