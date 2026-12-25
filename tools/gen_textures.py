"""Generate tileable photoreal-ish PBR ground textures (albedo + normal + roughness) procedurally.

    python tools/gen_textures.py      -> renderer/scene/tex/<kind>_{c,n,r}.jpg

Everything is made from spectral noise / Voronoi cells, so the textures tile seamlessly and carry no licence.
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "renderer" / "scene" / "tex"
N = 1024


def rng(seed):
    return np.random.default_rng(seed)


def noise(seed, beta=1.6, aniso=(1.0, 1.0), n=N, lo=1.0):
    """Tileable 1/f^beta noise in [0,1]. aniso stretches features (e.g. wood grain)."""
    w = rng(seed).standard_normal((n, n))
    fy = np.fft.fftfreq(n)[:, None] * n * aniso[1]
    fx = np.fft.fftfreq(n)[None, :] * n * aniso[0]
    f = np.sqrt(fx ** 2 + fy ** 2)
    f[0, 0] = 1
    flt = 1.0 / np.maximum(f, lo) ** beta
    flt[0, 0] = 0
    v = np.real(np.fft.ifft2(np.fft.fft2(w) * flt))
    v = (v - v.min()) / (np.ptp(v) + 1e-9)
    return v


def blur(a, r):
    """Gaussian blur done in the frequency domain, so it wraps around (keeps the texture tileable)."""
    if r <= 0:
        return a
    n0, n1 = a.shape
    fy = np.fft.fftfreq(n0)[:, None]
    fx = np.fft.fftfreq(n1)[None, :]
    g = np.exp(-2 * (np.pi * r) ** 2 * (fx ** 2 + fy ** 2))
    return np.real(np.fft.ifft2(np.fft.fft2(a) * g)).astype(np.float32)


def voronoi(seed, cells, n=N, jitter=1.0):
    """Tileable Voronoi: returns (F1 distance, F2-F1 edge distance, cell id), distances in pixels."""
    r = rng(seed)
    k = int(np.sqrt(cells))
    pts = []
    for i in range(k):
        for j in range(k):
            pts.append(((i + 0.5 + (r.random() - 0.5) * jitter) / k, (j + 0.5 + (r.random() - 0.5) * jitter) / k))
    pts = np.array(pts) * n
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    f1 = np.full((n, n), 1e9, np.float32)
    f2 = np.full((n, n), 1e9, np.float32)
    cid = np.zeros((n, n), np.int32)
    for idx, (px, py) in enumerate(pts):
        dx = np.abs(xx - px)
        dx = np.minimum(dx, n - dx)
        dy = np.abs(yy - py)
        dy = np.minimum(dy, n - dy)
        d = np.sqrt(dx * dx + dy * dy)
        closer = d < f1
        f2 = np.where(closer, f1, np.minimum(f2, d))
        cid = np.where(closer, idx, cid)
        f1 = np.where(closer, d, f1)
    return f1, f2 - f1, cid


def normal_from_height(h, strength):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * strength
    nz = np.ones_like(h)
    l = np.sqrt(dx * dx + dy * dy + nz * nz)
    n = np.stack([-dx / l, dy / l, nz / l], -1)
    return (n * 0.5 + 0.5)


def save(kind, col, height, rough, strength=3.0):
    OUT.mkdir(parents=True, exist_ok=True)
    c = np.clip(col, 0, 1)
    Image.fromarray((c * 255).astype(np.uint8)).save(OUT / f"{kind}_c.jpg", quality=88)
    Image.fromarray((normal_from_height(height, strength) * 255).astype(np.uint8)).save(OUT / f"{kind}_n.jpg", quality=90)
    r = Image.fromarray((np.clip(rough, 0, 1) * 255).astype(np.uint8)).resize((256, 256), Image.BILINEAR)
    r.save(OUT / f"{kind}_r.jpg", quality=90)
    print("saved", kind)


def rgb(*c):
    return np.array(c, np.float32)[None, None, :] / 255.0


def mix(a, b, t):
    return a * (1 - t[..., None]) + b * t[..., None]


def speckle(seed, density, size):
    r = rng(seed)
    s = (r.random((N, N)) < density).astype(np.float32)
    return np.clip(blur(s, size) * (6 / max(size, 0.6)), 0, 1)


def grid_lines(cols, rows, width, offset_rows=False):
    yy, xx = np.mgrid[0:N, 0:N].astype(np.float32)
    ch, cw = N / rows, N / cols
    row = np.floor(yy / ch)
    xs = xx + (row % 2) * (cw / 2 if offset_rows else 0)
    gx = np.abs(((xs + cw / 2) % cw) - cw / 2)
    gy = np.abs(((yy + ch / 2) % ch) - ch / 2)
    d = np.minimum(gx, gy)
    cell = (np.floor(xs / cw) % cols) + row * cols
    return d, cell


def gen_asphalt():
    base = noise(1, 1.3) * 0.5 + noise(2, 0.6) * 0.5
    agg = speckle(3, 0.06, 0.9)
    dark = speckle(4, 0.05, 0.8)
    stain = blur(noise(5, 2.2), 6)
    h = agg * 0.8 - dark * 0.5 + base * 0.3
    cr = Image.new("L", (N, N), 0)
    d = ImageDraw.Draw(cr)
    r = rng(6)
    for _ in range(5):
        x, y = r.random() * N, r.random() * N
        a = r.random() * 6.28
        for _ in range(90):
            a += (r.random() - 0.5) * 0.9
            nx, ny = x + np.cos(a) * 6, y + np.sin(a) * 6
            for ox in (-N, 0, N):
                for oy in (-N, 0, N):
                    d.line([(x + ox, y + oy), (nx + ox, ny + oy)], fill=255, width=2)
            x, y = nx % N, ny % N
    crack = blur(np.asarray(cr, np.float32) / 255, 0.8)
    v = 0.2 + base * 0.07 + agg * 0.2 - dark * 0.08 - stain * 0.06 - crack * 0.12
    col = mix(rgb(48, 50, 54), rgb(120, 120, 118), np.clip(v * 2.2 - 0.2, 0, 1))
    save("asphalt", col, h - crack * 1.2, 0.82 + stain * 0.15 - agg * 0.1, 4.0)


def gen_pavers():
    d, cell = grid_lines(4, 4, 3)
    r = rng(7)
    tint = r.random(int(cell.max()) + 1)[cell.astype(int)]
    n1, n2 = noise(8, 1.8), noise(9, 0.8)
    edge = np.clip(d / 10, 0, 1) ** 0.6
    groove = np.clip(d / 4, 0, 1)
    pores = speckle(10, 0.02, 0.7)
    v = 0.55 + tint * 0.1 + n1 * 0.12 + n2 * 0.05 - pores * 0.08
    col = mix(rgb(118, 112, 104), rgb(205, 198, 186), np.clip(v, 0, 1)) * (0.55 + 0.45 * groove[..., None])
    h = edge * 0.8 + n2 * 0.15 - pores * 0.2
    save("pavers", col, h, 0.78 + n1 * 0.15 - groove * 0.0, 5.0)


def gen_grass():
    r = rng(11)
    im = Image.new("RGB", (N, N), (58, 46, 30))
    d = ImageDraw.Draw(im)
    hgt = Image.new("L", (N, N), 0)
    dh = ImageDraw.Draw(hgt)
    patch = noise(12, 2.0)
    for _ in range(60000):
        x, y = r.random() * N, r.random() * N
        p = patch[int(y) % N, int(x) % N]
        g = int(80 + r.random() * 80 + p * 40)
        c = (int(g * (0.35 + r.random() * 0.25 + p * 0.15)), g + int(r.random() * 30), int(g * (0.2 + r.random() * 0.2)))
        a = -1.57 + (r.random() - 0.5) * 1.4
        L = 8 + r.random() * 16
        x2, y2 = x + np.cos(a) * L, y + np.sin(a) * L
        for ox in (-N, 0, N):
            for oy in (-N, 0, N):
                d.line([(x + ox, y + oy), (x2 + ox, y2 + oy)], fill=c, width=2)
                dh.line([(x + ox, y + oy), (x2 + ox, y2 + oy)], fill=int(120 + r.random() * 135), width=2)
    col = np.asarray(im, np.float32) / 255
    h = np.asarray(hgt, np.float32) / 255
    save("grass", col, h, 0.88 + 0 * h, 2.5)


def gen_sand():
    grain = blur(rng(13).random((N, N)).astype(np.float32), 0.6)
    warp = noise(14, 2.2)
    yy, xx = np.mgrid[0:N, 0:N].astype(np.float32) / N
    rip = np.sin(2 * np.pi * (yy * 9 + xx * 2 + warp * 2.5)) * 0.5 + 0.5
    n = noise(15, 1.6)
    h = rip * 0.6 + grain * 0.5 + n * 0.3
    col = mix(rgb(196, 168, 124), rgb(236, 214, 172), np.clip(0.45 + n * 0.3 + grain * 0.25 + rip * 0.12, 0, 1))
    save("sand", col, h, 0.92 + grain * 0.06, 3.0)


def gen_wood():
    rows = 6
    yy, xx = np.mgrid[0:N, 0:N].astype(np.float32)
    ph = N / rows
    row = np.floor(yy / ph).astype(int)
    r = rng(16)
    off = r.random(rows) * N
    tint = r.random(rows * 4)
    grain = noise(17, 1.4, aniso=(10.0, 1.0))
    rings = np.sin(grain * 40) * 0.5 + 0.5
    fine = noise(18, 0.9, aniso=(14.0, 1.0))
    seglen = N / 2
    seg = np.floor(((xx + off[row]) % N) / seglen).astype(int)
    plank = row * 4 + seg
    ty = np.minimum(yy % ph, ph - yy % ph)
    tx = np.minimum((xx + off[row]) % seglen, seglen - (xx + off[row]) % seglen)
    gap = np.clip(np.minimum(ty, tx) / 2.5, 0, 1)
    v = 0.4 + tint[plank] * 0.35 + rings * 0.18 + fine * 0.12
    col = mix(rgb(112, 70, 40), rgb(196, 140, 88), np.clip(v, 0, 1)) * (0.35 + 0.65 * gap[..., None])
    h = gap * 0.6 + fine * 0.25 + rings * 0.1
    save("wood", col, h, 0.38 + fine * 0.2 + (1 - gap) * 0.5, 3.0)


def gen_carpet():
    loops = blur(rng(19).random((N, N)).astype(np.float32), 0.9)
    n = noise(20, 1.8)
    col = mix(rgb(70, 82, 104), rgb(118, 132, 156), np.clip(loops * 0.7 + n * 0.4, 0, 1))
    save("carpet", col, loops, 0.98 + 0 * loops, 2.0)


def gen_concrete():
    n1, n2 = noise(21, 2.0), noise(22, 1.0)
    pores = speckle(23, 0.015, 0.7)
    d, _ = grid_lines(2, 2, 2)
    joint = np.clip(d / 2.5, 0, 1)
    v = 0.55 + n1 * 0.2 + n2 * 0.08 - pores * 0.15
    col = mix(rgb(120, 120, 118), rgb(196, 194, 188), np.clip(v, 0, 1)) * (0.6 + 0.4 * joint[..., None])
    save("concrete", col, n2 * 0.3 - pores * 0.4 + joint * 0.5, 0.72 + n1 * 0.2, 3.0)


def tiles(kind, cols, base1, base2, grout, gw, rough, veins=False, checker=False, seed=30):
    d, cell = grid_lines(cols, cols, gw)
    r = rng(seed)
    tint = r.random(int(cell.max()) + 1)[cell.astype(int)]
    n = noise(seed + 1, 1.7)
    v = 0.4 + tint * 0.25 + n * 0.25
    if veins:
        w = noise(seed + 2, 1.9)
        vein = np.clip(1 - np.abs(np.sin((w * 9 + n * 2) * np.pi)) * 6, 0, 1)
        v = v - vein * 0.45
    col = mix(base1, base2, np.clip(v, 0, 1))
    if checker:
        yy, xx = np.mgrid[0:N, 0:N]
        chk = ((xx // (N // cols) + yy // (N // cols)) % 2).astype(np.float32)
        dark = mix(rgb(24, 24, 28), rgb(58, 58, 64), np.clip(v, 0, 1))
        col = mix(col, dark, chk)
    gm = np.clip((d - gw * 0.5) / 2.0, 0, 1)
    col = col * gm[..., None] + grout * (1 - gm[..., None])
    h = gm * 0.7 + n * 0.08
    save(kind, col, h, rough + (1 - gm) * 0.5 + n * 0.08, 4.0)


def gen_snow():
    n1, n2 = noise(40, 2.2), noise(41, 1.2)
    sp = speckle(42, 0.004, 0.5)
    col = mix(rgb(206, 216, 230), rgb(250, 252, 255), np.clip(0.5 + n1 * 0.4 + n2 * 0.15 + sp * 0.5, 0, 1))
    save("snow", col, n1 * 0.8 + n2 * 0.3, 0.6 - sp * 0.3 + n2 * 0.1, 3.0)


def gen_rubber():
    n = noise(43, 1.2)
    fl = speckle(44, 0.03, 0.8)
    fl2 = speckle(45, 0.02, 0.8)
    col = mix(rgb(26, 27, 30), rgb(46, 48, 52), n)
    col = mix(col, rgb(70, 110, 160), np.clip(fl, 0, 1) * 0.6)
    col = mix(col, rgb(150, 150, 150), np.clip(fl2, 0, 1) * 0.4)
    save("rubber", col, n * 0.4 + fl * 0.3, 0.95 + 0 * n, 2.0)


def stones(kind, cells, c1, c2, gap_col, seed, gapw=5, rough=0.8):
    f1, edge, cid = voronoi(seed, cells, jitter=0.9)
    r = rng(seed + 1)
    tint = r.random(int(cid.max()) + 1)[cid]
    n = noise(seed + 2, 1.5)
    dome = np.clip(edge / (gapw * 3), 0, 1) ** 0.5
    gap = np.clip((edge - gapw * 0.3) / gapw, 0, 1)
    col = mix(c1, c2, np.clip(0.3 + tint * 0.5 + n * 0.3, 0, 1)) * (0.75 + 0.25 * dome[..., None])
    col = col * gap[..., None] + gap_col * (1 - gap[..., None])
    save(kind, col, dome * 0.9 + n * 0.15, rough + (1 - gap) * 0.15 - dome * 0.1, 5.0)


def gen_metal():
    yy, xx = np.mgrid[0:N, 0:N].astype(np.float32)
    s = N / 8
    u, v = (xx % s) / s - 0.5, (yy % s) / s - 0.5
    row = np.floor(yy / s) % 2
    a = np.where(row > 0, 0.6, -0.6)
    ru = u * np.cos(a) - v * np.sin(a)
    rv = u * np.sin(a) + v * np.cos(a)
    dia = np.clip(1 - (np.abs(ru) * 7 + np.abs(rv) * 1.6), 0, 1)
    n = noise(50, 1.4)
    scr = noise(51, 0.5, aniso=(30.0, 1.0))
    col = mix(rgb(120, 124, 130), rgb(190, 194, 200), np.clip(0.4 + n * 0.3 + scr * 0.2 + dia * 0.2, 0, 1))
    save("metal", col, dia + scr * 0.05, 0.38 + n * 0.2 - dia * 0.1, 4.0)


if __name__ == "__main__":
    gen_asphalt()
    gen_pavers()
    gen_grass()
    gen_sand()
    gen_wood()
    gen_carpet()
    gen_concrete()
    tiles("tiles", 6, rgb(226, 222, 214), rgb(246, 244, 238), rgb(170, 166, 158), 3, 0.18, seed=30)
    tiles("slate", 4, rgb(46, 48, 54), rgb(78, 80, 88), rgb(120, 118, 112), 3, 0.5, seed=33)
    tiles("marble", 2, rgb(214, 212, 208), rgb(246, 245, 242), rgb(150, 148, 144), 2, 0.08, veins=True, seed=36)
    tiles("checker", 6, rgb(226, 224, 218), rgb(248, 247, 243), rgb(140, 138, 134), 2, 0.12, veins=True, checker=True, seed=60)
    gen_snow()
    gen_rubber()
    stones("cobble", 100, rgb(96, 92, 88), rgb(160, 150, 136), rgb(50, 44, 38), 46)
    stones("gravel", 900, rgb(150, 136, 112), rgb(214, 200, 176), rgb(110, 96, 76), 48, gapw=2, rough=0.9)
    gen_metal()
