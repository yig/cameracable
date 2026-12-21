/**
 * Whether this is a phone or tablet (touch is the main input). They have
 * less memory and cool worse than laptops, and iOS reloads pages that use
 * too much, so the app starts light there.
 */
export function isHandheld(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}
