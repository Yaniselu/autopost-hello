"""Writes the posts with the LLM: cinematic reels, carousels and stories.

Token budget: one short request per post (prompt ~600 tokens, answer ~500).
8 reels + 1 carousel + 2 stories a day is ~11 requests/day, far below the
Gemini free limits; comment replies use the cheaper Flash-Lite model.
"""
import json

from .config import DATA
from .llm import generate

HISTORY_FILE = DATA / "history.json"

BRAND = """You are the social media lead for {name} ({handle}).
About the brand: {description}
Instagram bio: {bio}
Audience: {audience}
Tone: {tone}
Language: {language}. Content must be accurate and genuinely useful. Never invent statistics,
studies, clients or quotes; use clearly illustrative wording ("e.g.", "up to", "hours") instead.

STYLE GUIDE learned from this account's own reels and carousels (follow it, it is what works for them):
{guide}

GROWTH RULES (this account lost followers by posting too much, too long and always the same sales pitch):
- Talk like a friend to a busy small business owner. Words a 12-year-old understands. No jargon: never say
  LLM, workflow, n8n, API, integration, pipeline, leverage, seamless, solution, optimize.
- ONE simple idea per post. A concrete everyday moment people recognise (a message at 11 pm, a queue, a missed call).
- Give value first: the viewer must get something useful or fun even if they never buy. {value_rule}
- Hooks: max 8 words, concrete and visual, a curiosity gap or a relatable pain. Good: "POV: a customer texts you at 11 PM",
  "Your website is losing you money here", "Stop replying to this message by hand". Bad: long abstract sentences.
- Short is better: people decide in 1-2 seconds and most leave after 10. Cut every word you can.
- Vary the topics: never the same pain twice in a row (not always languages, not always "midnight messages").
- What the top short-form accounts do (learn the pattern, never copy their content):
  * The hook lands in the first 1.5 seconds: the problem is SHOWN at once (a phone buzzing, an angry customer,
    a full inbox), no intro, no logo, no "hi guys". Instagram now measures the skip rate in the first 3 seconds.
  * Something changes every 2-3 seconds: a new place, a new angle, a number appears, a reaction. No long static moment.
  * Proven formats: before vs after; POV; "3 signs you..."; "stop doing X, do Y"; myth vs truth; a tiny story with a
    twist; one surprising number. Rotate them.
  * Open loop: the hook promises something the ending pays off, so people watch to the end (and rewatch).
  * The ending gives a reason to comment (a question or a free thing for a keyword) and a reason to save (a tip list).

WHAT PERFORMED BEST on this account so far (measured views/saves/shares - lean into it):
{learned}
{dm_rule}
Do NOT repeat or closely resemble these recent topics (ours and already on the account):
{recent}
"""

REEL = BRAND + """
Create ONE cinematic Instagram Reel script about: "{pillar}".
Story structure: HOOK -> THE PROBLEM -> THE FIX (exactly 3 steps) -> THE RESULT -> CTA.
On-screen text rules (short, punchy; wrap 1-2 key words in *asterisks* to highlight):
- hooks: 3 DIFFERENT hook options, each {{"text": max 8 words (with *highlight*), "type": one of
  "question" | "bold_claim" | "number" | "pain" | "curiosity" | "myth", "spoken": the same hook said out loud
  naturally (max 14 words)}}. Use 3 different types. "best_hook": index (0-2) of the strongest one.
- problem.text: max 14 words, the pain the viewer recognises.
- problem.alerts: 3 notification texts shown on a phone/laptop screen, max 4 words each (e.g. "Report overdue").
- solution.steps: 3 items {{"title": max 4 words, "text": max 8 words}}.
- result: max 10 words, the outcome.
- app_name: 1-2 word generic tool name shown on the laptop screen (not a real brand).
- cta: max 7 words (e.g. "{cta}").
- voiceover: what a friendly, confident English narrator SAYS over the video (spoken style, simple words,
  contractions, no hashtags/emojis): {{"problem": max 14 words, "steps": [3 lines, max 9 words each,
  e.g. "First, ..."], "result": max 10 words, "cta": max 8 words}}.
Caption: 2-3 very short lines: a hook line, one useful takeaway, a question that invites comments.
Max 2 emojis. hashtags: exactly {hashtags_count} relevant hashtags.
Return ONLY JSON: {{"topic","hooks","best_hook","problem":{{"text","alerts"}},"solution":{{"steps"}},"result","app_name","cta","voiceover","caption","hashtags"}}
"""

CAROUSEL = BRAND + """
Create ONE Instagram carousel (swipeable slides) about: "{pillar}".
- title: max 7 words, the cover headline (wrap 1-2 words in *asterisks* to highlight).
- subtitle: max 10 words.
- slides: exactly 5 items {{"title": max 5 words, "body": max 16 words}} - one concrete, actionable idea each,
  simple enough to understand in 3 seconds; the content should be worth SAVING (a checklist, steps, before/after).
- cta: max 7 words.
Caption: 2-3 short lines ending with "Save this for later" and a question. Max 2 emojis. hashtags: exactly {hashtags_count}.
Return ONLY JSON: {{"topic","title","subtitle","slides","cta","caption","hashtags"}}
"""

STORIES = BRAND + """
Create {n} Instagram stories (single full-screen images with text) for today. Mix these kinds:
"tip" (one quick actionable tip), "question" (a question to the audience), "fact" (a surprising but TRUE tech fact).
Each: {{"kind", "title": max 6 words, "body": max 20 words}}.
Return ONLY JSON: {{"stories": [...]}}
"""


def load_history() -> list:
    if HISTORY_FILE.exists():
        try:
            return json.loads(HISTORY_FILE.read_text(encoding="utf-8") or "[]")
        except ValueError:
            return []
    return []


def save_history(history: list, entry: dict) -> None:
    history.append(entry)
    HISTORY_FILE.write_text(json.dumps(history[-300:], indent=2, ensure_ascii=False), encoding="utf-8")


def _ctx(cfg: dict, history: list, kind: str) -> dict:
    pillars = cfg["content_pillars"]
    done = [h for h in history if h.get("status") == "posted" and h.get("type", "reel") == kind]
    pillar = pillars[(len(done) + {"reel": 0, "carousel": 3, "story": 5}.get(kind, 0)) % len(pillars)]
    import random as _r
    from .learning import choose_pillar, prompt_notes
    pillar = choose_pillar(pillars, pillar, _r.Random())
    dm = cfg.get("dm") or {}
    dm_rule = (f'Comment-to-DM is active: end the caption with a line like "Comment {dm.get("keyword", "DEMO")} and '
               f'we\'ll send you {dm.get("offer") or "a free demo"} in DM." ') if dm.get("enabled") and kind != "story" else ""
    recent = [h["topic"] for h in history if h.get("topic") and h.get("status") != "error"][-30:]
    acc = cfg.get("_account") or {}
    recent += acc.get("ig_recent", [])[:15]
    guide = acc.get("guide") or {}
    b = cfg["brand"]
    posted = len([h for h in history if h.get("status") == "posted"])
    value_rule = ("This post MAY show how " + b["name"] + " solves it, naturally, as part of the story."
                  if posted % 3 == 0 else
                  "This post is PURE VALUE: teach a tip anyone can use today, no product pitch; the brand appears only at the very end.")
    return {
        "value_rule": value_rule,
        "learned": prompt_notes(), "dm_rule": dm_rule,
        "bio": acc.get("bio") or "(not available)",
        "guide": json.dumps(guide, ensure_ascii=False)[:2500] if guide else "(no posts analysed yet - use the brand info)",
        "name": b["name"], "handle": b["handle"], "description": b["description"].strip(),
        "audience": b["audience"], "tone": b["tone"], "language": cfg.get("language", "English"),
        "recent": "\n".join(f"- {r}" for r in recent) or "- (none yet)", "pillar": pillar,
        "cta": b["call_to_action"], "hashtags_count": cfg.get("hashtags_count", 8),
    }


def _need(obj, *keys):
    for k in keys:
        if not obj.get(k):
            raise ValueError(f"missing '{k}'")


def generate_reel(cfg: dict, history: list) -> dict:
    ctx = _ctx(cfg, history, "reel")

    def check(o):
        hooks = [h for h in (o.get("hooks") or []) if isinstance(h, dict) and h.get("text")]
        if hooks:
            import random as _r
            from .learning import choose_hook
            try:
                best = int(o.get("best_hook", 0))
            except (TypeError, ValueError):
                best = 0
            pick = hooks[choose_hook(hooks, best, _r.Random())]
            o["hook"], o["hook_type"] = pick["text"], pick.get("type", "")
            o["hook_options"] = [{"text": h["text"], "type": h.get("type")} for h in hooks]
            vo = o.get("voiceover") if isinstance(o.get("voiceover"), dict) else {}
            vo["hook"] = pick.get("spoken") or pick["text"]
            o["voiceover"] = vo
        _need(o, "topic", "hook", "problem", "solution", "result", "caption", "hashtags")
        steps = o["solution"].get("steps") or []
        if len(steps) < 3 or not all(s.get("title") for s in steps):
            raise ValueError("need 3 steps")
        o["solution"]["steps"] = [{"title": str(s["title"]), "text": str(s.get("text", ""))} for s in steps[:3]]
        o["problem"]["alerts"] = [str(a) for a in (o["problem"].get("alerts") or [])][:3]
        o.setdefault("app_name", "Workspace")
        o["cta"] = o.get("cta") or cfg["brand"]["call_to_action"]

    post = generate(REEL.format(**ctx), cfg, validate=check)
    post["pillar"] = ctx["pillar"]
    return post


def generate_carousel(cfg: dict, history: list) -> dict:
    ctx = _ctx(cfg, history, "carousel")

    def check(o):
        _need(o, "topic", "title", "slides", "caption", "hashtags")
        if len(o["slides"]) < 3:
            raise ValueError("need slides")
        o["slides"] = [{"title": str(s.get("title", "")), "body": str(s.get("body", ""))} for s in o["slides"][:7]]
        o["cta"] = o.get("cta") or cfg["brand"]["call_to_action"]

    post = generate(CAROUSEL.format(**ctx), cfg, validate=check)
    post["pillar"] = ctx["pillar"]
    return post


def generate_stories(cfg: dict, history: list, n: int) -> list:
    ctx = _ctx(cfg, history, "story")

    def check(o):
        if not isinstance(o.get("stories"), list) or not o["stories"]:
            raise ValueError("no stories")

    out = generate(STORIES.format(n=n, **ctx), cfg, validate=check)
    return [{"kind": s.get("kind", "tip"), "title": str(s.get("title", "")), "body": str(s.get("body", ""))}
            for s in out["stories"][:n]]


def build_caption(post: dict) -> str:
    tags = " ".join(t if str(t).startswith("#") else f"#{t}" for t in post.get("hashtags", []))
    caption = str(post.get("caption", "")).replace("*", "").strip()
    return f"{caption}\n\n{tags}".strip()[:2200]
