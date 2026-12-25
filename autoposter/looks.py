"""Visual styles for the story reels.

The 3D town (renderer/scene/story.js) is rendered in a mode that suits each style (toon, flat,
low-poly, plastic, cinematic); this module finishes every frame into the final look and gives the
on-screen UI a matching skin (fonts, cards, borders, caption style).

  pixel_art    16-bit pixel art: low resolution, 32-colour palette, dark outlines
  chalkboard   chalk drawing on a green board with a wooden frame, drawn on stroke by stroke
  glow_sketch  neon line drawing glowing on a dark night-blue canvas, drawn on
  ps2          early-2000s console look: low-poly, soft low-res image, 15-bit colour + dither
  comic        comic book: posterised colour, thick ink lines, halftone dots, panel frame
  flat_vector  flat vector illustration: clean flat colour regions
  minimal_line thin ink lines on white paper with a light colour wash
  cgi_motion   cinematic CGI: depth of field, bloom, colour grade, grain
  lego         plastic brick world (studs, minifigs) with a crisp grade
  explainer_3d the clean 3D explainer look
"""
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageOps

from .config import ROOT
from .render import FONT_BOLD, FONT_MED, FONT_SEMI

W, H = 1080, 1920
FONTS = ROOT / "assets" / "fonts"
INK = (22, 22, 26)
WHITE = (255, 255, 255)

STORY_LOOKS = ["pixel_art", "chalkboard", "glow_sketch", "ps2", "comic", "flat_vector", "minimal_line",
               "cgi_motion", "lego", "explainer_3d"]
LABELS = {"pixel_art": "Pixel art", "chalkboard": "Chalkboard", "glow_sketch": "Glow sketch", "ps2": "PS2",
          "comic": "Comic", "flat_vector": "Flat vector", "minimal_line": "Minimal line", "cgi_motion": "CGI motion",
          "lego": "LEGO-style bricks", "explainer_3d": "Explainer 3D"}
RENDER_SCALE = {"ps2": 0.34, "pixel_art": 0.5}

# 32-colour palette (Endesga 32 style) for pixel art
PIXEL_PALETTE = [
    "be4a2f", "d77643", "ead4aa", "e4a672", "b86f50", "733e39", "3e2731", "a22633", "e43b44", "f77622", "feae34", "fee761",
    "63c74d", "3e8948", "265c42", "193c3e", "124e89", "0099db", "2ce8f5", "ffffff", "c0cbdc", "8b9bb4", "5a6988", "3a4466",
    "262b44", "181425", "ff0044", "68386c", "b55088", "f6757a", "e8b796", "c28569"]


def _f(path, name):
    p = FONTS / name
    return p if p.exists() else path


def skin(look: str, accent) -> dict:
    """Fonts, cards and caption style for the on-screen UI of each look."""
    base = {"bold": FONT_BOLD, "semi": FONT_SEMI, "med": FONT_MED, "fscale": 1.0,
            "fill": (255, 255, 255, 255), "radius": 1.0, "border": None, "hard": None, "soft": True, "ink": INK,
            "cap": {"fill": WHITE, "stroke": (24, 24, 30), "sw": 9, "size": 128, "upper": False, "glow": None},
            "hl": tuple(accent)}
    pixel = _f(FONT_BOLD, "PressStart2P-Regular.ttf")
    comic, comic_b = _f(FONT_BOLD, "Bangers-Regular.ttf"), _f(FONT_SEMI, "ComicNeue-Bold.ttf")
    chalk = _f(FONT_SEMI, "PatrickHand-Regular.ttf")
    neon = (90, 225, 255)
    over = {
        "pixel_art": {"bold": pixel, "semi": pixel, "med": pixel, "fscale": 0.56, "fill": (255, 248, 231, 255), "radius": 0,
                      "border": (6, (26, 28, 44)), "hard": (10, 10, (26, 28, 44)), "soft": False, "ink": (26, 28, 44),
                      "cap": {"fill": WHITE, "stroke": (26, 28, 44), "sw": 8, "size": 74, "upper": True, "glow": None}, "hl": (254, 231, 97)},
        "ps2": {"fill": (16, 26, 82, 228), "radius": 0.35, "border": (3, (150, 190, 255)), "soft": False, "ink": WHITE,
                "cap": {"fill": WHITE, "stroke": (10, 20, 70), "sw": 8, "size": 120, "upper": False, "glow": (110, 160, 255)}},
        "comic": {"bold": comic, "semi": comic_b, "med": comic_b, "fscale": 1.0, "fill": (255, 255, 255, 255), "radius": 0.22,
                  "border": (6, (15, 15, 15)), "hard": (10, 10, (15, 15, 15)), "soft": False, "ink": (15, 15, 15),
                  "cap": {"fill": (255, 214, 0), "stroke": (15, 15, 15), "sw": 11, "size": 150, "upper": True, "glow": None}, "hl": (230, 40, 40)},
        "chalkboard": {"bold": chalk, "semi": chalk, "med": chalk, "fscale": 1.12, "fill": (34, 60, 48, 235), "radius": 0.5,
                       "border": (4, (238, 238, 226)), "soft": False, "ink": (246, 246, 236),
                       "cap": {"fill": (250, 250, 242), "stroke": (30, 52, 42), "sw": 5, "size": 140, "upper": False, "glow": None}, "hl": (255, 214, 120)},
        "glow_sketch": {"fill": (7, 11, 28, 232), "radius": 1.0, "border": (3, neon), "soft": False, "ink": WHITE,
                        "cap": {"fill": WHITE, "stroke": (8, 14, 40), "sw": 6, "size": 128, "upper": False, "glow": neon}, "hl": neon},
        "minimal_line": {"fill": (255, 255, 255, 255), "radius": 1.0, "border": (3, INK), "soft": False,
                         "cap": {"fill": INK, "stroke": (251, 250, 247), "sw": 7, "size": 120, "upper": False, "glow": None}},
        "flat_vector": {"soft": False, "hard": (0, 12, (0, 0, 0, 38))},
        "real_footage": {"fill": (18, 18, 22, 228), "ink": WHITE, "cap": {"fill": WHITE, "stroke": (12, 12, 14), "sw": 6, "size": 108, "upper": False, "glow": None}, "hl": (255, 221, 64)},
        "cgi_motion": {"fill": (16, 17, 22, 218), "border": (2, (255, 255, 255, 70)), "ink": WHITE},
        "lego": {"fill": (255, 255, 255, 255), "radius": 0.55, "border": (5, (32, 32, 32)), "hard": (0, 9, (150, 22, 22)), "soft": False,
                 "cap": {"fill": (242, 205, 55), "stroke": (30, 30, 30), "sw": 10, "size": 132, "upper": True, "glow": None}},
    }.get(look, {})
    out = dict(base)
    out.update({k: v for k, v in over.items() if k != "cap"})
    out["cap"] = {**base["cap"], **over.get("cap", {})}
    return out


def _edges(f: np.ndarray, scale=0.5, thr=30, soft=24) -> np.ndarray:
    """Soft line mask (0..1, full size) where colour changes - works well on flat/toon renders."""
    sw, sh = int(W * scale), int(H * scale)
    small = np.asarray(Image.fromarray(f).resize((sw, sh), Image.BILINEAR), np.int16)
    m = np.zeros((sh, sw), np.int16)
    dx = np.abs(np.diff(small, axis=1)).sum(2)
    dy = np.abs(np.diff(small, axis=0)).sum(2)
    m[:, :-1] = np.maximum(m[:, :-1], dx)
    m[:-1, :] = np.maximum(m[:-1, :], dy)
    a = np.clip((m - thr) / soft, 0, 1)
    big = Image.fromarray((a * 255).astype(np.uint8)).resize((W, H), Image.BILINEAR)
    return np.asarray(big, np.float32) / 255


def _blend(base, color, alpha):
    a = alpha[..., None] if alpha.ndim == 2 else alpha
    return base * (1 - a) + np.asarray(color, np.float32) * a


class Look:
    def __init__(self, look: str, seed: int = 1, accent=(38, 86, 255)):
        self.look, self.accent = look, tuple(accent)
        rng = np.random.default_rng(seed)
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
        self.xx, self.yy = xx, yy
        r = np.sqrt(((xx - W / 2) / (W * 0.62)) ** 2 + ((yy - H / 2) / (H * 0.62)) ** 2)
        self.vig = np.clip(1.08 - 0.32 * r ** 2, 0.55, 1)[..., None]
        self.grain = rng.normal(0, 1, (H // 2, W // 2)).astype(np.float32)
        if look == "pixel_art":
            pal = []
            for h in PIXEL_PALETTE:
                pal += [int(h[i:i + 2], 16) for i in (0, 2, 4)]
            pal += pal[:3] * (256 - len(PIXEL_PALETTE))
            self.pal_img = Image.new("P", (1, 1))
            self.pal_img.putpalette(pal)
        if look == "ps2":
            b = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]], np.float32) / 16 - 0.5
            self.bayer = np.tile(b, (H // 4 + 1, W // 4 + 1))[:H, :W][..., None]
            self.scan = np.where((np.arange(H) % 3)[:, None] == 2, 0.86, 1.0).astype(np.float32)[..., None]
        if look == "comic":
            p = 11.0
            gx, gy = (xx % p) / p - 0.5, (yy % p) / p - 0.5
            self.dot = np.sqrt(gx * gx + gy * gy)
            self.paper = np.clip(np.asarray(Image.fromarray((rng.normal(128, 18, (H // 4, W // 4))).clip(0, 255).astype(np.uint8))
                                            .resize((W, H), Image.BILINEAR), np.float32) / 255 * 0.05 + 0.97, 0, 1)[..., None]
        if look == "chalkboard":
            n = rng.normal(0, 1, (H // 8, W // 8)).astype(np.float32)
            smudge = np.asarray(Image.fromarray(((n - n.min()) / (np.ptp(n) + 1e-6) * 255).astype(np.uint8)).resize((W, H), Image.BICUBIC)
                                .filter(ImageFilter.GaussianBlur(30)), np.float32) / 255
            fine = rng.normal(0, 1, (H, W)).astype(np.float32)
            board = np.array((34, 62, 50), np.float32) * (0.86 + 0.28 * smudge[..., None]) + fine[..., None] * 3
            self.board = board
            self.chalk_noise = np.clip(0.55 + 0.45 * rng.random((H, W)).astype(np.float32), 0, 1)
            self.hatch = (((xx + yy) % 10) < 3).astype(np.float32)
            frame = np.zeros((H, W), np.float32)
            bw = 30
            frame[:bw, :] = frame[-bw:, :] = 1
            frame[:, :bw] = frame[:, -bw:] = 1
            self.frame = frame[..., None]
            wood = np.array((122, 82, 50), np.float32) * (0.85 + 0.15 * np.sin(yy / 9 + xx / 60)[..., None])
            self.wood = wood
        if look == "glow_sketch":
            g = np.clip(yy / H, 0, 1)[..., None]
            bg = np.array((5, 8, 22), np.float32) * (1 - g) + np.array((11, 20, 48), np.float32) * g
            grid = (((xx % 54) < 1.5) | ((yy % 54) < 1.5)).astype(np.float32)[..., None]
            self.bg = bg + grid * 9
        if look == "minimal_line":
            self.paper = np.array((251, 250, 247), np.float32)

    # ------------------------------------------------------------------ reveal (drawn-on effect at each shot start)
    def _reveal(self, lt):
        p = min(1.0, lt / 0.75)
        if p >= 1:
            return 1.0
        edge = (self.xx / W) * 0.75 + (self.yy / H) * 0.35
        return np.clip((p * 1.25 - edge) / 0.12, 0, 1)

    # ------------------------------------------------------------------ the looks
    def apply(self, f: np.ndarray, t: float, lt: float) -> np.ndarray:
        L = self.look
        if L == "pixel_art":
            small = Image.fromarray(f).resize((180, 320), Image.BOX)
            q = small.quantize(palette=self.pal_img, dither=Image.Dither.NONE).convert("RGB")
            a = np.asarray(q, np.int16)
            lum = a.sum(2)
            e = np.zeros(lum.shape, bool)
            e[:, 1:] |= np.abs(np.diff(lum, axis=1)) > 120
            e[1:, :] |= np.abs(np.diff(lum, axis=0)) > 120
            darker = np.zeros(lum.shape, bool)  # outline only on the darker side of an edge
            darker[:, 1:] |= (np.diff(lum, axis=1) < -120)
            darker[:, :-1] |= (np.diff(lum, axis=1) > 120)
            darker[1:, :] |= (np.diff(lum, axis=0) < -120)
            darker[:-1, :] |= (np.diff(lum, axis=0) > 120)
            a = a.copy()
            a[e & darker] = (24, 20, 37)
            return np.asarray(Image.fromarray(a.astype(np.uint8)).resize((W, H), Image.NEAREST))
        if L == "ps2":
            # 480i-era console: low internal resolution, soft upscale, glow, 15-bit colour banding, interlace
            lo = Image.fromarray(f).resize((300, 534), Image.BILINEAR).resize((W, H), Image.BILINEAR)
            x = np.asarray(lo, np.float32)
            glow = np.asarray(lo.filter(ImageFilter.GaussianBlur(14)), np.float32)
            x = x * 0.82 + np.maximum(glow - 70, 0) * 0.55 + glow * 0.1
            gray = x.mean(2, keepdims=True)
            x = gray + (x - gray) * 1.25
            x = x * np.array((0.96, 1.0, 1.07), np.float32)
            x = np.round((x + self.bayer * 22) / 16) * 16
            x[..., 0] = np.roll(x[..., 0], 3, axis=1)
            x[..., 2] = np.roll(x[..., 2], -3, axis=1)
            return np.clip(x * self.scan * self.vig, 0, 255).astype(np.uint8)
        if L == "comic":
            im = Image.fromarray(f).filter(ImageFilter.MedianFilter(5))
            im = ImageOps.posterize(im, 3)
            x = np.asarray(im, np.float32)
            gray = x.mean(2, keepdims=True)
            x = np.clip(gray + (x - gray) * 1.35, 0, 255)
            lum = x.mean(2) / 255
            r = np.clip((0.66 - lum) * 0.95, 0, 0.5)
            dots = (self.dot < r).astype(np.float32)
            x = x * (1 - 0.5 * dots[..., None])
            ink = _edges(f, 0.5, 34, 18)
            ink = np.asarray(Image.fromarray((ink * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(5)), np.float32) / 255
            x = _blend(x, (15, 15, 15), ink * 0.95) * self.paper
            x[:24, :] = x[-24:, :] = 255
            x[:, :24] = x[:, -24:] = 255
            x[24:32, 24:-24] = x[-32:-24, 24:-24] = 15
            x[24:-24, 24:32] = x[24:-24, -32:-24] = 15
            return np.clip(x, 0, 255).astype(np.uint8)
        if L == "flat_vector":
            # flat illustration: 2-tone shading (from the render), cleaned textures, saturated colour,
            # thin outlines in a darker tone of each colour
            im = Image.fromarray(f).resize((540, 960), Image.BILINEAR).filter(ImageFilter.MedianFilter(3))
            arr = np.asarray(im, np.float32)
            gray = arr.mean(2, keepdims=True)
            arr = np.clip(gray + (arr - gray) * 1.25 + 6, 0, 255)
            x = np.asarray(Image.fromarray(arr.astype(np.uint8)).resize((W, H), Image.BICUBIC), np.float32)
            lines = _edges(f, 0.5, 46, 30)
            x = x * (1 - lines[..., None] * 0.5)
            return np.clip(x, 0, 255).astype(np.uint8)
        if L == "minimal_line":
            lines = _edges(f, 0.6, 26, 20)
            x = _blend(np.broadcast_to(self.paper, f.shape).copy(), (0, 0, 0), np.zeros(f.shape[:2], np.float32))
            x = x * 0.84 + f.astype(np.float32) * 0.16
            x = _blend(x, INK, lines * 0.92)
            return np.clip(x, 0, 255).astype(np.uint8)
        if L == "chalkboard":
            rv = self._reveal(lt)
            lines = _edges(f, 0.5, 26, 22)
            lines = np.asarray(Image.fromarray((lines * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(3)), np.float32) / 255
            col = f.astype(np.float32)
            pastel = col * 0.55 + 255 * 0.45
            x = self.board.copy()
            fill_a = (self.hatch * 0.42 + 0.1) * (1 - lines) * (np.ones_like(lines) * rv)
            x = _blend(x, 0, np.zeros_like(lines))
            x = x * (1 - fill_a[..., None]) + pastel * fill_a[..., None]
            x = _blend(x, (246, 246, 236), lines * self.chalk_noise * (rv if np.isscalar(rv) else rv))
            x = x * (1 - self.frame) + self.wood * self.frame
            return np.clip(x, 0, 255).astype(np.uint8)
        if L == "glow_sketch":
            rv = self._reveal(lt)
            lines = _edges(f, 0.5, 24, 20) * (rv if np.isscalar(rv) else rv)
            col = f.astype(np.float32)
            gray = col.mean(2, keepdims=True)
            neon = np.clip(gray + (col - gray) * 2.2, 0, 255)
            neon = np.clip(neon * 0.6 + 130, 0, 255)
            ln = neon * lines[..., None]
            g1 = np.asarray(Image.fromarray(ln.astype(np.uint8)).filter(ImageFilter.GaussianBlur(7)), np.float32)
            g2 = np.asarray(Image.fromarray(ln.astype(np.uint8)).filter(ImageFilter.GaussianBlur(22)), np.float32)
            x = self.bg + col * 0.06 + g2 * 1.1 + g1 * 1.3 + ln * 0.9
            x *= 1 + 0.025 * math.sin(t * 23)
            return np.clip(x, 0, 255).astype(np.uint8)
        if L == "cgi_motion":
            x = f.astype(np.float32) / 255
            x = x * x * (3 - 2 * x) * 0.35 + x * 0.65  # gentle S-curve
            lum = x.mean(2, keepdims=True)
            x = x + (0.5 - lum) * np.array((-0.02, 0.0, 0.03)) + (lum - 0.5) * np.array((0.03, 0.01, -0.02))
            g = np.roll(self.grain, int(t * 131) % 50, axis=0)
            gr = np.asarray(Image.fromarray(((g * 20) + 128).clip(0, 255).astype(np.uint8)).resize((W, H)), np.float32) - 128
            x = x * 255 * self.vig + gr[..., None] * 0.18
            return np.clip(x, 0, 255).astype(np.uint8)
        if L == "lego":
            x = f.astype(np.float32)
            gray = x.mean(2, keepdims=True)
            x = (gray + (x - gray) * 1.12) * (0.94 + 0.06 * self.vig)
            return np.clip(x, 0, 255).astype(np.uint8)
        return f
