/**
 * The header stays at the top, so what the browser scrolls to for focus would land under it. Its height follows
 * the text size and the office's name, so it is measured.
 */
export function keepClear(header: HTMLElement, root: HTMLElement): () => void {
  const measure = (): void => { root.style.scrollPaddingTop = `calc(${header.offsetHeight}px + env(safe-area-inset-top))`; };
  measure();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
  observer?.observe(header);
  return () => { observer?.disconnect(); root.style.scrollPaddingTop = ''; };
}
