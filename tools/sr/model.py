"""The ×2 super-resolution network, shared by train.py and export.py.

Luma only; 4 feature channels per layer with CReLU, so each layer reads one
RGBA texture in the WebGL implementation (src/gl/super-resolution.ts); the
last layer predicts the four sub-pixel residuals over bilinear upsampling.
"""
import torch
import torch.nn as nn
import torch.nn.functional as F


def crelu(x):
    return torch.cat([F.relu(x), F.relu(-x)], 1)


class Net(nn.Module):
    def __init__(self, n_mid=5):
        super().__init__()
        conv = lambda i, o: nn.Conv2d(i, o, 3, padding=1, padding_mode='replicate')
        self.first = conv(1, 4)
        self.mid = nn.ModuleList(conv(8, 4) for _ in range(n_mid))
        self.last = conv(8, 4)

    def forward(self, lr):
        x = self.first(lr)
        for m in self.mid:
            x = m(crelu(x))
        res = F.pixel_shuffle(self.last(crelu(x)), 2)
        return F.interpolate(lr, scale_factor=2, mode='bilinear', align_corners=False) + res
