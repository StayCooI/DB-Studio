/**
 * Resets both the active scrollable workspace container and any scrollable ancestor
 * elements plus window scroll back to top. Should only run when transitioning into a
 * distinct screen or opening/switching a report session—never during in-page filtering
 * or item clicks.
 */
export function resetScrollContainerToTop(container: HTMLElement | null): void {
  if (container) {
    container.scrollTop = 0;
    container.scrollLeft = 0;
    let parent = container.parentElement;
    while (parent) {
      if (parent.scrollTop > 0) {
        parent.scrollTop = 0;
      }
      parent = parent.parentElement;
    }
  }
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }
}
