# Train the tiny ×2 super-resolution CNN (model.py) for screen content on
# synthetic screens (gen.py), degraded the way a camera and the warp degrade
# them: blur, sub-pixel shift, 2× area downsampling, exposure wobble, noise.
#   python gen.py 400 train.npy && <make val.npy, see README> && python train.py 5 12000
import json, sys, time, numpy as np, torch, torch.nn.functional as F
from model import Net
torch.manual_seed(0); np.random.seed(0)
N_MID = int(sys.argv[1]) if len(sys.argv) > 1 else 5
ITERS = int(sys.argv[2]) if len(sys.argv) > 2 else 6000
def luma(a): return torch.from_numpy((a.astype(np.float32) @ np.array([0.2126, 0.7152, 0.0722], np.float32)) / 255.0)[:, None]
train = luma(np.load('train.npy')); val = luma(np.load('val.npy'))

def gauss_blur(x, sigma):
    # per-sample sigma, 13x13 separable kernel (wide enough for sigma 3)
    k = torch.arange(-6, 7, dtype=torch.float32)
    g = torch.exp(-(k[None] ** 2) / (2 * sigma[:, None] ** 2)); g = g / g.sum(1, keepdim=True)
    B = x.shape[0]
    xp = F.pad(x, (6, 6, 6, 6), mode='replicate')
    xh = F.conv2d(xp.transpose(0, 1), g[:, None, None, :], groups=B).transpose(0, 1)
    return F.conv2d(xh.transpose(0, 1), g[:, None, :, None], groups=B).transpose(0, 1)

def degrade(hr):
    B = hr.shape[0]
    # camera blur, from nearly sharp to badly out of focus (log-uniform)
    x = gauss_blur(hr, torch.empty(B).uniform_(np.log(0.35), np.log(3.0)).exp())
    # sub-pixel misalignment from the camera and the warp
    shift = torch.empty(B, 1, 1, 2).uniform_(-1, 1) / hr.shape[-1]
    base = F.affine_grid(torch.eye(2, 3)[None].repeat(B, 1, 1), hr.shape, align_corners=False)
    x = F.grid_sample(x, base + shift, mode='bilinear', padding_mode='border', align_corners=False)
    lr = F.avg_pool2d(x, 2)
    # exposure/contrast wobble and sensor noise left after denoising
    a = torch.empty(B, 1, 1, 1).uniform_(0.85, 1.05); b = torch.empty(B, 1, 1, 1).uniform_(-0.03, 0.05)
    lr = lr * a + b + torch.randn_like(lr) * torch.empty(B, 1, 1, 1).uniform_(0, 0.012)
    hr = hr * a + b
    return lr.clamp(0, 1), hr.clamp(0, 1)

def psnr(a, b): return (10 * torch.log10(1 / F.mse_loss(a, b))).item()

net = Net(N_MID)
print('params', sum(p.numel() for p in net.parameters()))
opt = torch.optim.Adam(net.parameters(), lr=3e-3)
sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=3e-3, total_steps=ITERS)
torch.manual_seed(1); vlr, vhr = degrade(val)
t0 = time.time()
for it in range(ITERS):
    idx = torch.randint(0, train.shape[0], (64,))
    lr, hr = degrade(train[idx])
    loss = F.l1_loss(net(lr), hr)
    opt.zero_grad(); loss.backward(); opt.step(); sched.step()
    if it % 1000 == 0 or it == ITERS - 1:
        with torch.no_grad():
            print(it, f'loss {loss.item():.4f} val psnr {psnr(net(vlr), vhr):.2f} ({time.time() - t0:.0f}s)', flush=True)
with torch.no_grad():
    bil = F.interpolate(vlr, scale_factor=2, mode='bilinear', align_corners=False)
    bic = F.interpolate(vlr, scale_factor=2, mode='bicubic', align_corners=False).clamp(0, 1)
    print(f'val PSNR: bilinear {psnr(bil, vhr):.2f}  bicubic {psnr(bic, vhr):.2f}  model {psnr(net(vlr).clamp(0, 1), vhr):.2f}')
torch.save(net.state_dict(), f'sr_{N_MID}.pt')
json.dump({k: v.tolist() for k, v in net.state_dict().items()}, open(f'sr_{N_MID}.json', 'w'))
