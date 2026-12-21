/** Gap between a popover and the window's edge or its button (px). */
const MARGIN_PX = 12;
/** Width of help texts and of menus (px). */
const HELP_WIDTH_PX = 360;
const MENU_WIDTH_PX = 260;

/**
 * Place the popovers (`<div popover>` opened by a `popovertarget` button:
 * help texts and menus) next to their button instead of in the middle of
 * the page: below it, or above if there is more room. Opening and closing is
 * the browser's own Popover API; browsers without it hide the buttons in CSS.
 */
export function setupPopovers(root: ParentNode = document): void {
  if (!('popover' in HTMLElement.prototype)) return;
  for (const button of root.querySelectorAll<HTMLButtonElement>('button[popovertarget]')) {
    const pop = document.getElementById(button.getAttribute('popovertarget') ?? '');
    if (!pop) continue;
    pop.addEventListener('beforetoggle', (e) => {
      if ((e as ToggleEvent).newState !== 'open') return;
      const r = button.getBoundingClientRect();
      const widest = pop.classList.contains('menu') ? MENU_WIDTH_PX : HELP_WIDTH_PX;
      const width = Math.min(widest, innerWidth - 2 * MARGIN_PX);
      const left = Math.min(
        Math.max(MARGIN_PX, r.left + r.width / 2 - width / 2),
        innerWidth - width - MARGIN_PX,
      );
      const above = r.top > innerHeight - r.bottom;
      const room = (above ? r.top : innerHeight - r.bottom) - 1.5 * MARGIN_PX;
      Object.assign(pop.style, {
        width: `${width}px`,
        left: `${left}px`,
        top: above ? 'auto' : `${r.bottom + MARGIN_PX / 2}px`,
        bottom: above ? `${innerHeight - r.top + MARGIN_PX / 2}px` : 'auto',
        maxHeight: `${Math.max(120, room)}px`,
      });
    });
  }
}
