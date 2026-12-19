/** Gap between a help popover and the viewport edge or its button (px). */
const MARGIN_PX = 12;
/** Widest a help popover gets (px). */
const MAX_WIDTH_PX = 360;

/**
 * Place the "?" help popovers (`<div popover>` opened by a
 * `popovertarget` button) just below their button instead of in the middle
 * of the page. Opening and closing is the browser's own Popover API;
 * browsers without it hide the buttons in CSS.
 */
export function setupHelpPopovers(root: ParentNode = document): void {
  if (!('popover' in HTMLElement.prototype)) return;
  for (const button of root.querySelectorAll<HTMLButtonElement>('button[popovertarget]')) {
    const pop = document.getElementById(button.getAttribute('popovertarget') ?? '');
    if (!pop) continue;
    pop.addEventListener('beforetoggle', (e) => {
      if ((e as ToggleEvent).newState !== 'open') return;
      const r = button.getBoundingClientRect();
      const width = Math.min(MAX_WIDTH_PX, innerWidth - 2 * MARGIN_PX);
      const left = Math.min(
        Math.max(MARGIN_PX, r.left + r.width / 2 - width / 2),
        innerWidth - width - MARGIN_PX,
      );
      const top = r.bottom + MARGIN_PX / 2;
      Object.assign(pop.style, {
        width: `${width}px`,
        left: `${left}px`,
        top: `${top}px`,
        maxHeight: `${Math.max(120, innerHeight - top - MARGIN_PX)}px`,
      });
    });
  }
}
