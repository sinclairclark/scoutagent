#!/usr/bin/env python3
"""Assemble the ScoutAgent demo video: timed stills (slow zoom) + xfades +
narration + burned-in ASS captions -> ~/workspace/scoutagent/docs/demo-video.mp4.

Segment boundaries come from work/timeline.json sentence starts, so visuals
stay in sync with the narration beats.
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = Path.home() / "workspace/scoutagent/docs/demo-video.mp4"
FPS = 30
FADE = 0.5

tl = json.loads((ROOT / "work/timeline.json").read_text())
S = tl["sentences"]  # 1-indexed in comments below
total = tl["total"]

def start(i):  # sentence i (1-based) start
    return S[i - 1]["start"]

# (image, seg_start, seg_end, zoom_in)
segs = [
    ("00-title.png",         0.0,       start(2)),   # hook (s1)
    ("01-setup.png",         start(2),  start(4)),   # meet ScoutAgent + CoinGecko (s2-s3)
    ("02-trace-early.png",   start(4),  start(6)),   # pick pool, run, evidence (s4-s5)
    ("03-trace-mid.png",     start(6),  start(8)),   # checks one by one (s6-s7)
    ("04-trace-late.png",    start(8),  start(9)),   # each check resolves (s8)
    ("05-verdict-sol.png",   start(9),  start(10)),  # SOL/USDC verdict B 71 (s9)
    ("06-verdict-laura.png", start(10), start(12)),  # LAURA F + churn (s10-s11)
    ("01-setup.png",         start(12), start(13)),  # snapshot, no key (s12)
    ("07-settings-live.png", start(13), start(14)),  # live mode + own key (s13)
    ("08-end.png",           start(14), total),      # closing (s14)
]
durs = [round(e - s, 3) for _, s, e in segs]
print("segments:", list(zip([s[0] for s in segs], durs)), "total", round(sum(durs), 2))

cmd = ["ffmpeg", "-y", "-v", "error"]
for i, (img, _, _) in enumerate(segs):
    d = durs[i] + (FADE if i < len(segs) - 1 else 0)
    cmd += ["-loop", "1", "-framerate", str(FPS), "-t", f"{d:.3f}", "-i", str(ROOT / "shots" / img)]
cmd += ["-i", str(ROOT / "audio/narration.wav")]

fc = []
for i in range(len(segs)):
    d = durs[i] + (FADE if i < len(segs) - 1 else 0)
    frames = int(round(d * FPS))
    if i % 2 == 0:
        z = f"z='if(eq(on,0),1.0,min(zoom+0.00022,1.08))'"
    else:
        z = f"z='if(eq(on,0),1.08,max(zoom-0.00022,1.0))'"
    fc.append(
        f"[{i}:v]scale=3840:2160:flags=lanczos,zoompan={z}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'"
        f":d={frames}:s=1920x1080:fps={FPS},format=yuv420p,settb=AVTB[v{i}]")

prev = "v0"
offset = durs[0]
for i in range(1, len(segs)):
    label = f"x{i}"
    fc.append(f"[{prev}][v{i}]xfade=transition=fade:duration={FADE}:offset={offset:.3f}[{label}]")
    prev = label
    if i < len(segs) - 1:
        offset += durs[i]
fc.append(f"[{prev}]subtitles=work/captions.ass[vout]")

cmd += ["-filter_complex", ";".join(fc), "-map", "[vout]", "-map", f"{len(segs)}:a",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "19", "-preset", "medium", "-r", str(FPS),
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-shortest", str(OUT)]
print("running ffmpeg...")
r = subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT)
if r.returncode != 0:
    print(r.stderr[-3000:])
    sys.exit(1)
print("wrote", OUT)
