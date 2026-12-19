import type { Point, Quad } from './homography';

type Vec3 = [number, number, number];

export interface Pose {
  /** Rotation about the vertical axis (radians). */
  yaw: number;
  /** Rotation about the horizontal axis (radians). */
  pitch: number;
  /** Rotation about the viewing axis (radians). */
  roll: number;
  /** Distance from the camera to the rectangle's centre (same units as its size). */
  dist: number;
  /** Sideways and vertical offset of the centre (same units). */
  offset?: [number, number];
}

function rotate([x, y, z]: Vec3, { yaw, pitch, roll }: Pose): Vec3 {
  const a = x * Math.cos(roll) - y * Math.sin(roll);
  const b0 = x * Math.sin(roll) + y * Math.cos(roll);
  const b = b0 * Math.cos(pitch) - z * Math.sin(pitch);
  const c = b0 * Math.sin(pitch) + z * Math.cos(pitch);
  return [a * Math.cos(yaw) + c * Math.sin(yaw), b, -a * Math.sin(yaw) + c * Math.cos(yaw)];
}

/**
 * Corners (pixels, TL TR BR BL) of a w×h rectangle at `pose` as seen by a
 * pinhole camera with focal length `f` (pixels) and its principal point at
 * the centre of a W×H image. For tests and synthetic evaluation.
 */
export function projectRectangle(
  w: number,
  h: number,
  pose: Pose,
  f: number,
  W: number,
  H: number,
): Quad {
  const [ox, oy] = pose.offset ?? [0, 0];
  const corners: Vec3[] = [
    [-w / 2, -h / 2, 0],
    [w / 2, -h / 2, 0],
    [w / 2, h / 2, 0],
    [-w / 2, h / 2, 0],
  ];
  return corners.map((c) => {
    const [x, y, z] = rotate(c, pose);
    const Z = z + pose.dist;
    return [W / 2 + (f * (x + ox)) / Z, H / 2 + (f * (y + oy)) / Z] as Point;
  }) as unknown as Quad;
}
