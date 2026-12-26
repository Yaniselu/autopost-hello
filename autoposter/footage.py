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
Write ONE live-action Instagram Reel about: "{pillar}". It is edited from REAL filmed stock clips plus a voiceover.
17-22 seconds. The standard is a brand film by a large technology company (think of the calm films of Apple, Google, Stripe or Shopify):
one clear idea, real people, few words, total confidence. No hype, no slang, no jokes, no exclamation marks, no "Stop scrolling".
VOICE: short, precise, complete sentences that connect to each other and read as ONE thought from first to last line. Concrete nouns and
verbs. Correct punctuation and sentence case. Every line must make sense to someone who has never heard of the product.
Structure: a true observation about the viewer's customers -> why it happens -> what changes with an AI assistant on the website -> invitation.
STORY SHAPE for this reel: {shape}
Recent topics/businesses to avoid: {avoid}

SHOTS: 6 or 7, each one clip. Per shot:
 {{"scene": one name from SCENES, "query": 2-5 plain English words describing what the camera SEES in that scene (e.g. "woman typing phone sofa"),
  "alt": a second, simpler query for the same picture,
  "line": what the narrator says (4-9 words, simple spoken English),
  "mood": bad|good|neutral, "ui": one on-screen moment or {{"type":"none"}}}}
SCENES (the only pictures that exist):
{scenes}
- PICTURE = WORDS. Write each line FOR its scene: someone watching without sound must understand the same story. If the line is about a customer
  asking, we see a customer writing; if it is about nobody answering, we see the customer waiting; if it is about the owner, we see the owner.
  Never put a line about websites, questions or answers on "busy" or "visit": there the line is about the people working or being served.
- One continuous little story: a customer has a question for a {world} -> nobody can answer -> the website assistant answers -> the customer is happy.
  Use at least 5 different scenes, "busy" and "visit" at most once each. The first shot is "asks", "browses", "night" or "waits".
- Different people appear, so say "a customer", "someone", "you"; no names. "you" is always the business owner.
- Never ask for logos, brand names, text on screens, children, celebrities, drawings, 3D or robots.
- Vary the framing: close-up of hands, a face, a wide place, over the shoulder. Two shots in a row must not look alike.
- The clips are illustrations. Never present the people in them as our clients, and no testimonials or fake results.
- ui (exactly 2 shots have one; its text is the SAME question the film is about, full, polite, specific to a {world}). Never write a price or an amount of money anywhere, also not in the caption. "chat" is required, on "reply", and holds BOTH the
  customer's question and the ai answer in one card;
  the other may be "notifications" on "busy", "timer" on "reply" or "checklist" on "owner": {{"type":"notifications","items":["max 6 words",...]}} |
  {{"type":"chat","messages":[{{"from":"customer"|"ai","text":"max 9 words"}},...],"badge":"max 5 words"}} |
  {{"type":"checklist","title":"max 4 words","items":["max 5 words",...]}} | {{"type":"timer","label":"max 3 words","from":"4 hours","to":"30 sec"}}
  (checklist = GOOD things that get done, each one is ticked green; never list problems or missing things in it)
  (timer = a wait getting SHORTER, slow way first; only on the shot whose line is about the instant answer, never on a line about the problem)
- The FIRST line is the headline, shown large (4-8 words): a calm, surprising truth, not a gimmick. It must fit the scene of shot 1 (a customer with a phone or laptop);
  so must the 3 hook alternatives.
- The LAST shot is the scene "visit" with the call to action: {cta_rule}.

Never promise results or how fast they come (no "overnight", "double your sales", "more clients guaranteed"): describe what the tool does.
hooks: 3 alternative FIRST lines {{"text": max 8 words, "type": question|bold_claim|number|pain|curiosity|myth, "spoken": the same line said naturally}};
"best_hook": 0-2. business: "{world}". cta: max 7 words.
Caption: 2-3 short lines in the same calm voice: the idea, the one lesson, a real question. No emojis. hashtags: exactly {hashtags_count}.
Return ONLY JSON: {{"topic","business","shots","hooks","best_hook","cta","caption","hashtags"}}
"""

SHAPES = {
    "pov": "POV: the viewer IS the customer or the owner, living one small frustrating moment, then the easy way.",
    "before_after": "Before vs after: the same everyday moment done the slow way, then the calm way.",
    "three_signs": "3 signs / 3 mistakes, one clip each, very fast, then one simple fix.",
    "myth": "A belief most owners have, shown as true at first, then gently turned around.",
    "day": "One working day, morning to night, in quick real moments; the messages keep coming; one change fixes the evening.",
    "psychology": "What really happens in a customer's head while they wait for a reply, second by second.",
    "do_this": "Stop doing X, do Y instead: a practical tip shown step by step with hands and screens.",
}


def _secs(text) -> float:
    m = re.search(r"([\d.]+)\s*([a-z]*)", str(text or "").lower())
    if not m:
        return 0.0
    unit = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}.get(m.group(2)[:1], 1)
    return float(m.group(1).strip(".") or 0) * unit


def _join_chat(shots: list) -> None:
    """Writers often put the question on one shot and the answer on another: show both together, where the answer arrives."""
    said = [(i, m) for i, s in enumerate(shots) if s["ui"]["type"] == "chat" for m in s["ui"]["messages"]]
    if not said or any({m["from"] for m in s["ui"]["messages"]} == {"customer", "ai"} for s in shots if s["ui"]["type"] == "chat"):
        return
    q, a = (next((m for _, m in said if m["from"] == who), None) for who in ("customer", "ai"))
    for s in shots:
        if s["ui"]["type"] == "chat":
            s["ui"] = {"type": "none"}
    if q and a:
        spot = next((s for s in shots[:-1] if s.get("scene") == "reply"), None) or shots[max(0, min(len(shots) - 2, max(i for i, _ in said)))]
        spot["ui"] = {"type": "chat", "messages": [q, a], "badge": ""}


def normalize(o: dict) -> dict:
    from .story import _short, _ui
    shots = []
    for s in (o.get("shots") or [])[:8]:
        if not isinstance(s, dict) or not _short(s.get("line"), 200) or not _short(s.get("query"), 80):
            continue
        ui = _ui(s.get("ui"))
        if ui["type"] not in ("notifications", "chat", "checklist", "timer"):
            ui = {"type": "none"}
        if ui["type"] == "timer" and _secs(ui.get("from")) <= _secs(ui.get("to")):
            ui = {"type": "none"}   # the timer only makes sense when the wait gets shorter
        shots.append({"scene": str(s.get("scene") or "").strip().lower(), "query": _short(s["query"], 80), "alt": _short(s.get("alt"), 60), "line": _short(s["line"], 160), "ui": ui,
                      "mood": s.get("mood") if s.get("mood") in ("bad", "good", "neutral") else "neutral",
                      # fields the shared timeline / overlay expects
                      "set": "real", "era": "now", "time": "day", "transition": "cut", "icon": "star", "cast": [], "props": []})
    if len(shots) < 6:
        raise ValueError(f"only {len(shots)} usable shots, need 6-8")
    _join_chat(shots)
    shots[-1]["ui"], shots[-1]["mood"] = {"type": "endcard"}, "good"
    o["shots"], o["cast"] = shots, []
    o["_voice_rate"] = "+0%"   # calm, unhurried read
    o["business"] = _short(o.get("business") or "business", 20).lower()
    o["business_name"] = o["business"].title()
    return o


MONEY = re.compile(r"[$€£]\s?\d|\b(dollars?|euros?|bucks|usd|eur|lei|pounds?)\b", re.I)
AT_WORK = re.compile(r"\b(while|when) you('re| are)? (?!wait|think)\w+|\bwith (a )?(client|customer)s?\b", re.I)
ASLEEP = re.compile(r"\b(sleep|asleep|midnight|overnight|at night|after hours)\b", re.I)


def generate_footage_story(cfg: dict, history: list) -> dict:
    from .content import BRAND, _ctx, _need
    from .learning import choose_hook
    from .llm import generate
    from .story import _short
    ctx = _ctx(cfg, history, "reel")
    plans = [h.get("plan") or {} for h in history if (h.get("plan") or {}).get("look") == LOOK]
    used = [p.get("story_type") for p in plans[-3:]]
    shape = random.choice([k for k in SHAPES if k not in used])
    world, pool = pick_world(history)
    dm = cfg.get("dm") or {}
    ctx.update(world=world, scenes="\n".join(f"  {k}: {v[0].format(world=world)}" for k, v in SCENES.items()), shape=f"{shape} - {SHAPES[shape]}", avoid=json.dumps([p.get("business") for p in plans[-4:]]),
               cta_rule=(f'tell people to comment "{dm["keyword"]}" to get {dm.get("offer") or "a free demo"} (max 10 words)'
                         if dm.get("enabled") and dm.get("keyword") else f'"Follow {ctx["name"]} for more."'))

    def check(o):
        _need(o, "topic", "shots", "caption", "hashtags")
        normalize(o)
        for x in o["shots"][:-1]:
            if x["scene"] in ("owner", "browses") and ASLEEP.search(x["line"]):
                x["scene"] = "night"
        for x in o["shots"][1:-1]:   # "while you cut hair" needs the work itself in the picture
            if AT_WORK.search(x["line"]) and not ASLEEP.search(x["line"]) and all(y["scene"] != "busy" for y in o["shots"]):
                x["scene"] = "busy"
        sc = [x["scene"] for x in o["shots"]]
        if any(x not in SCENES for x in sc):
            raise ValueError(f"unknown scene in {sc}")
        if sc[0] in ("busy", "visit", "owner", "reply") or sc[-1] != "visit" or max(sc.count("busy"), sc.count("visit")) > 1 or len(set(sc)) < 4:
            raise ValueError(f"scenes do not tell the story: {sc}")
        shown = " ".join([x["line"] + " " + json.dumps(x["ui"]) for x in o["shots"]] + [str(o["caption"])])
        if MONEY.search(shown):   # the viewer would take an invented price for a real one
            raise ValueError("no prices or amounts of money")
        if not any(x["ui"]["type"] == "chat" for x in o["shots"]):
            raise ValueError("the chat is missing")
        hooks = [h for h in (o.get("hooks") or []) if isinstance(h, dict) and h.get("text")]
        if hooks:
            try:
                best = int(o.get("best_hook", 0))
            except (TypeError, ValueError):
                best = 0
            pick = hooks[choose_hook(hooks, best, random.Random())]
            o["shots"][0]["line"] = _short(pick.get("spoken") or pick["text"], 160)
            o["hook_type"], o["hook_options"] = pick.get("type", ""), [{"text": h["text"], "type": h.get("type")} for h in hooks]
        o["hook"], o["story_type"] = o["shots"][0]["line"], shape
        o["cta"] = _short(o.get("cta") or cfg["brand"]["call_to_action"], 60)

    post = generate(BRAND.format(**ctx) + SCRIPT.format(**ctx), cfg, validate=check)
    post["pillar"], post["business"], post["_pool"] = ctx["pillar"], world, pool
    return post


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


def pick_world(history: list) -> tuple[str, list]:
    """Chooses the kind of business from what can really be filmed well now, and returns its clips."""
    recent, lib = _last_used(history), library()
    used = [(h.get("plan") or {}).get("business") for h in (history or []) if (h.get("plan") or {}).get("look") == LOOK][-3:]
    names = [n for n in WORLDS if n not in used]
    random.shuffle(names)
    for n in names:
        pool = approved(n, recent) if lib.get(n) else []
        if len(pool) >= 3:
            print(f"[footage] {n}: approved clips")
            return n, pool
    best = ("", [])
    for n in names[:4]:
        pool = world_pool(n, recent)
        print(f"[footage] {n}: {len(pool)} clips, {_shoot_size(pool)} from the largest shoot")
        if sum(map(_has_people, pool)) >= 8:
            return n, pool
        if len(pool) > len(best[1]):
            best = (n, pool)
    if len(best[1]) < 5:
        raise FootageError("not enough filmed clips for one coherent film")
    return best


def _shoot_size(pool: list) -> int:
    names = [_author(v) for v in pool]
    return max((names.count(a) for a in set(names)), default=0)


def world_pool(name: str, recent: dict, size: int = 24) -> list:
    must, queries = WORLDS[name]
    must, found = _words(must), {}
    for k, q in enumerate(queries):
        for v in _search(q, "portrait"):
            if v["id"] in recent or v["id"] in found or (v.get("duration") or 0) < 5 or not _best_file(v):
                continue
            hit = len(must & _words(_match(v, q) and v["tags"]))
            if hit:
                found[v["id"]] = {**v, "fit": hit + _match(v, q)}
    names = [_author(v) for v in found.values()]
    # clips by one author are usually one shoot: the same people, light and place
    ranked = sorted(found.values(), key=lambda v: -(min(names.count(_author(v)), 8) * 1.0 + v["fit"] + 5 * _has_people(v)))
    out, still = [], 0
    for v in ranked[: size + 16]:
        if not _has_people(v):   # a few details are fine, empty rooms do not carry a film
            still += 1
            if still > 6:
                continue
        im = _thumb(v)
        if im is not None and not _studio(im) and np.asarray(im.resize((32, 32)), np.float32).mean() > 26:
            out.append(v)
    return out[:size]


# ====================================================================== finding clips
FAKE = ("3d", "animation", "animated", "render", "cartoon", "ai generated", "ai-generated", "motion graphics", "green screen", "greenscreen",
        "glitch", "neon", "effect", "horror", "psychedelic", "surreal", "hacker", "matrix", "vr", "silhouette")
# real children never appear in the company's adverts
CHILDREN = set("child children kid kids boy boys baby babies toddler infant teen teenager teenagers schoolboy schoolgirl pupil pupils kindergarten "
               "school daughter son".split())
_cache: dict = {}


def _child(tags) -> bool:
    return bool(CHILDREN & set(re.findall(r"[a-z]+", str(tags).lower())))



LIBRARY = ROOT / "data" / "clip_library.json"


def library() -> dict:
    """Clips a person has looked at and approved, by scene and by kind of business: {name: [Pixabay ids]}."""
    if not env("PIXABAY_API_KEY", required=False):
        return {}
    try:
        return json.loads(LIBRARY.read_text())
    except (OSError, ValueError):
        return {}


def _last_used(history: list) -> dict:
    """{clip id: how recently it was used, higher = more recent}"""
    return {c.get("id"): i for i, h in enumerate((history or [])[-60:]) for c in ((h.get("plan") or {}).get("clips") or [])}


def approved(name: str, used: dict, need: float = 0.0, size: int = 6) -> list:
    """Approved clips for a scene or business, the ones not seen for the longest time first."""
    ids = [f"pixabay-{i}" for i in library().get(name, [])]
    random.shuffle(ids)
    out = []
    for i in sorted(ids, key=lambda i: used.get(i, -1)):
        v = _by_id(i)
        if v and (v.get("duration") or 0) >= need + 0.3 and _best_file(v):
            out.append(v)
        if len(out) == size:
            break
    return out


def _by_id(vid: str) -> dict | None:
    return next((v for v in _pixabay("", vid.removeprefix("pixabay-")) if v["id"] == vid), None)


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
        if h.get("isAiGenerated") or _child(h.get("tags")) or any(w in (h.get("tags") or "").lower() for w in FAKE):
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


def _match(v: dict, *queries) -> int:
    """How many of the searched words the clip is really tagged with. Stock search also returns loosely related clips."""
    if "tags" not in v:
        v["tags"] = str(v.get("url") or "").replace("-", " ")   # Pexels: the page address describes the clip
    return max(len(_words(q) & _words(v["tags"])) for q in queries)


_thumbs: dict = {}


def _thumb(v: dict):
    from PIL import Image
    if v["id"] not in _thumbs:
        try:
            r = requests.get(v["image"], timeout=20)
            r.raise_for_status()
            _thumbs[v["id"]] = Image.open(io.BytesIO(r.content)).convert("RGB")
        except (requests.RequestException, OSError, KeyError, TypeError):
            _thumbs[v["id"]] = None
    return _thumbs[v["id"]]


def _studio(im) -> bool:
    """A plain, bright or strongly coloured backdrop: the look of stock adverts, not of real life."""
    if im is None:
        return False
    a = np.asarray(im.resize((96, 96)), np.float32)
    edge = np.concatenate([a[:14].reshape(-1, 3), a[14:60, :10].reshape(-1, 3), a[14:60, -10:].reshape(-1, 3)])
    mid = np.median(edge, axis=0)
    flat = (np.abs(edge - mid).max(axis=1) < 22).mean()
    return bool(flat > 0.72 and (mid.min() > 200 or (mid.max() > 120 and mid.max() - mid.min() > 70)))


def _sheet(cands: list) -> bytes | None:
    """One picture per shot with its candidate clips side by side, numbered."""
    from PIL import Image, ImageDraw, ImageFont
    from .render import FONT_BOLD
    im = Image.new("RGB", (220 * len(cands), 390), "white")
    d, font = ImageDraw.Draw(im), ImageFont.truetype(str(FONT_BOLD), 40)
    got = 0
    for i, v in enumerate(cands):
        t = _thumb(v)
        if t:
            k = max(216 / t.width, 384 / t.height)
            t = t.resize((round(t.width * k), round(t.height * k)))
            x, y = (t.width - 216) // 2, (t.height - 384) // 2
            im.paste(t.crop((x, y, x + 216, y + 384)), (i * 220 + 2, 3))
            got += 1
        d.rectangle((i * 220 + 2, 3, i * 220 + 50, 53), fill="black")
        d.text((i * 220 + 14, 5), str(i), font=font, fill="white")
    if not got:
        return None
    b = io.BytesIO()
    im.save(b, "JPEG", quality=85)
    return b.getvalue()


def _author(v: dict) -> str:
    return str((v.get("user") or {}).get("name") or "?")[:20]


def _one_shoot(cands: list) -> list:
    """Puts clips by the author who covers most shots first (if they fit about as well), so the film looks like one shoot."""
    count = {}
    for c in cands:
        for a in {_author(v) for v in c}:
            count[a] = count.get(a, 0) + 1
    return [sorted(c, key=lambda v: -(v.get("fit", 0) + min(1.5, 0.5 * (count[_author(v)] - 1)))) for c in cands]


def _scene_clips(shot: dict, need: float, world: list, recent: dict, business: str = "") -> list:
    """Up to 8 clips that really show the scene of this shot, the closest to its own description first."""
    _, groups, queries = SCENES[shot["scene"]]
    if library():
        name = shot["scene"] if groups else business
        good = approved(name, recent, need)
        if len(good) >= 3:
            return good
    ok = lambda v: v["id"] not in recent and (v.get("duration") or 0) >= need + 0.3 and _best_file(v)  # noqa: E731
    if groups is None:   # the business itself: its own pool
        out = [{**v, "fit": v["fit"] + 2 * _match(v, shot["query"], shot["alt"])} for v in world if ok(v) and _has_people(v)]
        return sorted(out, key=lambda v: -v["fit"])[:8]
    groups = [_words(g) for g in groups]

    def collect(gs):
        found = {}
        for q in (shot["query"], shot["alt"], *queries):
            for v in _search(q, "portrait") if q else []:
                tags = _words(v.get("tags"))
                if v["id"] in found or not ok(v) or not all(g & tags for g in gs):
                    continue
                found[v["id"]] = {**v, "fit": 2 * _match(v, shot["query"], shot["alt"]) + sum(len(g & tags) for g in groups) + 2 * _has_people(v)}
        return found
    found = collect(groups)
    if len(found) < 5:   # few clips carry the mood word in their tags; the editor and the check still look at the picture
        found = {**collect(groups[:1]), **found}
    out = []
    for v in sorted(found.values(), key=lambda v: -v["fit"]):
        im = _thumb(v)
        if im is not None and not _studio(im):
            out.append(v)
        if len(out) == 10:
            break
    return out


def _ranks(ans: dict) -> list:
    return [[int(k) for k in (x if isinstance(x, list) else [x])] for x in ans["picks"]]


def _cast(post: dict, tl: dict, cfg: dict, world: list, recent: dict) -> list:
    """Per shot: its candidates, the chosen one first. All shots are chosen together, each for its own line."""
    cands = []
    for s, ts in zip(post["shots"], tl["shots"]):
        c = _scene_clips(s, ts["dur"], world, recent, post["business"])
        print(f"[footage] scene {s['scene']}: {len(c)} clips")
        if not c:
            raise FootageError(f"no clips for the scene '{s['scene']}'")
        cands.append(c)
    cands = _one_shoot(cands)
    picks = []
    try:
        from .llm import generate
        n = len(cands)
        lines = "\n".join(f'Image {i + 1}: the voice says "{s["line"]}". The picture must show: {_scene(s, post)} (idea: {s["query"]}). '
                          f'{len(cands[i])} options, by: {", ".join(_author(v) for v in cands[i])}' for i, s in enumerate(post["shots"]))
        ans = generate(
            f"You are the editor of a brand film for a large technology company. Each image shows the numbered candidate clips for one shot.\n{lines}\n"
            "Choose ONE option per image. Rules, most important first: 1) the picture shows exactly what the voice says, so that someone watching without sound "
            "follows the story, with a person or their hands clearly recognisable; 2) NEVER a child or teenager, a visible brand name, a revealing picture, or someone posing for the camera; 3) natural, real "
            "places and natural light: no coloured or neon light, filters, glitches or other effects; 4) the shots look good next to each other: similar light and colours, clips by the same author where they fit equally well, "
            "never the same clip twice; 5) image 1 is the strongest picture, understood in "
            "half a second: a person with a phone or laptop, not just the back of a device.\n"
            f'Return ONLY JSON: {{"picks": [[best, second, third option for image 1], [... for image 2], ...]}} with exactly {n} lists.',
            cfg, kind="light", images=[_sheet(c) for c in cands], attempts=5, validate=lambda o: _ranks(o)[(n - 1) // 2])
        picks = _ranks(ans)
    except Exception as e:  # noqa: BLE001 - the order by tags is a fair start, and the check below looks at every picture
        print(f"[footage] visual pick skipped ({type(e).__name__})")
    out = []
    for i, c in enumerate(cands):
        top = list(dict.fromkeys(k for k in (picks[i] if i < len(picks) else []) if 0 <= k < len(c)))
        out.append([c[k] for k in top] + [v for k, v in enumerate(c) if k not in top])
    return out


def _scene(shot: dict, post: dict) -> str:
    return SCENES[shot["scene"]][0].format(world=post["business"])


def _final_frames(paths: list[Path], tl: dict) -> bytes:
    """What the viewer will really see: three moments of every chosen clip in its vertical crop, one column per shot."""
    from PIL import Image, ImageDraw, ImageFont
    from .render import FONT_BOLD
    im = Image.new("RGB", (len(paths) * 236, 3 * 416 + 50), (0, 0, 0))
    d, font = ImageDraw.Draw(im), ImageFont.truetype(str(FONT_BOLD), 38)
    for i, (p, ts) in enumerate(zip(paths, tl["shots"])):
        ss = max(0.0, min((_duration(p) - ts["dur"]) * 0.35, 4.0))
        crop, px, _ = _framing(p, ss, ts["dur"])
        d.text((i * 236 + 100, 0), str(i + 1), font=font, fill=(255, 255, 255))
        for k, q in enumerate((0.05, 0.5, 0.95)):
            raw = subprocess.run([FFMPEG, "-v", "error", "-ss", f"{ss + ts['dur'] * q:.2f}", "-i", str(p), "-frames:v", "1", "-vf",
                                  f"{crop}scale=230:410:force_original_aspect_ratio=increase,crop=230:410:(iw-230)*{px:.3f}:(ih-410)*0.4",
                                  "-f", "image2pipe", "-c:v", "png", "-"], capture_output=True, timeout=60).stdout
            if raw:
                im.paste(Image.open(io.BytesIO(raw)).convert("RGB"), (i * 236 + 3, 50 + k * 416))
    b = io.BytesIO()
    im.save(b, "JPEG", quality=90)
    return b.getvalue()


def _reject(post: dict, paths: list[Path], tl: dict, cfg: dict) -> dict:
    """{shot: reason} for clips that must not be in a company film. Raises if nobody could look at them."""
    from .llm import generate
    lines = "\n".join(f'{i + 1}. voice: "{s["line"]}" - must show {_scene(s, post)}' for i, s in enumerate(post["shots"]))
    ans = generate(
        "You are the brand-safety and quality reviewer of a large technology company. Each numbered column shows three moments of one shot of a short film:\n"
        f"{lines}\nReject a shot ONLY for one of these reasons: \"child\" (a child or teenager is visible), \"brand\" (a readable name or logo of a "
        "company or product is prominent), \"mismatch\" (the picture does not show what is listed for that shot, for example no phone or laptop where a customer "
        "should be writing), \"unclear\" (you cannot tell what is shown, or only the back or edge of a device, or it is very blurred or nearly black), \"effect\" (coloured or neon light, filters, "
        "glitches, double exposure or anything that does not look like natural filming), \"unsafe\" (injury, alcohol focus, revealing "
        "or suggestive, or framed on a body part such as chest, hips or stomach instead of the person or the work).\n"
        'Return ONLY JSON: {"rejected": [{"shot": number, "reason": "child|brand|mismatch|unclear|effect|unsafe"}]} with an empty list if all shots are fine.',
        cfg, kind="light", images=[_final_frames(paths, tl)], attempts=6, validate=lambda o: [int(x["shot"]) for x in o["rejected"]])
    return {int(x["shot"]) - 1: str(x.get("reason"))[:20] for x in ans["rejected"] if 0 < int(x["shot"]) <= len(paths)}


def _film(post: dict, tl: dict, cfg: dict, world: list, recent: dict, work: Path) -> list[Path]:
    """Chooses, then checks the real pictures and swaps what fails. Unchecked or failing clips are never used."""
    cands, used = _cast(post, tl, cfg, world, recent), set()

    def take(i):
        v = next((v for v in cands[i] if v["id"] not in used), None)
        if v is None:
            raise FootageError(f"no clean clip left for the scene '{post['shots'][i]['scene']}'")
        used.add(v["id"])
        return v
    chosen = [take(i) for i in range(len(cands))]
    for turn in range(5):
        paths = _download(post, [[v] for v in chosen], [0] * len(chosen), work)
        ok = {f"pixabay-{i}" for ids in library().values() for i in ids}
        if all(v["id"] in ok for v in chosen):   # a person has already looked at every one of these
            print("[footage] all clips are from the approved library")
            return paths
        bad = _reject(post, paths, tl, cfg)
        print(f"[footage] quality check {turn + 1}: " + (", ".join(f"shot {i} {why}" for i, why in sorted(bad.items())) or "all shots pass"))
        if not bad:
            return paths
        for i in bad:
            chosen[i] = take(i)
    raise FootageError("the clips did not pass the quality check")


def find_clips(post: dict, tl: dict, cfg: dict, work: Path, recent: dict) -> list[Path]:
    """Downloads one checked clip per shot. Each clip is used once and not again in later reels."""
    world = post.pop("_pool", None) or world_pool(post["business"], recent)
    return _film(post, tl, cfg, world, recent, work)


def _download(post: dict, cands: list, picks: list, work: Path) -> list[Path]:
    taken, paths, credits = set(), [], []
    for i, c in enumerate(cands):
        order = [c[picks[i]]] + [v for k, v in enumerate(c) if k != picks[i]]
        v = next((v for v in order if v["id"] not in taken), None)
        if not v:
            raise FootageError(f"no unused clip for '{post['shots'][i]['query']}'")
        taken.add(v["id"])
        p = work / f"clip-{re.sub(r"[^a-zA-Z0-9]", "", str(v["id"]))}.mp4"
        if p.exists() and p.stat().st_size:
            paths.append(p)
            credits.append({"id": v["id"], "url": v.get("url"), "by": _author(v)})
            continue
        with requests.get(_best_file(v)["link"], stream=True, timeout=120) as r:
            r.raise_for_status()
            with open(p, "wb") as fh:
                for chunk in r.iter_content(1 << 16):
                    fh.write(chunk)
        paths.append(p)
        credits.append({"id": v["id"], "url": v.get("url"), "by": (v.get("user") or {}).get("name")})
        print(f"[footage] shot {i}: '{post['shots'][i]['query']}' -> {v.get('url')}")
    post["_clips"] = credits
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
        ss = max(0.0, min((_duration(clip) - span) * 0.35, 4.0))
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
    recent = _last_used(history)
    clips = clips or find_clips(post, tl, cfg, work, recent)
    post["_plan"] = {"style": LOOK, "look": LOOK, "theme": "light", "palette": pal_name, "business": post["business"],
                     "story_type": post.get("story_type"), "clips": post.get("_clips", [])}
    print(f"[footage] {post.get('story_type')} | {len(clips)} filmed clips, {tl['total']:.1f}s")
    frames = cut_frames(clips, tl, fps, work / "cut")
    cues = []   # only what the screen really does: a soft tone when a card answers
    for s in tl["shots"]:
        if s["ui"]["type"] in ("chat", "notifications"):
            cues.append((s["start"] + 0.35, "tick"))
    return encode_story(post, cfg, tl, pal, fps, frames, out, work, seed, vo, overlay=FilmOverlay, cues=cues, music="brand", crf=18, maxrate=16)
