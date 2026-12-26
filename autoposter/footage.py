"""'Real footage' reels: genuinely filmed clips (Pixabay or Pexels, free for commercial use), cut to our own story.

The LLM writes a short live-action script where every shot carries a search query for a clip that a camera
operator could really have filmed. We fetch candidates, let the vision model look at them and pick the most
natural and consistent ones, then cut them to the voiceover. No 3D and no filters: just a light colour match,
punch-in cuts, captions and the same phone / notification UI as the other story reels.
"""
import io
import re
import json
import random
import subprocess
from pathlib import Path

import numpy as np
import requests

from .config import ROOT, env
from .ff import FFMPEG

LOOK = "real_footage"
W, H = 1080, 1920
APIS = ("https://api.pexels.com/v1/videos/search", "https://api.pexels.com/videos/search")


class FootageError(RuntimeError):
    pass


def available() -> bool:
    return bool(env("PIXABAY_API_KEY", required=False) or env("PEXELS_API_KEY", required=False))


SCRIPT = """
Write ONE live-action Instagram Reel about: "{pillar}". The film is ALREADY SHOT. You write the voiceover for these five pictures, in this order.
It is ONE small true-to-life story in ONE {world}: people there have their hands full, a customer asks something on the website, nobody can answer,
then the assistant on the website answers.

THE FILM
1. IN THE {world_caps}: {work1}.
2. THE CUSTOMER: {who} typing the question on a phone. On screen: the question.
3. BACK IN THE {world_caps}: {work2}. On screen: the same question, still without a reply.
4. THE SAME CUSTOMER reading the phone. On screen: the question, then the answer of the website assistant.
5. IN THE {world_caps}: {end}. Then the logo.

STORY SHAPE: {shape}
Recent questions to avoid: {avoid}

FIRST decide the customer's question. It is about: {ask}. Write it the way a real customer types (4-9 words, ends with "?").
"answer": what the assistant replies (4-10 words): it really answers THAT question and moves it forward (a time, a choice, a next step).
"moment": weekday and time of the story, written like "Weekday, H:MM AM/PM": the hour when a {world} is really at its busiest.
"lines": exactly 5, one per picture, 5-10 words each, simple spoken English:
 line 1: the headline, shown large. It names the work seen in picture 1 and the problem, so that a viewer knows in two seconds that this is about a
   {world} and unanswered customers (pattern: "Your hands are in the dough. A customer is waiting.").
 line 2: what this customer wants to know, in plain words, repeating the main word of the question. Mention the website.
 line 3: why nobody answers: the hands are busy with exactly what picture 3 shows.
 line 4: the assistant on the website answers, and what the customer can do now (same subject as the question).
 line 5: {cta_rule}.
Someone who only HEARS it understands the story; someone who only SEES it understands the same story. Never talk about anything that is not in the
picture or on the screen. "you" is always the owner of the {world}. The lines follow from each other like one thought.
TONE: calm and precise like a film by Apple or Shopify. No hype, no slang, no jokes, no exclamation marks. Correct punctuation.
Never write prices or amounts of money, names of people or businesses, results or promises ("more clients", "double", "answers every question"); only say that something is booked if the answer on screen books it, and never present this as a real client.
hooks: 3 alternatives for line 1, each fitting picture 1 {{"text": 5-10 words, "type": question|bold_claim|number|pain|curiosity|myth}}; "best_hook": 0-2.
cta: max 7 words. topic: max 8 words.
Caption: 2-3 short lines in the same calm voice about this same story in a {world}, ending with a real question for owners. No emojis. hashtags: exactly {hashtags_count}.
Return ONLY JSON: {{"topic","question","answer","moment","lines","hooks","best_hook","cta","caption","hashtags"}}
"""

SHAPES = {
    "owner": "told to the owner, second by second: what happens on the website while the hands are busy.",
    "customer": "told from the customer's side: one simple question, and how it feels to get no answer, then an answer.",
    "lesson": "one calm lesson: the work was never the problem, the unanswered question was.",
    "contrast": "the contrast between how well the work is done and how quiet the website is.",
}
MONEY = re.compile(r"[$€£]\s?\d|\b(dollars?|euros?|bucks|usd|eur|lei|pounds?)\b", re.I)
FILLER = set("a an the do you your have is are can i we for of on in at to and or this that it there my our with any get be will would like how what when "
             "please still long does".split())


def _keywords(text) -> set:
    return _words(text) - {_w for f in FILLER for _w in _words(f)}


def _shots(o: dict, film: dict) -> list:
    """The five shots of the film with the same conversation on screen from the question to the answer."""
    q, a = ({"from": who, "text": o[k]} for who, k in (("customer", "question"), ("ai", "answer")))
    title = f"{film['place'].capitalize()} website"
    ui = [{"type": "none"},
          {"type": "chat", "title": title, "status": "Online", "messages": [q], "seen": 0},
          {"type": "chat", "title": title, "status": "No reply yet", "messages": [q], "seen": 1},
          {"type": "chat", "title": title, "status": "Assistant online", "messages": [q, a], "seen": 1},
          {"type": "endcard"}]
    return [{"scene": sc, "line": ln, "ui": u, "mood": m, "query": "", "alt": "",
             # fields the shared timeline / overlay expects
             "set": "real", "era": "now", "time": "day", "transition": "cut", "icon": "star", "cast": [], "props": []}
            for sc, ln, u, m in zip(("work", "asks", "work", "reply", "end"), o["lines"], ui, ("neutral", "neutral", "bad", "good", "good"))]


def check_script(o: dict, film: dict) -> None:
    """Refuses a script that is not one story about this place and this question."""
    from .story import _short
    for k in ("question", "answer", "moment"):
        o[k] = _short(o.get(k), 90)
        if not o[k]:
            raise ValueError(f"{k} is missing")
    if not isinstance(o.get("lines"), list) or len(o["lines"]) != 5:
        raise ValueError("exactly 5 lines are needed")
    o["lines"] = [_short(x, 160) for x in o["lines"]]
    if any(not 3 <= len(x.split()) <= 14 for x in o["lines"]):
        raise ValueError("a line is too short or too long")
    if not o["question"].endswith("?") or not 3 <= len(o["question"].split()) <= 12 or len(o["answer"].split()) > 14:
        raise ValueError("the question or the answer is not usable")
    if MONEY.search(" ".join([o["question"], o["answer"], str(o.get("caption")), *o["lines"]])):   # an invented price would be taken for a real one
        raise ValueError("no prices or amounts of money")
    # the same subject in the voice and on the screen; the first letters are enough ("wedding" / "weddings", "color" / "coloring")
    stem = lambda *t: {w[:4] for x in t for w in _keywords(x)}  # noqa: E731
    if not stem(o["question"], o["answer"]) & stem(*o["lines"][1:4]):
        raise ValueError(f"the voice does not talk about the customer's question: {o['question']} / {o['lines'][1]} / {o['lines'][3]}")
    if not any(w in " ".join(o["lines"][1:4]).lower() for w in ("website", "site", "page", "online")):
        raise ValueError("the website is never mentioned")


def generate_footage_story(cfg: dict, history: list) -> dict:
    """Chooses the pictures first (one place, one customer), then has the voiceover written for exactly these pictures."""
    from .content import BRAND, _ctx, _need
    from .learning import choose_hook
    from .llm import generate
    from .story import _short
    ctx = _ctx(cfg, history, "reel")
    plans = [h.get("plan") or {} for h in history or [] if (h.get("plan") or {}).get("look") == LOOK]
    shape = random.choice([k for k in SHAPES if k not in [p.get("story_type") for p in plans[-2:]]])
    film = pick_film(history)
    place = film["place"]
    dm = cfg.get("dm") or {}
    topics = [x.strip() for x in film["can_ask"].split(",")]
    asked = [p.get("ask") for p in plans[-20:]]
    ask = random.choice([x for x in topics if x not in asked] or topics)
    ctx.update(world=place, world_caps=place.upper(), work1=film["clips"][0]["shows"], who=film["who"], work2=film["clips"][2]["shows"], end=film["clips"][4]["shows"],
               ask=ask, shape=SHAPES[shape], avoid=json.dumps([p["question"] for p in plans[-6:] if p.get("question")]),
               cta_rule=(f'the call to action, spoken over picture 5: tell owners to comment "{dm["keyword"]}" to get {dm.get("offer") or "a free demo"} (max 10 words)'
                         if dm.get("enabled") and dm.get("keyword") else f'the call to action: "Follow {ctx["name"]} for more."'))

    def check(o):
        _need(o, "topic", "question", "answer", "lines", "caption", "hashtags")
        check_script(o, film)
        hooks = [h for h in (o.get("hooks") or []) if isinstance(h, dict) and h.get("text") and 3 <= len(str(h["text"]).split()) <= 12]
        if hooks:
            try:
                best = int(o.get("best_hook", 0))
            except (TypeError, ValueError):
                best = 0
            pick = hooks[choose_hook(hooks, best, random.Random())]
            o["lines"][0] = _short(pick["text"], 160)
            o["hook_type"], o["hook_options"] = pick.get("type", ""), [{"text": h["text"], "type": h.get("type")} for h in hooks]
        o["shots"], o["cast"] = _shots(o, film), []
        o["hook"], o["story_type"] = o["lines"][0], shape
        o["cta"] = _short(o.get("cta") or cfg["brand"]["call_to_action"], 60)
        o["_voice_rate"] = "+0%"   # calm, unhurried read

    post = generate(BRAND.format(**ctx) + SCRIPT.format(**ctx), cfg, validate=check)
    post.update(pillar=ctx["pillar"], business=place, business_name=place.title(), label=f"{place.capitalize()}  ·  {post['moment']}", ask=ask, _film=film)
    return post


# ====================================================================== the approved films
LIBRARY = ROOT / "data" / "clip_library.json"


def _last_used(history: list) -> dict:
    """{clip id: how recently it was used, higher = more recent}"""
    return {c.get("id"): i for i, h in enumerate((history or [])[-60:]) for c in ((h.get("plan") or {}).get("clips") or [])}


def pick_film(history: list, need: float = 5.0) -> dict:
    """One place and one customer from the library a person has approved, those not seen for the longest time first."""
    lib = json.loads(LIBRARY.read_text())
    used = _last_used(history)
    seen = [(h.get("plan") or {}).get("business") for h in (history or [])]
    last = lambda n: max((i for i, x in enumerate(seen) if x == n), default=-1)  # noqa: E731

    def clip(c):
        v = _by_id(f"pixabay-{c['id']}")
        return {**v, "shows": c.get("shows", "")} if v and (v.get("duration") or 0) >= need and _best_file(v) else None

    def fresh(cs):
        cs = random.sample(cs, len(cs))
        return sorted(cs, key=lambda c: used.get(f"pixabay-{c['id']}", -1))

    people = random.sample(lib["customers"], len(lib["customers"]))
    for p in sorted(people, key=lambda p: used.get(f"pixabay-{p['ask']}", -1)):
        ask, reply = clip({"id": p["ask"]}), clip({"id": p["reply"]})
        if ask and reply:
            break
    else:
        raise FootageError("no customer clip is available")
    names = random.sample(list(lib["places"]), len(lib["places"]))
    for name in sorted(names, key=last):
        pl = lib["places"][name]
        end = next(filter(None, map(clip, fresh(pl["end"]))), None)
        work = [v for v in map(clip, fresh([c for c in pl["work"] if not end or f"pixabay-{c['id']}" != end["id"]])) if v][:2]
        if end and len(work) == 2:
            print(f"[footage] film: {name}, {p['who']}")
            return {"place": name, "who": p["who"], "can_ask": pl["can_ask"], "clips": [work[0], ask, work[1], reply, end]}
    raise FootageError("not enough approved clips for one film")


def _by_id(vid: str) -> dict | None:
    return next((v for v in _pixabay("", vid.removeprefix("pixabay-")) if v["id"] == vid), None)


# ====================================================================== collecting candidates (python -m autoposter.library)
# Businesses that stock libraries really have good, plentiful footage of: (words a clip must be tagged with, searches)
WORLDS = {
    "coffee shop": ("coffee barista cafe espresso cappuccino latte", ("barista coffee shop", "coffee machine espresso", "barista pouring latte", "cafe customer coffee", "coffee shop counter")),
    "gym": ("gym fitness workout training dumbbell trainer", ("gym training", "personal trainer gym", "fitness workout gym", "gym dumbbells man", "gym woman exercise")),
    "barber shop": ("barber hairdresser haircut beard salon shave", ("barber shop", "barber cutting hair", "beard trimming barber", "haircut scissors", "hairdresser salon")),
    "restaurant": ("chef restaurant kitchen cook cooking waiter plate", ("chef cooking restaurant", "restaurant kitchen", "chef plating food", "waiter restaurant", "restaurant table food")),
    "bakery": ("bakery baker bread dough pastry flour", ("bakery baker", "baker dough hands", "bread oven bakery", "pastry chef", "fresh bread")),
    "design studio": ("office team meeting coworking business laptop startup", ("office team meeting", "coworking office", "business team laptop", "startup office people", "colleagues discussing office")),
}


# What the camera may show. Every line of the script is written for one of these, so the picture always says what the voice says.
# name: (description for the writer and the editor, groups of tags - one word of EVERY group is required, searches)
PHONE = "phone smartphone mobile cellphone texting"
LAPTOP = "laptop computer notebook macbook tablet"
SCENES = {
    "asks": ("a customer writing on a phone: the person or their hands with the phone clearly recognisable", (PHONE,),
             ("woman typing smartphone", "man texting phone", "hands typing phone", "person using smartphone", "woman phone cafe")),
    "browses": ("a customer looking at a website on a laptop or phone", (LAPTOP + " " + PHONE,),
                ("woman using laptop home", "man browsing laptop", "online shopping laptop", "person laptop sofa", "woman laptop cafe")),
    "night": ("someone on a phone or laptop late in the evening, after closing time", (LAPTOP + " " + PHONE, "night evening bed bedroom dark lamp late sofa"),
              ("woman phone bed night", "man laptop night", "person phone dark room", "working late laptop night", "phone evening sofa")),
    "waits": ("a person looking at a phone or laptop with a serious, thoughtful or impatient face, as if no answer came",
              (LAPTOP + " " + PHONE, "waiting bored sad serious thinking worried tired stress stressed frustrated upset problem confused pensive"),
              ("woman waiting phone", "bored man phone", "serious woman smartphone", "worried woman phone", "thinking man laptop", "tired woman laptop", "man looking phone street")),
    "busy": ("the owner or staff of the {world} busy with work or customers", None, ()),
    "owner": ("the business owner at a laptop, reading or answering customers", (LAPTOP, "business work working office entrepreneur owner businesswoman businessman freelancer job"),
              ("small business owner laptop", "entrepreneur working laptop", "businesswoman laptop office", "man working laptop office", "freelancer laptop")),
    "reply": ("a customer reading a message on the phone and smiling", (PHONE, "smile smiling happy laughing cheerful joy fun positive"),
              ("woman smiling phone", "happy man smartphone", "smiling texting phone", "laughing phone message", "happy woman reading phone")),
    "visit": ("the customer being looked after in the {world}, or the owner at ease there", None, ()),
}
PEOPLE = set("man woman men women girl guy lady male female people person hand hands face worker team colleague businessman businesswoman "
             "barista barber hairdresser stylist chef cook waiter waitress baker florist carpenter craftsman mechanic trainer athlete instructor customer".split())


def _has_people(v: dict) -> bool:
    return bool(PEOPLE & set(re.findall(r"[a-z]+", str(v.get("tags")).lower())))


# ====================================================================== finding clips
FAKE = ("3d", "animation", "animated", "render", "cartoon", "ai generated", "ai-generated", "motion graphics", "green screen", "greenscreen",
        "glitch", "neon", "effect", "horror", "psychedelic", "surreal", "hacker", "matrix", "vr", "silhouette")
# real children never appear in the company's adverts
CHILDREN = set("child children kid kids boy boys baby babies toddler infant teen teenager teenagers schoolboy schoolgirl pupil pupils kindergarten "
               "school daughter son".split())
_cache: dict = {}


def _child(tags) -> bool:
    return bool(CHILDREN & set(re.findall(r"[a-z]+", str(tags).lower())))



def _pixabay(query: str, vid: str = "") -> list:
    """Filmed clips from Pixabay, converted to the Pexels shape the rest of the module uses."""
    if (query, vid) in _cache:
        return _cache[query, vid]
    what = {"id": vid} if vid else {"q": query[:100], "video_type": "film", "min_height": 1080, "per_page": 40}
    try:
        r = requests.get("https://pixabay.com/api/videos/", timeout=30, params={
            "key": env("PIXABAY_API_KEY"), "safesearch": "true", **what})
    except requests.RequestException as e:
        raise FootageError(f"Pixabay search failed ({type(e).__name__})") from None
    if vid and r.status_code in (400, 404):   # the author has taken this clip down
        return []
    if r.status_code != 200:   # never include the URL: it carries the key
        raise FootageError(f"Pixabay search failed (HTTP {r.status_code})")
    out = []
    for h in r.json().get("hits", []):
        if not vid and (h.get("isAiGenerated") or _child(h.get("tags")) or any(w in (h.get("tags") or "").lower() for w in FAKE)):   # approved clips were looked at by a person
            continue
        sizes = [f for f in (h.get("videos") or {}).values() if f.get("url")]
        thumb = next((f["thumbnail"] for f in sizes if f.get("thumbnail")), None)
        out.append({"id": f"pixabay-{h['id']}", "duration": h.get("duration"), "url": h.get("pageURL"), "tags": h.get("tags") or "", "image": thumb, "user": {"name": h.get("user")},
                    "video_files": [{"width": f.get("width"), "height": f.get("height"), "link": f["url"]} for f in sizes]})
    _cache[query, vid] = out
    return out


def _search(query: str, orientation: str | None = "portrait") -> list:
    if env("PIXABAY_API_KEY", required=False):
        found = _pixabay(query)
        # Pixabay cannot filter by orientation: "portrait" keeps clips that stay sharp when cropped to 9:16
        return [v for v in found if _upscale(v) <= 1.3] if orientation else found
    params = {"query": query, "per_page": 20, **({"orientation": orientation} if orientation else {})}
    last = None
    for url in APIS:
        try:
            r = requests.get(url, headers={"Authorization": env("PEXELS_API_KEY")}, params=params, timeout=30)
            if r.status_code in (401, 403):
                raise FootageError(f"Pexels refused the key (HTTP {r.status_code})")
            r.raise_for_status()
            return r.json().get("videos", [])
        except (requests.RequestException, ValueError) as e:
            last = type(e).__name__
    raise FootageError(f"Pexels search failed ({last})")


def _upscale(v: dict) -> float:
    return min((max(W / f["width"], H / f["height"]) for f in v["video_files"] if f.get("width") and f.get("height")), default=99.0)


def _best_file(v: dict) -> dict | None:
    """Smallest mp4 that still fills 1080x1920 without visible upscaling."""
    ok = []
    for f in v.get("video_files") or []:
        w, h = f.get("width") or 0, f.get("height") or 0
        if w and h and f.get("link") and "mp4" in (f.get("file_type") or "mp4"):
            up = max(W / w, H / h)
            if up <= 1.8:   # 1.78 = a 1920x1080 clip cropped to vertical
                ok.append((up > 1.01, w * h if up <= 1.01 else -w * h, f))
    return min(ok, key=lambda x: x[:2])[2] if ok else None


STOP = set("a an the of in on at to and or with for from by her his their person people video clip shot closeup close up view looking".split())


def _words(text) -> set:
    out = set()
    for w in re.findall(r"[a-z]+", str(text or "").lower()):
        if w in STOP or len(w) < 3:
            continue
        w = {"smartphone": "phone", "mobile": "phone", "cellphone": "phone", "notebook": "laptop", "computer": "laptop", "store": "shop",
             "boutique": "shop", "customer": "client", "hairdresser": "hair", "hairstylist": "hair", "stylist": "hair", "cafe": "coffee",
             "barista": "coffee", "bakery": "bake", "baker": "bake"}.get(w, w)
        for end in ("ing", "ers", "er", "ed", "es", "s", "e"):
            if w.endswith(end) and len(w) - len(end) >= 3:
                w = w[: -len(end)]
                break
        out.add(w)
    return out


def _author(v: dict) -> str:
    return str((v.get("user") or {}).get("name") or "?")[:20]


def _download(post: dict, clips: list, work: Path) -> list[Path]:
    paths = []
    for i, v in enumerate(clips):
        p = work / f"clip-{re.sub(r'[^a-zA-Z0-9]', '', str(v['id']))}.mp4"
        if not (p.exists() and p.stat().st_size):
            with requests.get(_best_file(v)["link"], stream=True, timeout=120) as r:
                r.raise_for_status()
                with open(p, "wb") as fh:
                    for chunk in r.iter_content(1 << 16):
                        fh.write(chunk)
        paths.append(p)
        print(f"[footage] shot {i}: {post['shots'][i]['line']} -> {v.get('url')}")
    post["_clips"] = [{"id": v["id"], "url": v.get("url"), "by": _author(v)} for v in {v["id"]: v for v in clips}.values()]
    return paths


# ====================================================================== cutting
# the same film look on every clip: soft contrast, slightly cool shadows, warm highlights, fine grain
LOOKUP = ("curves=master='0/0.018 0.25/0.225 0.5/0.505 0.78/0.82 1/0.99':red='0/0 0.25/0.24 0.75/0.765 1/1':blue='0/0.022 0.3/0.305 0.75/0.735 1/0.965',"
          "vignette=PI/8,noise=alls=5:allf=t")


def _grade(a: np.ndarray) -> str:
    """Brings clips from different cameras to the same exposure, white balance and colour strength before the look."""
    p = a.reshape(-1, 3) / 255.0
    lum = p @ np.array((0.2126, 0.7152, 0.0722), np.float32)
    mean = float(np.clip(lum.mean(), 0.04, 0.96))
    gamma = float(np.clip((np.log(mean) / np.log(0.46)) ** 0.55, 0.97, 1.45))
    mid = p[(lum > 0.12) & (lum < 0.92)]
    avg = mid.mean(axis=0) if len(mid) > 500 else np.ones(3) * 0.5
    wb = np.clip((avg.mean() / np.maximum(avg, 1e-3)) ** 0.4, 0.90, 1.12)
    sat_now = float((p.max(axis=1) - p.min(axis=1)).mean())
    sat = float(np.clip((0.25 / max(sat_now, 0.02)) ** 0.45, 0.85, 1.25))
    return (f"colorchannelmixer=rr={wb[0]:.3f}:gg={wb[1]:.3f}:bb={wb[2]:.3f},eq=gamma={gamma:.3f}:saturation={sat:.3f},{LOOKUP}")


def _source_fps(p: Path) -> float:
    m = re.search(r"([\d.]+) fps", subprocess.run([FFMPEG, "-i", str(p)], capture_output=True, text=True).stderr)
    return float(m[1]) if m else 30.0


def _duration(p: Path) -> float:
    import re
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", subprocess.run([FFMPEG, "-i", str(p)], capture_output=True, text=True).stderr)
    return int(m[1]) * 3600 + int(m[2]) * 60 + float(m[3]) if m else 0.0


def _framing(clip: Path, ss: float, span: float) -> tuple[str, float, str]:
    """(crop filter that removes black bars, horizontal position 0..1 of the vertical window around the people, colour grade)."""
    from PIL import Image
    raw = []
    for k in (0.1, 0.5, 0.9):
        out = subprocess.run([FFMPEG, "-v", "error", "-ss", f"{ss + span * k:.2f}", "-i", str(clip), "-frames:v", "1", "-vf", "scale=960:-2", "-f", "image2pipe",
                              "-c:v", "png", "-"], capture_output=True, timeout=60).stdout
        if out:
            raw.append(np.asarray(Image.open(io.BytesIO(out)).convert("RGB"), np.float32))
    if not raw:
        return "", 0.5, LOOKUP
    a = np.stack(raw)
    h, w = a.shape[1:3]
    lum = a.max(axis=3)
    rows, cols = np.percentile(lum, 98, axis=(0, 2)) > 24, np.percentile(lum, 98, axis=(0, 1)) > 24
    y0, y1 = (int(np.argmax(rows)), h - int(np.argmax(rows[::-1]))) if rows.any() else (0, h)
    x0, x1 = (int(np.argmax(cols)), w - int(np.argmax(cols[::-1]))) if cols.any() else (0, w)
    # real letterboxing is on both sides; a dark scene is usually dark on one side only
    if min(y0, h - y1) < 4 or y1 - y0 < h * 0.6:
        y0, y1 = 0, h
    if min(x0, w - x1) < 4 or x1 - x0 < w * 0.3:
        x0, x1 = 0, w
    crop = ""
    if (y0, y1, x0, x1) != (0, h, 0, w):
        y0, y1, x0, x1 = [v + d for v, d in zip((y0, y1, x0, x1), (2 if y0 else 0, -2 if y1 < h else 0, 2 if x0 else 0, -2 if x1 < w else 0))]
        crop = (f"crop=trunc(iw*{(x1 - x0) / w:.4f}/2)*2:trunc(ih*{(y1 - y0) / h:.4f}/2)*2:"
                f"iw*{x0 / w:.4f}:ih*{y0 / h:.4f},")
        a = a[:, y0:y1, x0:x1]
    h, w = a.shape[1:3]
    win = round(h * W / H)
    grade = _grade(a[:, ::4, ::4])
    if win >= w - 2:
        return crop, 0.5, grade
    small = np.stack([np.asarray(Image.fromarray(f.astype(np.uint8)).resize((160, 90)), np.float32) for f in a])
    R, G, B = small[..., 0], small[..., 1], small[..., 2]
    skin = (R > 60) & (R > G * 1.08) & (G > B * 1.02) & (R - B > 18) & (R - B < 130)
    g = small.mean(axis=3)
    detail = np.abs(np.diff(g, axis=2, prepend=g[..., :1])) + np.abs(np.diff(g, axis=1, prepend=g[:, :1]))
    move = np.abs(g - g.mean(axis=0, keepdims=True))
    norm = lambda x: x.sum(axis=(0, 1)) / (x.sum() + 1e-6)  # noqa: E731
    col = norm(detail) + 1.3 * norm(skin.astype(np.float32)) + 0.7 * norm(move)
    n = max(1, round(win / w * 160))
    score = np.convolve(col, np.hanning(n + 2)[1:-1], mode="valid")
    pos = np.arange(len(score)) / max(1, len(score) - 1)
    score = score * (1 - 0.12 * np.abs(pos - 0.5) * 2)   # when in doubt stay near the middle
    return crop, float(pos[int(np.argmax(score))]), grade


def cut_frames(clips: list[Path], tl: dict, fps: int, out: Path) -> list[Path]:
    """Cuts every clip to its shot, graded alike. 50/60 fps clips play frame by frame at 30: natural, smooth slow motion."""
    from concurrent.futures import ThreadPoolExecutor
    out.mkdir(parents=True, exist_ok=True)
    starts = [round(s["start"] * fps) for s in tl["shots"]] + [round(tl["total"] * fps)]

    def cut(i):
        clip, n = clips[i], starts[i + 1] - starts[i]
        src = _source_fps(clip)
        slow = min(2.0, src / fps) if src >= 48 else 1.0
        span = n / fps / slow
        room = max(0.0, _duration(clip) - span)
        # the customer: first the beginning of the clip (typing), later its end (reading, smiling)
        ss = {"asks": min(room, 0.2), "reply": max(0.0, room - 0.2)}.get(tl["shots"][i].get("scene"), min(room * 0.35, 4.0))
        crop, px, grade = _framing(clip, ss, span)
        subprocess.run([FFMPEG, "-y", "-v", "error", "-ss", f"{ss:.3f}", "-i", str(clip), "-an", "-vf",
                        f"setpts={slow:.4f}*(PTS-STARTPTS),fps={fps},{crop}scale={W}:{H}:force_original_aspect_ratio=increase:flags=lanczos,"
                        f"crop={W}:{H}:(iw-{W})*{px:.3f}:(ih-{H})*0.4,{grade}",
                        "-frames:v", str(n), "-q:v", "2", str(out / f"s{i:02d}_%04d.jpg")], check=True)
        files = sorted(out.glob(f"s{i:02d}_*.jpg"))[:n]
        if not files:
            raise FootageError(f"clip {i} could not be decoded")
        return files + [files[-1]] * (n - len(files))
    with ThreadPoolExecutor(2) as ex:
        return [f for part in ex.map(cut, range(len(clips))) for f in part]


def render_footage_reel(post: dict, cfg: dict, out: Path, work: Path, seed: int, vo: dict | None = None,
                        history: list | None = None, clips: list[Path] | None = None) -> Path:
    from .light import pick_light_palette
    from .film_overlay import FilmOverlay
    from .story import build_timeline, encode_story
    # smooth cadence: most stock is 24/25/30 fps, 30 keeps movement natural on phones
    fps = 30
    pal_name, pal = pick_light_palette(cfg, random.Random(seed))
    tl = build_timeline(post, vo)
    clips = clips or _download(post, post.pop("_film")["clips"], work)
    post["_plan"] = {"style": LOOK, "look": LOOK, "theme": "light", "palette": pal_name, "business": post["business"],
                     "story_type": post.get("story_type"), "ask": post.get("ask"), "question": post.get("question"), "clips": post.get("_clips", [])}
    print(f"[footage] {post.get('story_type')} | {len(clips)} filmed clips, {tl['total']:.1f}s")
    frames = cut_frames(clips, tl, fps, work / "cut")
    cues = []   # only what the screen really does: a soft tone when a card answers
    for s in tl["shots"]:
        if s["scene"] in ("asks", "reply"):
            cues.append((s["start"] + 0.35, "tick"))
    return encode_story(post, cfg, tl, pal, fps, frames, out, work, seed, vo, overlay=FilmOverlay, cues=cues, music="brand", crf=18, maxrate=16)
