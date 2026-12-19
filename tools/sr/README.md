# Super-resolution model

The ×2 super-resolution in `src/gl/super-resolution.ts` runs a tiny CNN
(about 1,800 weights; `model.py`) trained here on synthetic screen content.
The weights ship as `src/gl/sr-weights.ts`; you only need this folder to
retrain.

## Retraining

Needs Python 3 with `torch`, `numpy` and `pillow`. A CPU is enough: training
takes about ten minutes on four cores.

```bash
# Fonts to draw the synthetic screens with: any .ttf/.otf files.
fc-list : file | grep -iE '\.(ttf|otf)' | cut -d: -f1 | sort -u > fonts.txt
python gen.py 400 train.npy          # 9,600 training crops
python gen.py 40 val.npy 10000       # 960 validation crops from other screens
python train.py 5 8000               # 5 hidden layers, 8,000 steps -> sr_5.json, sr_5.pt
python export.py sr_5.json sr_5.pt ../../src/gl/sr-weights.ts ../../src/gl/sr-golden.json
```

`train.py` degrades each crop the way the camera and the warp do (blur,
sub-pixel shift, 2× area downsampling, exposure wobble, noise) and learns the
brightness detail missing from bilinear upsampling. `export.py` also writes a
small input/output pair that `src/gl/sr-reference.test.ts` uses to check the
weight layout against PyTorch.

PSNR against the sharp original on the validation crops, by how blurred the
camera image was (Gaussian sigma in original pixels; the app's sharpen pass
followed by bilinear upscaling shown for comparison):

| blur sigma | bilinear | sharpen + bilinear | this model |
| ---------- | -------- | ------------------ | ---------- |
| 0.5        | 23.95    | 24.76              | 26.24      |
| 1.0        | 22.77    | 24.21              | 26.09      |
| 1.5        | 21.69    | 23.09              | 25.10      |
| 2.0        | 20.86    | 21.98              | 23.96      |
| 3.0        | 19.85    | 20.47              | 21.54      |

A model trained only on mild blur (sigma up to 1.3) scores up to 1 dB higher
there but falls behind on heavier blur, so the training blur spans 0.35 to 3.
Sharpening before the model makes it worse (the model already sharpens and
the two overshoot), so the app uses one or the other.
