/**
 * Deterministic synthetic benchmark: screens projected through a pinhole
 * camera at realistic poses, with varied content, lighting and devices.
 */
import type { Quad } from '../src/geometry/homography';
import { projectRectangle, type Pose } from '../src/geometry/projection';
import type { SceneOptions } from '../src/detect/synthetic';

export const FRAME_W = 1280;
export const FRAME_H = 720;
/** Typical phone/laptop camera: ~70° horizontal field of view. */
const FOCAL = 920;

export interface EvalScene {
  name: string;
  /** Known limitations: reported, but not held to the thresholds. */
  expectedFailure?: string;
  truth: Quad;
  aspect: number;
  options: SceneOptions;
}

const slides: SceneOptions['content'] = [
  [0, 0, 1, 0.1],
  [0.07, 0.18, 0.62, 0.22],
  [0.07, 0.27, 0.7, 0.31],
  [0.07, 0.36, 0.55, 0.4],
  [0.1, 0.55, 0.25, 0.9],
  [0.35, 0.65, 0.5, 0.9],
  [0.6, 0.5, 0.75, 0.9],
];

const phoneUi: SceneOptions['content'] = [
  [0, 0, 1, 0.06],
  [0.08, 0.12, 0.92, 0.3],
  [0.08, 0.36, 0.6, 0.39],
  [0.08, 0.43, 0.75, 0.46],
  [0, 0.92, 1, 1],
];

interface Variant {
  name: string;
  w: number;
  h: number;
  pose: Pose;
  extra?: Partial<SceneOptions>;
  expectedFailure?: string;
}

const laptop = (
  name: string,
  pose: Pose,
  extra?: Partial<SceneOptions>,
  expectedFailure?: string,
): Variant => ({
  name,
  w: 16,
  h: 10,
  pose,
  extra: { content: slides, contentLevel: 70, ...extra },
  expectedFailure,
});

const phone = (name: string, pose: Pose, extra?: Partial<SceneOptions>): Variant => ({
  name,
  w: 9,
  h: 19.5,
  pose,
  extra: { content: phoneUi, contentLevel: 60, cornerRadius: 0.09, bezel: 0.02, ...extra },
});

const variants: Variant[] = [
  laptop('laptop, facing', { yaw: 0.05, pitch: 0.03, roll: 0.01, dist: 30 }),
  laptop('laptop, from the left', { yaw: 0.55, pitch: 0.15, roll: 0.03, dist: 32 }),
  laptop('laptop, from the right, above', { yaw: -0.5, pitch: 0.4, roll: -0.04, dist: 30 }),
  laptop('laptop, steep angle', { yaw: 0.85, pitch: 0.2, roll: 0.02, dist: 26 }),
  laptop('laptop, small and far', { yaw: 0.3, pitch: 0.2, roll: 0, dist: 70, offset: [6, -3] }),
  laptop('laptop, filling the frame', { yaw: 0.1, pitch: 0.1, roll: 0.02, dist: 19 }),
  laptop(
    'laptop, lit room',
    { yaw: 0.35, pitch: 0.2, roll: 0, dist: 32 },
    { background: 140, screenLevel: 235, bezel: 0.025, noise: 6 },
  ),
  laptop(
    'laptop, against a bright wall',
    { yaw: -0.25, pitch: 0.1, roll: 0.02, dist: 30 },
    { background: 230, floor: [0.72, 110], screenLevel: 240, bezel: 0.005 },
  ),
  laptop(
    'laptop, desk lamp in view',
    { yaw: 0.3, pitch: 0.15, roll: 0, dist: 34 },
    { distractors: [[1100, 40, 1200, 160, 255]] },
  ),
  laptop(
    'laptop, noisy low light',
    { yaw: 0.4, pitch: 0.2, roll: 0, dist: 32 },
    { screenLevel: 150, background: 12, noise: 12 },
  ),
  laptop(
    'laptop, slightly out of focus',
    { yaw: 0.3, pitch: 0.25, roll: 0.02, dist: 30 },
    { blur: 2 },
  ),
  laptop(
    'laptop, rounded corners and notch',
    { yaw: 0.3, pitch: 0.2, roll: 0, dist: 30 },
    { cornerRadius: 0.02, notch: [0.45, 0.55, 0.03] },
  ),
  laptop(
    'laptop, dark mode reaching the edges',
    { yaw: 0.3, pitch: 0.2, roll: 0, dist: 30 },
    {
      screenLevel: 45,
      content: [
        [0.1, 0.2, 0.6, 0.24],
        [0.1, 0.3, 0.7, 0.34],
      ],
      contentLevel: 200,
    },
  ),
  phone('phone, portrait, facing', { yaw: 0.05, pitch: 0.05, roll: 0.02, dist: 30 }),
  phone('phone, portrait, tilted back', { yaw: 0.2, pitch: 0.5, roll: 0.05, dist: 28 }),
  phone('phone, portrait, from the side', { yaw: -0.6, pitch: 0.1, roll: -0.03, dist: 30 }),
  phone(
    'phone, with notch',
    { yaw: 0.25, pitch: 0.3, roll: 0.02, dist: 28 },
    { notch: [0.35, 0.65, 0.035] },
  ),
  phone(
    'phone, dark mode on a desk',
    { yaw: 0.15, pitch: 0.45, roll: -0.1, dist: 30 },
    { background: 120, screenLevel: 35, contentLevel: 190, content: [[0.1, 0.2, 0.9, 0.23]] },
  ),
  {
    name: 'phone, landscape',
    w: 19.5,
    h: 9,
    pose: { yaw: 0.3, pitch: 0.3, roll: 0.03, dist: 34 },
    extra: { content: slides, contentLevel: 70, cornerRadius: 0.05, bezel: 0.02 },
  },
  {
    name: 'tablet 4:3',
    w: 12,
    h: 9,
    pose: { yaw: -0.35, pitch: 0.25, roll: 0.02, dist: 30 },
    extra: { content: slides, contentLevel: 70, cornerRadius: 0.03, bezel: 0.04 },
  },
];

export function syntheticScenes(): EvalScene[] {
  return variants.map((v, i) => {
    const truth = projectRectangle(v.w, v.h, v.pose, FOCAL, FRAME_W, FRAME_H);
    return {
      name: v.name,
      expectedFailure: v.expectedFailure,
      truth,
      aspect: v.w / v.h,
      options: {
        width: FRAME_W,
        height: FRAME_H,
        screen: truth,
        samples: 2,
        seed: i + 1,
        ...v.extra,
      },
    };
  });
}
