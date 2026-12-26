"""On-screen design for the filmed reels: one quiet, consistent brand system.

Rules: white type only, one typeface, everything on the same left margin, no stickers, no outlines, no bouncing.
Captions are whole phrases that fill in as they are spoken. Cards are frosted glass made from the shot behind them.
"""
from __future__ import annotations

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .render import FONT_BOLD, FONT_MED, FONT_SEMI, ease_out_cubic

W, H = 1080, 1920
X = 84                 # the one left margin
TEXT_W = 830           # stays clear of Instagram's buttons on the right
CARD_W = 830
CAP_BOTTOM = 1500      # Instagram covers what is below
CARD_BOTTOM = 1262
WHITE = (255, 255, 255)
INK = (14, 14, 17)


def _clamp(v, a=0.0, b=1.0):
    return max(a, min(b, v))


def _smooth(v):
    v = _clamp(v)
    return v * v * (3 - 2 * v)


def _balanced(words: list, font, max_w: float) -> list:
    """Splits into the fewest lines that fit, then evens them out (no single word left alone on a line)."""
    n = len(words)
    width = lambda a, b: font.getlength(" ".join(words[a:b]))  # noqa: E731
    lines, i = 0, 0
    while i < n:   # greedy count
        j = i + 1
        while j < n and width(i, j + 1) <= max_w:
            j += 1
        i, lines = j, lines + 1
    best = {(0, 0): (0.0, [])}
    for k in range(1, lines + 1):
        for j in range(1, n + 1):
            opts = [(best[(k - 1, i)][0] + (max_w - width(i, j)) ** 2, best[(k - 1, i)][1] + [(i, j)])
                    for i in range(j) if (k - 1, i) in best and (width(i, j) <= max_w or j - i == 1)]
            if opts:
                best[(k, j)] = min(opts, key=lambda o: o[0])
    return best[(lines, n)][1] if (lines, n) in best else [(0, n)]


class FilmOverlay:
    def __init__(self, post, cfg, tl, pal, fps, words, first_frame=None):
        self.post, self.tl, self.fps = post, tl, fps
        self._fonts, self._cache = {}, {}
        dm = cfg.get("dm") or {}
        self.kw = dm.get("keyword") if dm.get("enabled") and dm.get("keyword") else None
        self.offer = dm.get("offer") or "a free demo"
        acc = (cfg.get("_account") or {}).get("assets") or {}
        self.brand = cfg["brand"]["name"]
        self.handle = "@" + acc["username"] if acc.get("username") else cfg["brand"]["handle"]
        self.mark = self._load_mark(acc)
        self.hook_until = tl["shots"][0]["dur"]
        self.phrases = self._phrases(post, tl, words)
        y = np.linspace(0, 1, H, dtype=np.float32)
        top = np.clip(1 - y / 0.16, 0, 1) ** 1.6 * 0.38
        self.scrim_soft = (1 - np.maximum(top, np.clip((y - 0.50) / 0.34, 0, 1) ** 1.2 * 0.56))[:, None, None]
        self.scrim_hook = (1 - np.maximum(top, np.clip((y - 0.32) / 0.42, 0, 1) ** 1.2 * 0.68))[:, None, None]
        self.bug = self._bug()
        self.end = self._end_layers()

    # ---------------------------------------------------------------- basics
    def font(self, kind, size):
        if (kind, size) not in self._fonts:
            self._fonts[(kind, size)] = ImageFont.truetype(str({"bold": FONT_BOLD, "semi": FONT_SEMI, "med": FONT_MED}[kind]), size)
        return self._fonts[(kind, size)]

    @staticmethod
    def _load_mark(acc):
        """The logo as a clean white shape: its brightness becomes the transparency (the file is white on black)."""
        import io
        from .account import local_logo
        lb = local_logo()[0] or acc.get("avatar_bytes")
        if not lb:
            return None
        a = np.asarray(Image.open(io.BytesIO(lb)).convert("L"), np.float32)
        if a[:8].mean() > 128:
            a = 255 - a
        a = np.clip((a - 40) * 255 / 175, 0, 255).astype(np.uint8)
        im = Image.merge("RGBA", [Image.new("L", a.shape[::-1], 255)] * 3 + [Image.fromarray(a)])
        box = im.getchannel("A").getbbox()
        return im.crop(box) if box else None

    def _mark(self, h):
        return self.mark.resize((round(self.mark.width * h / self.mark.height), h), Image.LANCZOS) if self.mark else None

    def text(self, txt, kind, size, col=WHITE, alpha=255, track=0.0):
        """Text layer with optional tracking (fraction of the size); tight for headlines, open for small capitals."""
        key = (txt, kind, size, col, alpha, track)
        if key in self._cache:
            return self._cache[key]
        f = self.font(kind, size)
        asc, desc = f.getmetrics()
        if track:
            xs, x = [], 0.0
            for i, c in enumerate(txt):
                xs.append(x)
                x += (f.getlength(txt[i:i + 2]) - f.getlength(txt[i + 1:i + 2])) + track * size
            w = int(x + size * 0.1) + 2
        else:
            xs, w = None, int(f.getlength(txt)) + 4
        im = Image.new("RGBA", (max(1, w), asc + desc), col + (0,))
        d = ImageDraw.Draw(im)
        if xs is None:
            d.text((0, 0), txt, font=f, fill=col + (alpha,))
        else:
            for c, cx in zip(txt, xs):
                layer = Image.new("L", im.size, 0)
                ImageDraw.Draw(layer).text((cx, 0), c, font=f, fill=alpha)
                a = Image.fromarray(np.maximum(np.asarray(im.getchannel("A")), np.asarray(layer)))
                im.putalpha(a)
        self._cache[key] = im
        return im

    @staticmethod
    def put(f, im, x, y, a=1.0):
        """Alpha-composite an RGBA layer onto the frame, clipped to it."""
        x, y = int(round(x)), int(round(y))
        x0, y0, x1, y1 = max(0, x), max(0, y), min(W, x + im.width), min(H, y + im.height)
        if a <= 0 or x1 <= x0 or y1 <= y0:
            return
        s = np.asarray(im)[y0 - y:y1 - y, x0 - x:x1 - x].astype(np.float32)
        k = s[..., 3:4] / 255 * min(1.0, a)
        reg = f[y0:y1, x0:x1].astype(np.float32)
        f[y0:y1, x0:x1] = (reg * (1 - k) + s[..., :3] * k + 0.5).astype(np.uint8)

    def rrect(self, w, h, r, fill, outline=None):
        key = ("rr", w, h, r, fill, outline)
        if key not in self._cache:
            S = 3
            im = Image.new("RGBA", (w * S, h * S), tuple(fill[:3]) + (0,))
            ImageDraw.Draw(im).rounded_rectangle((0, 0, w * S - 1, h * S - 1), r * S, fill=fill, outline=outline, width=S * 2 if outline else 0)
            self._cache[key] = im.resize((w, h), Image.LANCZOS)
        return self._cache[key]

    def glass(self, f, x, y, w, h, a, r=40):
        """Frosted glass: the blurred shot behind, darkened, with a hairline edge."""
        x, y = int(round(x)), int(round(y))
        if a <= 0.01 or y < 0 or y + h > H:
            return
        reg = Image.fromarray(f[y:y + h, x:x + w])
        small = reg.resize((max(1, w // 10), max(1, h // 10)), Image.BOX).filter(ImageFilter.GaussianBlur(3.2))
        b = np.asarray(small.resize((w, h), Image.BICUBIC), np.float32)
        lum = b.mean(axis=2, keepdims=True)
        b = (lum + (b - lum) * 1.25) * 0.42 + np.array((20, 21, 25), np.float32) * 0.62
        layer = Image.fromarray(np.clip(b, 0, 255).astype(np.uint8)).convert("RGBA")
        layer.putalpha(self.rrect(w, h, r, (255, 255, 255, 255)).getchannel("A"))
        self.put(f, layer, x, y, a)
        self.put(f, self.rrect(w, h, r, (255, 255, 255, 0), (255, 255, 255, 46)), x, y, a)

    # ---------------------------------------------------------------- brand signature, top left
    def _bug(self):
        m, t = self._mark(46), self.text(self.brand, "semi", 32, track=-0.005)
        im = Image.new("RGBA", ((m.width + 16 if m else 0) + t.width, 52), (255, 255, 255, 0))
        if m:
            im.alpha_composite(m, (0, 3))
        im.alpha_composite(t, (m.width + 16 if m else 0, (52 - t.height) // 2))
        return im

    # ---------------------------------------------------------------- captions
    def _phrases(self, post, tl, words):
        """Per shot: [(line, x, y, dim layer, lit layer, t0)] with the punctuation of the script."""
        out = []
        f = self.font("semi", 60)
        lh, space = 76, f.getlength(" ")
        for i, s in enumerate(post["shots"]):
            ws = [w for w in words if w[3] == i]
            toks = str(s["line"]).replace("*", "").split()
            if not toks or not ws:
                out.append([])
                continue
            if len(toks) == len(ws):
                times = [w[0] for w in ws]
            else:   # the voice splits numbers and symbols differently: spread the script over the spoken time
                a, b = ws[0][0], ws[-1][1]
                times = [a + (b - a) * k / len(toks) for k in range(len(toks))]
            lines = _balanced(toks, f, TEXT_W)
            y0 = CAP_BOTTOM - lh * len(lines)
            row = []
            for li, (a, b) in enumerate(lines):
                x = float(X)
                for k in range(a, b):
                    row.append((x, y0 + li * lh, self.text(toks[k], "semi", 60), times[k]))
                    x += f.getlength(toks[k]) + space
            out.append(row)
        return out

    def _caption(self, f, t, si, lt, d, a=1.0):
        a *= _smooth((lt - 0.04) / 0.22)
        for x, y, im, t0 in self.phrases[si]:
            k = _smooth((t - t0 + 0.06) / 0.16)
            self.put(f, im, x, y, a * (0.40 + 0.60 * k))

    # ---------------------------------------------------------------- headline
    def _headline(self, f, lt):
        hooks = self.post.get("hooks") or []
        txt = str(self.post.get("hook") or (hooks[0]["text"] if hooks and isinstance(hooks[0], dict) else "") or self.post["shots"][0]["line"])
        toks = txt.replace("*", "").split()
        size = 118
        while size > 76:
            fo = self.font("bold", size)
            lines = _balanced(toks, fo, TEXT_W + 40)
            if len(lines) <= 4 and all(fo.getlength(" ".join(toks[a:b])) <= TEXT_W + 40 for a, b in lines):
                break
            size -= 6
        lh = round(size * 1.04)
        y0 = CAP_BOTTOM - 8 - lh * len(lines)
        for i, (a, b) in enumerate(lines):
            im = self.text(" ".join(toks[a:b]), "bold", size, track=-0.022)
            # already readable on the very first frame (cover and first half second), settles upwards
            k = ease_out_cubic(_clamp((lt + 0.22 - i * 0.07) / 0.6))
            self.put(f, im, X - 4, y0 + i * lh + (1 - k) * 46, 0.25 + 0.75 * k)
        if self.post.get("label"):   # where and when we are
            self.put(f, self.text(self.post["label"], "semi", 40), X, y0 - 74, 0.9)

    # ---------------------------------------------------------------- cards
    def _enter(self, lt, d, delay=0.25):
        k = ease_out_cubic(_clamp((lt - delay) / 0.55))
        return k, (1 - k) * 34

    def _head(self, f, x, y, title, right, a):
        m = self._mark(34)
        if m:
            self.put(f, m, x, y + 3, a)
        self.put(f, self.text(title, "semi", 32), x + (m.width + 16 if m else 0), y, a)
        if right:
            r = self.text(right, "med", 28, alpha=150)
            self.put(f, r, X + CARD_W - 40 - r.width, y + 3, a)

    def _bubble(self, txt, mine):
        key = ("bubble", txt, mine)
        if key not in self._cache:
            fo = self.font("med", 38)
            toks = str(txt).split()
            lines = [" ".join(toks[a:b]) for a, b in _balanced(toks, fo, 540)]
            w, h = int(max(fo.getlength(x) for x in lines)) + 64, 50 * len(lines) + 40
            im = self.rrect(w, h, 36, (255, 255, 255, 255) if mine else (255, 255, 255, 46)).copy()
            for i, ln in enumerate(lines):
                im.alpha_composite(self.text(ln, "med", 38, INK if mine else WHITE), (32, 20 + i * 50 + 1))
            self._cache[key] = im
        return self._cache[key]

    def _chat(self, f, lt, d, u):
        ms = [(self._bubble(m["text"], m["from"] == "ai"), m["from"] == "ai") for m in u["messages"][:4]]
        h = 106 + sum(b.height + 16 for b, _ in ms) + 22
        k, dy = self._enter(lt, d)
        y = self.cb - h + dy
        self.glass(f, X, y, CARD_W, h, k)
        self._head(f, X + 40, y + 34, u.get("title") or f"{self.brand} AI", u.get("status") or "Online", k)
        step = min(0.95, max(0.5, (d - 1.5) / max(1, len(ms))))
        cy = y + 106
        for i, (b, ai) in enumerate(ms):
            seen = int(u.get("seen") or 0)   # messages the viewer already knows from the shot before
            q = 9.0 if i < seen else lt - 0.6 - (i - seen) * step - (0.5 if seen else 0)
            x = X + 32 if ai else X + CARD_W - 32 - b.width
            if ai and -0.55 < q < 0:   # typing
                a = _smooth((q + 0.55) / 0.15) * k
                for j in range(3):
                    al = 0.35 + 0.5 * max(0.0, np.sin((lt * 7) - j * 0.8))
                    self.put(f, self.rrect(14, 14, 7, (255, 255, 255, 255)), x + 14 + j * 26, cy + 34, a * al)
            e = ease_out_cubic(_clamp(q / 0.4))
            self.put(f, b, x, cy + (1 - e) * 18, e * k)
            cy += b.height + 16

    def _notes(self, f, lt, d, u):
        items = [str(x) for x in u["items"][:3]]
        h, gap = 142, 16
        y0 = self.cb - len(items) * h - (len(items) - 1) * gap
        for i, txt in enumerate(items):
            k, dy = self._enter(lt, d, 0.25 + i * 0.38)
            y = y0 + i * (h + gap) + dy
            self.glass(f, X, y, CARD_W, h, k, 38)
            self.put(f, self.rrect(78, 78, 20, INK + (255,)), X + 32, y + 32, k)
            m = self._mark(40)
            if m:
                self.put(f, m, X + 32 + (78 - m.width) / 2, y + 51, k)
            self.put(f, self.text("New message", "semi", 34), X + 134, y + 29, k)
            n = self.text("now", "med", 28, alpha=150)
            self.put(f, n, X + CARD_W - 36 - n.width, y + 33, k)
            fo = self.font("med", 34)
            while fo.getlength(txt) > CARD_W - 134 - 40 and " " in txt:
                txt = txt.rsplit(" ", 1)[0].rstrip(".,…") + "…"
            self.put(f, self.text(txt, "med", 34, alpha=215), X + 134, y + 74, k)

    def _checklist(self, f, lt, d, u):
        items = [str(x) for x in u["items"][:4]]
        h = 118 + 78 * len(items) + 14
        k, dy = self._enter(lt, d)
        y = self.cb - h + dy
        self.glass(f, X, y, CARD_W, h, k)
        self._head(f, X + 40, y + 36, str(u.get("title") or ""), None, k)
        for i, it in enumerate(items):
            ry = y + 112 + i * 78
            self.put(f, self.rrect(CARD_W - 80, 2, 1, (255, 255, 255, 34)), X + 40, ry - 8, k)
            e = ease_out_cubic(_clamp((lt - 0.7 - i * 0.38) / 0.4))
            self.put(f, self.text(it, "med", 38), X + 40, ry + 12, k * (0.45 + 0.55 * e))
            c = self._check()
            self.put(f, c, X + CARD_W - 40 - c.width, ry + 12, k * e)

    def _check(self):
        if "check" not in self._cache:
            S = 4
            im = Image.new("RGBA", (46 * S, 46 * S), (255, 255, 255, 0))
            dr = ImageDraw.Draw(im)
            dr.ellipse((0, 0, 46 * S - 1, 46 * S - 1), fill=(255, 255, 255, 255))
            dr.line([(13 * S, 24 * S), (20 * S, 31 * S), (33 * S, 16 * S)], fill=INK + (255,), width=4 * S, joint="curve")
            self._cache["check"] = im.resize((46, 46), Image.LANCZOS)
        return self._cache["check"]

    def _timer(self, f, lt, d, u):
        """Pure typography: the old wait steps back, the new one takes over."""
        k, dy = self._enter(lt, d, 0.15)
        sw = _smooth((lt - d * 0.40) / 0.45)
        lab = self.text(str(u.get("label") or "Reply time").capitalize(), "semi", 34, alpha=200)
        big, small = (self.text(str(u[n]), "bold", s, track=-0.03) for n, s in (("to", 190), ("from", 190)))
        y = self.cb - 210 + dy
        self.put(f, lab, X, y - 40 - 92 * sw, k)
        s = 1 - 0.62 * sw   # the old value shrinks to a footnote above the new one
        im = small.resize((max(1, int(small.width * s)), max(1, int(small.height * s))), Image.LANCZOS) if sw > 0 else small
        fy = y - sw * 82
        self.put(f, im, X - 6 * s, fy, k * (1 - 0.45 * sw))
        if sw > 0:
            ln = self.rrect(max(2, int((im.width - 8) * sw)), 4, 2, (255, 255, 255, 255))
            self.put(f, ln, X, fy + im.height * 0.56, sw * 0.8)
            self.put(f, big, X - 6, y + (1 - sw) * 40, sw)

    # ---------------------------------------------------------------- closing frame
    def _end_layers(self):
        L = []
        m = self._mark(190)
        y = 690
        if m:
            L.append((m, (W - m.width) // 2, y, 0.0))
            y += 190 + 44
        t = self.text(self.brand, "bold", 104, track=-0.025)
        L.append((t, (W - t.width) // 2, y, 0.10))
        y += t.height + 26
        fo = self.font("med", 42)
        line = f"Comment “{self.kw}” for {self.offer}." if self.kw else str(self.post.get("cta") or f"Follow {self.handle}")
        toks = line.split()
        for a, b in _balanced(toks, fo, 760):
            s = self.text(" ".join(toks[a:b]), "med", 42, alpha=225)
            L.append((s, (W - s.width) // 2, y, 0.24))
            y += 58
        h = self.text(self.handle, "med", 32, alpha=140)
        L.append((h, (W - h.width) // 2, 1440, 0.40))
        return L

    def _endcard(self, f, lt):
        q = _smooth((lt - 0.55) / 0.7)
        if q <= 0:
            return f
        im = Image.fromarray(f)
        b = im.resize((W // 12, H // 12), Image.BOX).filter(ImageFilter.GaussianBlur(5)).resize((W, H), Image.BICUBIC)
        dark = np.asarray(b, np.float32) * 0.26 + np.array((9, 9, 11), np.float32)
        f = (f.astype(np.float32) * (1 - q) + dark * q).astype(np.uint8)
        for l, x, y, dl in self.end:
            k = ease_out_cubic(_clamp((lt - 0.8 - dl) / 0.7))
            self.put(f, l, x, y + (1 - k) * 26, k)
        return f

    # ---------------------------------------------------------------- one frame
    def compose_raw(self, i, frame_path):
        img = Image.open(frame_path).convert("RGB")
        t = i / self.fps
        shots = self.tl["shots"]
        si = next((k for k, s in enumerate(shots) if s["start"] <= t < s["start"] + s["dur"]), len(shots) - 1)
        s = shots[si]
        lt, d = t - s["start"], s["dur"]
        # slow camera push, in on one shot and out on the next (sub-pixel, so it never shakes)
        p = lt / d
        z = 1 / (1.0 + 0.055 * (p if si % 2 == 0 else 1 - p))
        ox, oy = img.width * (1 - z) / 2, img.height * (1 - z) * 0.42
        img = img.transform((W, H), Image.AFFINE, (z * img.width / W, 0, ox, 0, z * img.height / H, oy), Image.BICUBIC)
        rows = self.phrases[si]
        self.cb = min(CARD_BOTTOM, rows[0][1] - 34) if rows else CARD_BOTTOM   # cards sit on the caption, however long it is
        u = s["ui"]["type"]
        hook = si == 0
        f = (np.asarray(img, np.float32) * (self.scrim_hook if hook else self.scrim_soft)).astype(np.uint8)
        end = u == "endcard"
        out = 1 - _smooth((lt - 0.35) / 0.4) if end else 1.0
        self.put(f, self.bug, X, 150, 0.92 * out)
        if hook:
            self._headline(f, lt)
            return f
        if u in ("chat", "notifications", "checklist", "timer"):
            {"chat": self._chat, "notifications": self._notes, "checklist": self._checklist, "timer": self._timer}[u](f, lt, d, s["ui"])
        self._caption(f, t, si, lt, d, out)
        return self._endcard(f, lt) if end else f

    def compose(self, i, frame_path):
        return np.ascontiguousarray(self.compose_raw(i, frame_path)).tobytes()
