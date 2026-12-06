# python3 -I make.py : builds the app's art from the black-and-white plates, in the site's look: a 4x4 ordered (Bayer)
# dither in two Vantyx colours. Each PNG is small and drawn at 2x with image-rendering: pixelated.
import sys, os, numpy as np
from PIL import Image
P = os.path.expanduser("~/Documents/projek-token/vantyx/konten-x/_src/plates/")
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = os.path.join(HERE, "..", "ui", "art")
BLUE = ((0x4c, 0x7f, 0xd0), (255, 255, 255)); NAVY = ((0x2a, 0x4f, 0x8f), (0xd4, 0xe2, 0xf6)); DEEP = ((0x13, 0x2a, 0x55), (0x6e, 0x95, 0xd6))
B4 = (np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]) + .5) / 16
def dither(img, box, size, pal, flip=False, gamma=1.0, lo=3, hi=97):
    im = Image.open(img).convert("L").crop(box)
    if flip: im = im.transpose(Image.FLIP_LEFT_RIGHT)
    im = im.resize(size, Image.LANCZOS); a = np.asarray(im, np.float32)
    l, h = np.percentile(a, lo), np.percentile(a, hi); a = np.clip((a - l) / max(1, h - l), 0, 1) ** gamma
    a = a * a * (3 - 2 * a)
    t = np.tile(B4, (size[1] // 4 + 1, size[0] // 4 + 1))[: size[1], : size[0]]
    on = a > t; c0, c1 = np.array(pal[0], np.uint8), np.array(pal[1], np.uint8)
    out = np.where(on[..., None], c1, c0).astype(np.uint8)
    return Image.fromarray(out).convert("P", palette=Image.ADAPTIVE, colors=2)
jobs = [
  # full-height art beside the first-run and unlock screens (portrait)
  ("welcome", os.path.join(HERE, "hero-frame.png"), (820, 0, 1428, 704), (304, 352), BLUE, False, .9),
  ("unlock", os.path.expanduser("~/Documents/projek-token/praeto/brand/vault/guard.png"), (700, 40, 1280, 1024), (290, 492), BLUE, True, .85),
  ("tablet", P + "tablet.png", (430, 0, 1110, 864), (272, 346), BLUE, False, .9),
  ("keys-tall", P + "keys.png", (420, 0, 1150, 864), (292, 346), BLUE, False, .9),
  ("gate-tall", P + "gate.png", (380, 0, 1160, 864), (312, 346), BLUE, False, .9),
  # page banners (wide), navy like the site's feature cards
  ("b-vault", P + "vault.png", (0, 250, 1536, 650), (480, 125), NAVY, False, .9),
  ("b-chain", P + "chain.png", (0, 300, 1536, 700), (480, 125), NAVY, False, 1),
  ("b-legion", P + "legion.png", (0, 360, 1536, 760), (480, 125), NAVY, False, 1),
  ("b-tower", P + "tower.png", (0, 260, 1536, 660), (480, 125), NAVY, False, .9),
  ("b-airgap", P + "airgap.png", (0, 300, 1536, 700), (480, 125), NAVY, False, .65),
  ("b-keys", P + "keys.png", (0, 380, 1536, 780), (480, 125), NAVY, False, .9),
  ("b-gate", P + "gate.png", (0, 200, 1536, 600), (480, 125), NAVY, False, .9),
  # the legion under the sidebar
  ("side", P + "legion.png", (500, 300, 1100, 864), (100, 200), DEEP, False, 1),
]
for name, src, box, size, pal, flip, g in jobs:
    dither(src, box, size, pal, flip, g).save(os.path.join(OUT, name + ".png"), optimize=True)
    print(name, os.path.getsize(os.path.join(OUT, name + ".png")))
