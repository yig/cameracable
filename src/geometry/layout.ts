/** Largest rectangle of the given aspect ratio centred in a box (letterboxing). */
export function fitRect(
  boxWidth: number,
  boxHeight: number,
  aspect: number,
): { x: number; y: number; width: number; height: number } {
  let width = boxWidth;
  let height = Math.round(width / aspect);
  if (height > boxHeight) {
    height = boxHeight;
    width = Math.round(height * aspect);
  }
  return {
    x: Math.floor((boxWidth - width) / 2),
    y: Math.floor((boxHeight - height) / 2),
    width,
    height,
  };
}

/**
 * Output resolution for a straightened screen: keep roughly the detail the
 * camera captured along either side (the quad's sides in camera pixels; a
 * tilted camera foreshortens one of them), at the given aspect, clamped to
 * `maxSize` on either side.
 */
export function outputSize(
  quadPx: { width: number; height: number },
  aspect: number,
  maxSize: number,
): { width: number; height: number } {
  let height = Math.max(1, Math.round(Math.max(quadPx.height, quadPx.width / aspect)));
  let width = Math.round(height * aspect);
  const scale = Math.min(1, maxSize / Math.max(width, height));
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));
  return { width, height };
}
