"""Draws TNet TokenTracker's app icon: a usage ring with a pulse line.

Writes app/assets/icon.png (256 px) and app/assets/icon.ico (16-256 px).
Run:  python tools/make_icon.py
"""
import math
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'app', 'assets')
os.makedirs(OUT, exist_ok=True)

S = 1024  # draw big, scale down for smooth edges
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# tile
d.rounded_rectangle((40, 40, S - 40, S - 40), radius=230, fill=(22, 23, 29, 255), outline=(44, 46, 55, 255), width=8)

# ring track
cx = cy = S / 2
r = 330
w = 92
box = (cx - r, cy - r, cx + r, cy + r)
d.arc(box, 0, 360, fill=(46, 48, 57, 255), width=w)

# gradient arc (blue -> violet), 75% sweep starting at 12 o'clock
c0 = (106, 168, 255)
c1 = (167, 139, 250)
start, sweep = -90, 270
steps = 180
for i in range(steps):
    t = i / (steps - 1)
    col = tuple(int(c0[k] + (c1[k] - c0[k]) * t) for k in range(3)) + (255,)
    a0 = start + sweep * i / steps
    a1 = start + sweep * (i + 1) / steps + 0.6
    d.arc(box, a0, a1, fill=col, width=w)
# round caps
for ang, col in ((start, c0), (start + sweep, c1)):
    rad = math.radians(ang)
    px, py = cx + (r - w / 2 + 1) * math.cos(rad), cy + (r - w / 2 + 1) * math.sin(rad)
    d.ellipse((px - w / 2, py - w / 2, px + w / 2, py + w / 2), fill=col + (255,))

# pulse line through the middle
pts = [(-200, 0), (-95, 0), (-55, -95), (5, 120), (55, -40), (85, 0), (200, 0)]
pts = [(cx + x, cy + y) for x, y in pts]
d.line(pts, fill=(236, 238, 242, 255), width=46, joint='curve')
for x, y in (pts[0], pts[-1]):
    d.ellipse((x - 23, y - 23, x + 23, y + 23), fill=(236, 238, 242, 255))

icon = img.resize((256, 256), Image.LANCZOS)
icon.save(os.path.join(OUT, 'icon.png'))
icon.save(os.path.join(OUT, 'icon.ico'), sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print('wrote', os.path.abspath(OUT))
