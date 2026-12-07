#!/usr/bin/env python3
"""Draws two made-up receipts (no real shop's receipt, no real person) that are hard to read: tilted, speckled
and JPEG-damaged (receipt-tilted-speckled.jpg), and faint grey print with specks (receipt-faded.jpg).
tests/ocr.test.cjs reads them with the app's reader. Needs Pillow and the Liberation and FreeFont fonts. Run it
only to change the pictures: they are kept in the repo."""
import json, os, random
from PIL import Image, ImageDraw, ImageFilter, ImageFont
OUT = os.path.dirname(os.path.abspath(__file__))
F = "/usr/share/fonts/truetype/"
random.seed(7)

def font(name, size): return ImageFont.truetype(F + name, size)

def page(rows, size=(1100, 900), bg=250, ink=25, fnt="dejavu/DejaVuSans.ttf", bold="dejavu/DejaVuSans-Bold.ttf", fs=24, lead=44, x0=50):
    img = Image.new("L", size, bg); d = ImageDraw.Draw(img); y = 40
    for r in rows:
        if r is None: y += lead // 2; continue
        if isinstance(r, str): r = [(r, 0, False)]
        for text, x, b in r:
            d.text((x0 + x, y), text, fill=ink, font=font(bold if b else fnt, fs))
        y += lead
    return img

def photo(img, angle=0, blur=0.0, noise=0, bgcol=90, pad=60, jpeg=None, scale=1.0, name="x"):
    if blur: img = img.filter(ImageFilter.GaussianBlur(blur))
    if noise:
        px = img.load(); w, h = img.size
        for _ in range(noise):
            x, y = random.randrange(w), random.randrange(h); px[x, y] = random.choice([0, 120, 255])
    big = Image.new("L", (img.width + 2 * pad, img.height + 2 * pad), bgcol); big.paste(img, (pad, pad))
    if angle: big = big.rotate(angle, fillcolor=bgcol, resample=Image.BICUBIC, expand=False)
    if scale != 1.0: big = big.resize((int(big.width * scale), int(big.height * scale)), Image.LANCZOS)
    path = os.path.join(OUT, name + ".jpg")
    big.convert("RGB").save(path, quality=jpeg or 92)
    return os.path.basename(path)

truth = {}
# ---- Receipts (Budget and Home and Warranty Life).
def receipt(name, lines, width=620, fnt="dejavu/DejaVuSansMono.ttf", fs=28, lead=46, ink=30, bg=248, **ph):
    rows = []
    cols = int((width - 80) / (fs * 0.6))
    for l in lines:
        if l is None: rows.append(None); continue
        if isinstance(l, tuple):
            a, b = l; rows.append([(a, 0, False), (b.rjust(9), (cols - 9) * fs * 0.6, False)])
        else: rows.append([(l, 0, False)])
    img = page(rows, size=(width, 80 + lead * len(rows)), bg=bg, ink=ink, fnt=fnt, bold=fnt, fs=fs, lead=lead, x0=36)
    return photo(img, name=name, **ph)

R = [
    ("receipt-tilted-speckled", ["OAKWOOD HARDWARE", "410 PINE AVE", "DAYTON, OH 45402", "10/03/2026 2:15 PM", ("CIRCULAR SAW 7-1/4", "89.99"), ("SAW BLADE 24T", "14.49"), ("SUBTOTAL", "104.48"), ("SALES TAX 7.25%", "7.57"), ("TOTAL", "$112.05"), "1 YEAR LIMITED WARRANTY", "KEEP RECEIPT FOR RETURNS"],
     dict(fnt="liberation/LiberationMono-Regular.ttf", fs=26), dict(angle=-2.0, blur=0.8, noise=4000, bgcol=120, jpeg=65),
     {"store": "Oakwood Hardware", "date": "2026-10-03", "total": 112.05, "items": [["CIRCULAR SAW", 89.99], ["SAW BLADE", 14.49]], "warrantyMonths": 12}),
    ("receipt-faded", ["SAFEWAY", "1200 OAK ST", "OAKLAND CA 94612", "12/01/2026", ("ORGANIC SPINACH", "3.99"), ("CHICKEN BREAST", "9.87"), ("RICE 5LB", "6.49"), ("SUBTOTAL", "20.35"), ("TAX", "0.00"), ("TOTAL", "20.35")],
     dict(fnt="freefont/FreeMono.ttf", fs=30, ink=150, bg=232, lead=50), dict(angle=-0.7, blur=1.1, noise=2500, bgcol=200),
     {"store": "Safeway", "date": "2026-12-01", "total": 20.35, "items": [["SPINACH", 3.99], ["CHICKEN", 9.87], ["RICE", 6.49]]}),
]
for name, lines, rk, ph, t in R:
    f = receipt(name, lines, **rk, **ph); t["kind"] = "receipt"; truth[f] = t
print(json.dumps(truth, indent=1))
