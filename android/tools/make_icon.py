#!/usr/bin/env python3
"""生成启动图标（红/蓝对角 + 白色"田"字），不依赖字体。用法：make_icon.py <res_dir>"""
import sys, os
from PIL import Image, ImageDraw

def make(size, out):
    S = size * 4  # 4x 超采样
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 圆角底板
    r = int(S * 0.22)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=(13, 20, 32, 255))
    # 对角红/蓝
    d.polygon([(r * 0.4, 0), (S, 0), (0, S), (0, r * 0.4)], fill=(214, 62, 52, 255))
    d.polygon([(S - r * 0.4, 0), (S, 0), (S, S), (S - r * 3, S)], fill=(46, 122, 196, 255))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=255)
    img.putalpha(mask)
    d = ImageDraw.Draw(img)
    # 白色"田"
    m = int(S * 0.20)
    w = int(S * 0.085)
    x0, y0, x1, y1 = m, m, S - m, S - m
    cx, cy = S // 2, S // 2
    for box in (
        (x0, y0, x1, y0 + w), (x0, y1 - w, x1, y1), (x0, y0, x0 + w, y1), (x1 - w, y0, x1, y1),
        (cx - w // 2, y0, cx + w // 2, y1), (x0, cy - w // 2, x1, cy + w // 2),
    ):
        d.rounded_rectangle(box, radius=w // 3, fill=(255, 255, 255, 240))
    img = img.resize((size, size), Image.LANCZOS)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img.save(out)

if __name__ == "__main__":
    res = sys.argv[1] if len(sys.argv) > 1 else "res"
    for dens, size in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        make(size, os.path.join(res, "mipmap-" + dens, "ic_launcher.png"))
    print("icons written to", res)
