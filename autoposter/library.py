"""The approved clip library for the filmed reels (data/clip_library.json).

`python -m autoposter.library sheets [category ...]` collects candidates for every category and uploads contact sheets: three moments of each
clip, cropped exactly as the viewer would see it. A person looks at them and writes the ids worth keeping to data/clip_library.json.
Pixabay limits how often one may search, so the search results are fetched slowly and once.
"""
from __future__ import annotations

import io
import json
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

from . import footage as F
from .config import ROOT
from .ff import FFMPEG

FILE = ROOT / "data" / "clip_library.json"
MORE = {   # extra searches, only used while collecting
    "asks": ("woman writing message phone", "man using phone cafe", "girl texting", "typing message mobile", "hand phone screen", "phone sofa home", "phone street woman"),
    "browses": ("woman laptop table", "man laptop couch", "searching internet", "typing laptop home", "tablet woman home", "couple laptop", "student laptop"),
    "night": ("woman laptop night", "phone light face dark", "man phone bed", "insomnia phone", "evening laptop home"),
    "waits": ("bored woman", "waiting woman", "impatient man", "man thinking phone", "sad woman phone", "disappointed woman laptop", "checking phone"),
    "owner": ("entrepreneur", "woman working laptop cafe", "man office desk laptop", "online business woman", "startup laptop work", "manager laptop"),
    "reply": ("woman laughing phone", "happy texting", "smile smartphone", "man smiling phone", "happy woman laptop", "good news phone"),
}


def load() -> dict:
    try:
        return json.loads(FILE.read_text())
    except (OSError, ValueError):
        return {}


def _collect(name: str, limit: int) -> list:
    world = name in F.WORLDS
    queries = F.WORLDS[name][1] if world else F.SCENES[name][2] + MORE.get(name, ())
    need = [F._words(F.WORLDS[name][0] if world else F.SCENES[name][1][0])] if name != "waits" else []
    found = {}
    for q in queries:
        time.sleep(0.8)
        for rank, v in enumerate(F._search(q, "portrait")):
            tags = F._words(v.get("tags"))
            if v["id"] in found or (v.get("duration") or 0) < 5 or not F._best_file(v) or not all(g & tags for g in need) or not F._has_people(v):
                continue
            found[v["id"]] = (rank, v)
    # the best results of every search first, not all results of the first search
    return [v for _, v in sorted(found.values(), key=lambda x: x[0])][:limit]


def _strip(v: dict, work: Path):
    """Three moments in the final vertical crop, from the smallest file."""
    from PIL import Image
    f = min((f for f in v["video_files"] if f.get("width") and f["width"] >= 600), key=lambda f: f["width"], default=None)
    if not f:
        return None
    p = work / f"{v['id']}.mp4"
    try:
        r = requests.get(f["link"], timeout=60)
        r.raise_for_status()
        p.write_bytes(r.content)
        dur = min(4.5, F._duration(p))
        ss = max(0.0, min((F._duration(p) - dur) * 0.35, 4.0))
        crop, px, _ = F._framing(p, ss, dur)
        im = Image.new("RGB", (3 * 112, 198))
        for k, q in enumerate((0.05, 0.5, 0.95)):
            raw = subprocess.run([FFMPEG, "-v", "error", "-ss", f"{ss + dur * q:.2f}", "-i", str(p), "-frames:v", "1", "-vf",
                                  f"{crop}scale=111:198:force_original_aspect_ratio=increase,crop=111:198:(iw-111)*{px:.3f}:(ih-198)*0.4",
                                  "-f", "image2pipe", "-c:v", "png", "-"], capture_output=True, timeout=60).stdout
            im.paste(Image.open(io.BytesIO(raw)).convert("RGB"), (k * 112, 0))
        return im
    except Exception as e:  # noqa: BLE001 - one bad file must not stop the collection
        print(f"[library] {v['id']} skipped ({type(e).__name__})")
        return None
    finally:
        p.unlink(missing_ok=True)


def sheets(names: list, limit: int = 54) -> None:
    from PIL import Image, ImageDraw, ImageFont
    from .publish import blob_upload
    from .render import FONT_BOLD
    font, work = ImageFont.truetype(str(FONT_BOLD), 26), Path(tempfile.mkdtemp())
    for name in names:
        clips = _collect(name, limit)
        with ThreadPoolExecutor(6) as ex:
            strips = list(ex.map(lambda v: _strip(v, work), clips))
        ok = [(v, s) for v, s in zip(clips, strips) if s]
        cols = 6
        im = Image.new("RGB", (cols * 346, -(-len(ok) // cols) * 206), "white")
        d = ImageDraw.Draw(im)
        for i, (_, s) in enumerate(ok):
            x, y = i % cols * 346 + 4, i // cols * 206 + 4
            im.paste(s, (x, y))
            d.rectangle((x, y, x + 40, y + 30), fill="black")
            d.text((x + 4, y), str(i), font=font, fill="white")
        slug = name.replace(" ", "-")
        im.save(work / f"{slug}.jpg", quality=88)
        (work / f"{slug}.json").write_text(json.dumps([{"id": v["id"], "by": F._author(v), "tags": v["tags"], "dur": v["duration"]} for v, _ in ok]))
        print(f"[library] {name}: {len(ok)} clips {blob_upload(work / f'{slug}.jpg', 'curation')} {blob_upload(work / f'{slug}.json', 'curation')}", flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["sheets"]:
        sheets(sys.argv[2:] or [n for n, s in F.SCENES.items() if s[1]] + list(F.WORLDS))
