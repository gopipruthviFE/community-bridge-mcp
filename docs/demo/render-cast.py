# Render an asciinema v2 cast to raw RGB frames on stdout (for ffmpeg).
import json, sys, pyte
from PIL import Image, ImageDraw, ImageFont

CAST, FPS = sys.argv[1], int(sys.argv[2])
lines = open(CAST).read().splitlines()
hdr = json.loads(lines[0]); ev = [json.loads(l) for l in lines[1:]]
W, H = hdr["width"], hdr["height"]
F = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 15)
FB = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 15)
cw, ch = 9, 19
PADX, TOP, PADB = 16, 38, 14
IW, IH = PADX * 2 + W * cw, TOP + H * ch + PADB
IW += IW % 2; IH += IH % 2
BG = (13, 17, 23)
PAL = {"default": (201, 209, 217), "black": (110, 118, 129), "red": (255, 123, 114),
       "green": (63, 185, 80), "brown": (210, 153, 34), "yellow": (210, 153, 34),
       "blue": (88, 166, 255), "magenta": (188, 140, 255), "cyan": (57, 197, 207),
       "white": (230, 237, 243), "brightblack": (139, 148, 158)}
def col(name, default):
    if name == "default": return default
    if name in PAL: return PAL[name]
    if len(name) == 6:
        try: return tuple(int(name[i:i+2], 16) for i in (0, 2, 4))
        except ValueError: pass
    return default

scr = pyte.Screen(W, H); st = pyte.ByteStream(scr)
def draw():
    im = Image.new("RGB", (IW, IH), BG); d = ImageDraw.Draw(im)
    d.rectangle([0, 0, IW, 28], fill=(22, 27, 34))
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse([14 + i * 20, 8, 26 + i * 20, 20], fill=c)
    d.text((IW // 2 - 170, 6), "community-bridge-mcp: terminal recording", font=F, fill=(139, 148, 158))
    for y in range(H):
        row = scr.buffer[y]
        for x in range(W):
            c = row[x]
            if c.data == " " and c.bg == "default": continue
            px, py = PADX + x * cw, TOP + y * ch
            if c.bg != "default":
                d.rectangle([px, py, px + cw, py + ch], fill=col(c.bg, BG))
            d.text((px, py), c.data, font=FB if c.bold else F, fill=col(c.fg, PAL["default"]))
    return im.tobytes()

end = ev[-1][0] + 0.5; i = 0; t = 0.0; frame = draw(); dirty = False
out = sys.stdout.buffer
while t <= end:
    while i < len(ev) and ev[i][0] <= t:
        if ev[i][1] == "o": st.feed(ev[i][2].encode()); dirty = True
        i += 1
    if dirty: frame = draw(); dirty = False
    out.write(frame); t += 1 / FPS
print(IW, IH, file=sys.stderr)
