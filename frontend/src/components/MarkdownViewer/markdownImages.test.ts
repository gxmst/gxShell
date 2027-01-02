import { afterEach, expect, it, vi } from 'vitest';
import { observeMarkdownImages } from './markdownImages';

afterEach(() => vi.unstubAllGlobals());

it('limits image reads, skips images scrolled away and ignores late results after hiding the tab', async () => {
  let intersect!: (img: HTMLImageElement, visible: boolean) => void;
  const disconnect = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>[]) => void) {
      intersect = (target, isIntersecting) => callback([{ target, isIntersecting }]);
    }
    observe() {}
    unobserve() {}
    disconnect = disconnect;
  });
  const scroller = document.createElement('div');
  const root = scroller.appendChild(document.createElement('div'));
  const images = Array.from({ length: 5 }, (_, index) => {
    const img = root.appendChild(document.createElement('img'));
    img.dataset.mdSrc = index + '.png';
    return img;
  });
  const complete: Array<(url: string) => void> = [];
  const read = vi.fn((_path: string) => new Promise<string>(resolve => complete.push(resolve)));
  const stop = observeMarkdownImages(root, scroller, read);
  expect(read).not.toHaveBeenCalled();
  images.forEach(img => intersect(img, true));
  expect(read).toHaveBeenCalledTimes(3);
  intersect(images[3], false);
  complete[0]('first');
  await Promise.resolve();
  expect(images[0].getAttribute('src')).toBe('first');
  expect(read).toHaveBeenLastCalledWith('4.png');
  stop?.();
  expect(disconnect).toHaveBeenCalledOnce();
  complete.slice(1).forEach(resolve => resolve('late'));
  await Promise.resolve();
  expect(read).not.toHaveBeenCalledWith('3.png');
  expect(root.querySelectorAll('img[src]')).toHaveLength(1);
  expect(root.querySelector('[data-md-loaded="pending"]')).toBeNull();
});
