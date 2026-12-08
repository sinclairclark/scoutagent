#!/usr/bin/env python3
"""ScoutAgent demo: build narration track + ASS captions from work/sentences.txt.

Adapted from ~/workspace/auto-video-pipeline/scripts/build_audio.py:
English TTS, PlayRes 1920x1080, landscape caption style.
Prints TOTAL=<seconds> and per-sentence timings to work/timeline.json.
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LEAD = 1.2      # silence before the first sentence
GAP = 0.55      # silence between sentences
TAIL = 2.5      # silence after the last sentence


def probe_dur(p: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)],
        capture_output=True, text=True, check=True)
    return float(out.stdout.strip())


def ass_ts(sec: float) -> str:
    cs = int(round(sec * 100))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


ASS_HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,DejaVu Sans,40,&H00FFFFFF,&H000000FF,&HCC000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,2,160,160,56,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


CAPTION_FIX = [
    ("SOL U S D C", "SOL/USDC"),
    ("LAURA SOL", "LAURA/SOL"),
    ("seventy-one out of one hundred", "71 out of 100"),
    ("twenty-five out of one hundred", "25 out of 100"),
    ("Under two thousand dollars of liquidity, against one and a half million in daily volume",
     "Under $2,000 of liquidity, against $1.5M in daily volume"),
]


def caption_text(text: str) -> str:
    for a, b in CAPTION_FIX:
        text = text.replace(a, b)
    return text


def wrap(text: str, width: int = 58) -> str:
    """Insert a \\N break so no caption line is overly long."""
    if len(text) <= width:
        return text
    words, lines, cur = text.split(), [], ""
    for w in words:
        if len(cur) + len(w) + 1 > width and cur:
            lines.append(cur)
            cur = w
        else:
            cur = (cur + " " + w).strip()
    if cur:
        lines.append(cur)
    return "\\N".join(lines)


def main() -> int:
    sentences = [l.strip() for l in (ROOT / "work/sentences.txt").read_text().splitlines() if l.strip()]
    clips = []
    for i, text in enumerate(sentences, 1):
        mp3 = ROOT / f"audio/s{i}.mp3"
        if not mp3.exists():
            print(f"synthesizing s{i}: {text[:50]}...")
            subprocess.run(
                ["/opt/hatch/bin/tts", "speak", "--text", text, "--language", "en",
                 "--output", str(mp3)], check=True, capture_output=True, text=True)
        clips.append((mp3, probe_dur(mp3), text))

    timeline, t = [], LEAD
    for mp3, dur, text in clips:
        timeline.append({"file": str(mp3), "start": round(t, 3), "end": round(t + dur, 3), "text": text})
        t += dur + GAP
    total = t - GAP + TAIL

    cmd = ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"]
    for mp3, _, _ in clips:
        cmd += ["-i", str(mp3)]
    fc, labels = [], []
    for i, item in enumerate(timeline, 1):
        ms = int(item["start"] * 1000)
        fc.append(f"[{i}:a]aresample=44100,adelay={ms}:all=1[a{i}]")
        labels.append(f"[a{i}]")
    fc.append(f"[0:a]{''.join(labels)}amix=inputs={len(clips) + 1}:normalize=0,"
              f"atrim=0:{total:.3f},loudnorm=I=-16:TP=-1.5:LRA=11[aout]")
    cmd += ["-filter_complex", ";".join(fc), "-map", "[aout]",
            "-t", f"{total:.3f}", str(ROOT / "audio/narration.wav")]
    subprocess.run(cmd, check=True)

    ass = [ASS_HEADER]
    for item in timeline:
        ass.append(f"Dialogue: 0,{ass_ts(item['start'])},{ass_ts(item['end'])},Cap,,0,0,0,,{wrap(caption_text(item['text']))}")
    (ROOT / "work/captions.ass").write_text("\n".join(ass) + "\n")
    (ROOT / "work/timeline.json").write_text(json.dumps(
        {"total": round(total, 3), "sentences": timeline}, indent=1))
    print(f"TOTAL={total:.3f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
