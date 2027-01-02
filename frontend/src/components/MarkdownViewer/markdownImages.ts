// Relative images cross the native bridge as data URLs. Even a single large
// image can be several MiB, so limit simultaneous reads as well as distance.
const MAX_IMAGE_READS = 3;

export function parseImageLabel(text: string) {
  const size = /\|(\d{1,4})$/.exec(text);
  if (!size) return { label: text, width: undefined };
  return { label: text.slice(0, size.index), width: Math.max(24, Math.min(4096, Number(size[1]))) };
}

export function observeMarkdownImages(
  root: HTMLElement, scroller: HTMLElement, read: (href: string) => Promise<string>,
) {
  const images = root.querySelectorAll<HTMLImageElement>(
    'img[data-md-src]:not([data-md-loaded]), img[data-md-src][data-md-loaded="error"]',
  );
  if (!images.length) return;
  const queued = new Set<HTMLImageElement>();
  const pending = new Set<HTMLImageElement>();
  let stopped = false;

  async function load(img: HTMLImageElement) {
    pending.add(img);
    img.dataset.mdLoaded = 'pending';
    img.classList.remove('md-image-error');
    img.classList.add('md-image-loading');
    try {
      const url = await read(img.dataset.mdSrc!);
      if (stopped) return;
      img.src = url;
      img.dataset.mdLoaded = 'true';
      img.classList.remove('md-image-loading');
    } catch {
      if (stopped) return;
      img.dataset.mdLoaded = 'error';
      img.classList.replace('md-image-loading', 'md-image-error');
    } finally {
      pending.delete(img);
      if (!stopped) drain();
    }
  }

  function drain() {
    for (const img of queued) {
      if (pending.size >= MAX_IMAGE_READS) break;
      queued.delete(img);
      observer?.unobserve(img);
      void load(img);
    }
  }

  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    if (stopped) return;
    for (const entry of entries) {
      const img = entry.target as HTMLImageElement;
      if (entry.isIntersecting) queued.add(img);
      else queued.delete(img);
    }
    drain();
  }, { root: scroller, rootMargin: '600px 0px' });
  images.forEach(img => {
    if (!img.dataset.mdSrc) return;
    if (observer) observer.observe(img);
    else queued.add(img);
  });
  drain();
  return () => {
    stopped = true;
    observer?.disconnect();
    queued.clear();
    pending.forEach(img => { delete img.dataset.mdLoaded; });
  };
}
