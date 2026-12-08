#!/usr/bin/env python3
"""Title + end cards for the ScoutAgent demo video (1920x1080, app-matched dark theme)."""
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

OUT = Path(__file__).resolve().parent / "shots"
BG = (11, 15, 22)
PANEL = (21, 27, 38)
AMBER = (232, 163, 61)
TEXT = (232, 236, 241)
MUTED = (148, 163, 184)
BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def centered(d, y, text, font, fill):
    w = d.textlength(text, font=font)
    d.text(((1920 - w) / 2, y), text, font=font, fill=fill)
    return y + font.size


def base():
    img = Image.new("RGB", (1920, 1080), BG)
    return img, ImageDraw.Draw(img)


def mark(d, cx=960, top=300, size=150):
    d.rounded_rectangle([cx - size // 2, top, cx + size // 2, top + size], radius=28, fill=AMBER)
    f = ImageFont.truetype(BOLD, 64)
    w = d.textlength("SA", font=f)
    d.text((cx - w / 2, top + size / 2 - 40), "SA", font=f, fill=(20, 16, 10))


# ---- title card ----
img, d = base()
mark(d)
centered(d, 510, "ScoutAgent", ImageFont.truetype(BOLD, 110), TEXT)
centered(d, 660, "Autonomous due diligence for Solana pools", ImageFont.truetype(REG, 44), MUTED)
centered(d, 760, "Every claim traced to evidence.", ImageFont.truetype(REG, 44), MUTED)
centered(d, 845, "Data by CoinGecko", ImageFont.truetype(BOLD, 34), AMBER)
img.save(OUT / "00-title.png")

# ---- end card ----
img, d = base()
mark(d, top=270)
centered(d, 480, "ScoutAgent", ImageFont.truetype(BOLD, 96), TEXT)
centered(d, 620, "Due diligence at machine speed — with the evidence shown.", ImageFont.truetype(REG, 42), MUTED)
centered(d, 720, "Runs in your browser · Snapshot or live CoinGecko data", ImageFont.truetype(REG, 38), MUTED)
centered(d, 795, "Data by CoinGecko", ImageFont.truetype(BOLD, 34), AMBER)
centered(d, 848, "ScoutAgent files opinions, not financial advice.", ImageFont.truetype(REG, 28), MUTED)
img.save(OUT / "08-end.png")
print("cards written")
