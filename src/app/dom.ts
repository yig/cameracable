/** Look up a required element by id, failing loudly if the page changed. */
export function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id} in index.html`);
  return el as T;
}

/** Show or hide the <label> wrapping a control. */
export function showControl(input: HTMLElement, visible: boolean): void {
  const wrapper = input.closest('label') ?? input;
  wrapper.hidden = !visible;
}

/** Change the text of a button that also has an icon, and optionally the icon (a symbol of index.html). */
export function setLabel(button: HTMLElement, text: string, icon?: string): void {
  const label = button.querySelector('.label');
  if (label && label.textContent !== text) label.textContent = text;
  if (icon) button.querySelector('use')?.setAttribute('href', `#i-${icon}`);
}
