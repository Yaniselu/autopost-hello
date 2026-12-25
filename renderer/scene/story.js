// "Story" reels v2: a little cartoon 3D town that an AI director uses like a film set.
// One street with cutaway buildings (shop, home, office, warehouse) and a park, plus an abstract
// studio stage. Every shot picks a place, an era (now / past), a time of day, a camera, a cast that
// walks, sits, types, calls, talks (speech bubbles), thinks, celebrates... and props (paper piles,
// money rain, confetti, rain clouds, light bulbs, boxes, message bubbles).
// Every frame is computed from (shot, local time) only, so several browsers can render in parallel.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { BokehPass } from "three/addons/postprocessing/BokehPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Reflector } from "three/addons/objects/Reflector.js";

const $ = (id) => document.getElementById(id);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const eio = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const eob = (x) => { x = clamp(x); const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const lerp = (a, b, k) => a + (b - a) * k;
function rng(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; }; }
function hash(str) { let h = 2166136261; for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

let J, W, H, R, renderer, scene, camera, sun, hemi, skyMat;
const night = { stars: null, moon: null, lights: [], lamps: [] };
let ACC, ACC_D;
const FLOOR = 0.12, WALK = 0.06;
const SETS = {};            // name -> {x, slots, cams, door, outside, crowd, groups:{now,past}, clock}
const ERA = { now: [], past: [] };
const clouds = [];
const chars = [];           // all character rigs
const CAST = {};            // id -> rig
const crowd = [];
const FX = {};              // prop effects
// visual style -> how the 3D world is rendered (the final look is finished in Python, autoposter/looks.py)
const LOOK_MODE = { explainer_3d: "std", cgi_motion: "cgi", lego: "lego", ps2: "ps2", pixel_art: "toon", comic: "toon",
  flat_vector: "toon2", minimal_line: "flat", chalkboard: "flat", glow_sketch: "flat" };
let MODE = "std", composer = null, bokeh = null, FOCUS = null;
const movers = [];          // background traffic
let GRAD3, GRAD2;
function gradTex(levels) { const d = new Uint8Array(levels.length * 4); levels.forEach((v, i) => d.set([v, v, v, 255], i * 4));
  const t = new THREE.DataTexture(d, levels.length, 1, THREE.RGBAFormat); t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t; }

// ------------------------------------------------------------------ helpers
function mat(c, o = {}) {
  const base = { color: c, transparent: !!o.t, opacity: o.o ?? 1, map: o.map || null, side: o.ds ? THREE.DoubleSide : THREE.FrontSide };
  const emi = { emissive: o.e ?? 0x000000, emissiveIntensity: o.ei ?? 1, ...(o.em ? { emissiveMap: o.em } : {}) };
  if (MODE === "flat") return new THREE.MeshBasicMaterial({ ...base, color: o.e && (o.ei ?? 1) >= 0.5 && !o.map ? o.e : c });
  if (MODE === "toon" || MODE === "toon2") return new THREE.MeshToonMaterial({ ...base, ...emi, gradientMap: MODE === "toon" ? GRAD3 : GRAD2 });
  if (MODE === "ps2") return new THREE.MeshLambertMaterial({ ...base, ...emi, flatShading: true });
  if (MODE === "lego") return new THREE.MeshPhysicalMaterial({ ...base, ...emi, roughness: o.map ? 0.5 : 0.32, metalness: 0, clearcoat: 0.55, clearcoatRoughness: 0.22 });
  const r = o.r ?? 0.78, m = o.m ?? 0;
  if (MODE === "std" || MODE === "cgi") {
    const gloss = o.cc ?? (m >= 0.3 || r <= 0.36 ? 0.6 : 0);
    return new THREE.MeshPhysicalMaterial({ ...base, ...emi, roughness: r, metalness: m, clearcoat: gloss, clearcoatRoughness: 0.18, envMapIntensity: 1.0 });
  }
  return new THREE.MeshStandardMaterial({ ...base, ...emi, roughness: r, metalness: m });
}
function add(parent, geo, m, x = 0, y = 0, z = 0, cast = true) {
  const me = new THREE.Mesh(geo, m); me.position.set(x, y, z); me.castShadow = cast; me.receiveShadow = true; parent.add(me); return me;
}
const box = (w, h, d, r = 0.02) => (r > 0 && MODE !== "ps2" ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2)) : new THREE.BoxGeometry(w, h, d));
const sph = (r, a = 20, b = 14) => (MODE === "ps2" ? new THREE.SphereGeometry(r, Math.max(6, Math.round(a / 3)), Math.max(4, Math.round(b / 3))) : new THREE.SphereGeometry(r, a, b));
const cyl = (r1, r2, h, s = 20) => new THREE.CylinderGeometry(r1, r2, h, MODE === "ps2" ? Math.min(s, 7) : s);
function canvasTex(w, h, draw) {
  const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d"); draw(x, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
function rr(x, X, Y, w, h, r) { x.beginPath(); x.roundRect(X, Y, w, h, r); }
const hex = (c) => "#" + new THREE.Color(c).getHexString();
function group(parent, x = 0, y = 0, z = 0) { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; }
function sprite(tex, w, h) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, depthTest: false })); s.scale.set(w, h, 1); s.renderOrder = 20; s.visible = false; scene.add(s); return s; }

// ================================================================== RENDERING FX
// PBR detail (normal maps, clearcoat), image-based lighting, planar reflections, volumetric light shafts,
// GPU particles (dust in the light), contact shadows, interior-mapped windows, HDR bloom.
const FX3D = () => MODE !== "flat";
const _nm = {};
function normalTex(kind, rep = 4) {
  const key = kind + rep;
  if (_nm[key]) return _nm[key];
  const N = 256, h = new Float32Array(N * N), rnd = rng(hash(kind));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0;
    if (kind === "tiles") v = (x % 64 < 3 || y % 64 < 3) ? -1 : 0.15 * Math.sin(x * 0.7) * Math.sin(y * 0.5);
    else if (kind === "wood") v = Math.sin(y * 0.35 + Math.sin(x * 0.03) * 3) * 0.5 + ((y % 32) < 1 ? -1 : 0);
    else if (kind === "fabric") v = (Math.sin(x * 1.6) + Math.sin(y * 1.6)) * 0.35;
    else if (kind === "hair") v = Math.sin(x * 1.9 + Math.sin(y * 0.05) * 4) * 0.6 + (rnd() - 0.5) * 0.6;
    else if (kind === "denim") v = Math.sin((x + y) * 1.2) * 0.4 + Math.sin(x * 2.4) * 0.15;
    else if (kind === "brick") v = ((y % 32) < 2 || ((x + (Math.floor(y / 32) % 2) * 32) % 64) < 2) ? -1 : 0.1;
    else v = 0;
    h[y * N + x] = v + (rnd() - 0.5) * (kind === "plaster" || kind === "sand" ? 0.9 : 0.12);
  }
  if (kind === "plaster" || kind === "sand") { for (let p = 0; p < 2; p++) for (let i = N + 1; i < N * N - N - 1; i++) h[i] = (h[i] * 4 + h[i - 1] + h[i + 1] + h[i - N] + h[i + N]) / 8; }
  const c = document.createElement("canvas"); c.width = c.height = N; const x2 = c.getContext("2d"); const img = x2.createImageData(N, N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x - 1 + N) % N)], dy = h[((y + 1) % N) * N + x] - h[((y - 1 + N) % N) * N + x];
    const s = kind === "plaster" || kind === "sand" ? 2.5 : 1.2, nx = -dx * s, ny = -dy * s, nz = 1, l = Math.hypot(nx, ny, nz);
    img.data.set([((nx / l) * 0.5 + 0.5) * 255, ((ny / l) * 0.5 + 0.5) * 255, ((nz / l) * 0.5 + 0.5) * 255, 255], i * 4);
  }
  x2.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, rep); _nm[key] = t; return t;
}
function addNormal(m, kind, rep = 4, strength = 0.6) {
  if (!FX3D() || !m || !("normalMap" in m) || MODE === "toon" || MODE === "toon2" || MODE === "ps2") return m;
  m.normalMap = normalTex(kind, rep); m.normalScale = new THREE.Vector2(strength, strength); m.needsUpdate = true; return m;
}

// contact shadows: soft dark decals where furniture, cars and props touch the ground
let _cblob = null;
function contactShadow(parent, x, z, w, d, y = 0.008, o = 0.5) {
  if (!FX3D()) return null;
  if (!_cblob) _cblob = canvasTex(128, 128, (c) => { const g = c.createRadialGradient(64, 64, 6, 64, 64, 62); g.addColorStop(0, "rgba(15,12,10,.7)"); g.addColorStop(0.6, "rgba(15,12,10,.3)"); g.addColorStop(1, "rgba(15,12,10,0)"); c.fillStyle = g; c.fillRect(0, 0, 128, 128); });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: _cblob, transparent: true, depthWrite: false, opacity: o }));
  m.rotation.x = -Math.PI / 2; m.position.set(x, y, z); m.renderOrder = 1; parent.add(m); return m;
}

// volumetric light: additive cones with soft edges and a vertical falloff (fake god rays)
const shaftMat = (color, o) => new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  uniforms: { col: { value: new THREE.Color(color) }, op: { value: o }, t: { value: 0 } },
  vertexShader: "varying vec3 vN; varying vec3 vV; varying float vY; void main(){ vec4 wp = modelMatrix*vec4(position,1.); vN = normalize(mat3(modelMatrix)*normal); vV = normalize(cameraPosition-wp.xyz); vY = uv.y; gl_Position = projectionMatrix*viewMatrix*wp; }",
  fragmentShader: "uniform vec3 col; uniform float op; uniform float t; varying vec3 vN; varying vec3 vV; varying float vY; void main(){ float rim = pow(abs(dot(normalize(vN), normalize(vV))), 1.6); float fall = smoothstep(0.0, 1.0, vY); float flick = 0.92 + 0.08*sin(t*2.3 + vY*6.); gl_FragColor = vec4(col * rim * fall * op * flick, 1.0); }",
});
const SHAFTS = [];
function lightShaft(parent, x, y, z, h, r, color = 0xfff1d6, o = 0.16, nightOnly = false) {
  if (!FX3D()) return null;
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.18, r, h, 28, 1, true), shaftMat(color, o));
  m.position.set(x, y - h / 2, z); m.renderOrder = 5; m.userData.night = nightOnly; parent.add(m); SHAFTS.push(m); return m;
}

// planar reflections under semi-transparent floors (shiny floors, wet roads)
const REFLECTORS = [];
function reflectFloor(floorMesh, x, y, z, w, d, through = 0.18, onlyRain = false) {
  if (!FX3D() || MODE === "ps2" || !floorMesh) return null;
  const rf = new Reflector(new THREE.PlaneGeometry(w, d), { textureWidth: 384, textureHeight: 384, color: 0x9a9a9a, clipBias: 0.003 });
  rf.rotation.x = -Math.PI / 2; rf.position.set(x, y - 0.004, z); scene.add(rf);
  const fm = floorMesh.material; fm.transparent = true; fm.opacity = 1 - through; fm.depthWrite = true; fm.needsUpdate = true;
  rf.userData = { onlyRain, floor: floorMesh, through }; REFLECTORS.push(rf); return rf;
}

// GPU particles: dust motes drifting in the light, computed entirely in the vertex shader
function buildDust() {
  if (!FX3D()) return;
  const n = 1400, pos = new Float32Array(n * 3), seed = new Float32Array(n);
  for (let i = 0; i < n; i++) { pos.set([R() * 2 - 1, R(), R() * 2 - 1], i * 3); seed[i] = R() * 100; }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("seed", new THREE.BufferAttribute(seed, 1));
  FX.dust = new THREE.Points(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    uniforms: { t: { value: 0 }, center: { value: new THREE.Vector3() }, size: { value: new THREE.Vector3(5, 3.2, 5) }, col: { value: new THREE.Color(0xfff3dc) }, amt: { value: 0.55 } },
    vertexShader: "attribute float seed; uniform float t; uniform vec3 center; uniform vec3 size; varying float vA; void main(){ vec3 p = position; p.x += sin(t*0.21 + seed)*0.06 + t*0.012; p.y = fract(p.y + t*0.015 + sin(seed)*0.1); p.z += cos(t*0.17 + seed*1.3)*0.06; p.x = fract(p.x*0.5+0.5)*2.-1.; vec3 w = center + vec3(p.x*size.x, p.y*size.y, p.z*size.z); vec4 mv = viewMatrix*vec4(w,1.); gl_Position = projectionMatrix*mv; gl_PointSize = (2.0 + 2.5*fract(seed*7.13)) * (6.0 / -mv.z); vA = 0.45 + 0.55*sin(t*1.7 + seed*3.0); }",
    fragmentShader: "uniform vec3 col; uniform float amt; varying float vA; void main(){ vec2 c = gl_PointCoord - 0.5; float d = dot(c,c); if (d > 0.25) discard; gl_FragColor = vec4(col * (1.0 - d*4.0) * vA * amt, 1.0); }",
  }));
  FX.dust.frustumCulled = false; scene.add(FX.dust);
}

// interior mapping: windows that show real-looking rooms with depth (walls, floor, ceiling, lights at night)
let INTERIOR_MATS = [];
function interiorMat(cols, rows, seed, base) {
  const m = new THREE.ShaderMaterial({
    uniforms: { cols: { value: cols }, rows: { value: rows }, seed: { value: seed }, nightK: { value: 0 }, wallC: { value: new THREE.Color(base) } },
    vertexShader: "varying vec2 vUv; varying vec3 vView; void main(){ vUv = uv; vec4 wp = modelMatrix*vec4(position,1.); vec3 V = wp.xyz - cameraPosition; mat3 nm = mat3(modelMatrix); vec3 T = normalize(nm*vec3(1.,0.,0.)), B = normalize(nm*vec3(0.,1.,0.)), N = normalize(nm*vec3(0.,0.,1.)); vView = vec3(dot(V,T), dot(V,B), dot(V,N)); gl_Position = projectionMatrix*viewMatrix*wp; }",
    fragmentShader: `uniform float cols; uniform float rows; uniform float seed; uniform float nightK; uniform vec3 wallC; varying vec2 vUv; varying vec3 vView;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + seed) * 43758.5453); }
      void main(){
        vec2 g = vUv * vec2(cols, rows); vec2 id = floor(g); vec2 c = fract(g);
        if (c.x < 0.16 || c.x > 0.84 || c.y < 0.14 || c.y > 0.8) { gl_FragColor = vec4(wallC * (0.92 + 0.08*h(id)), 1.0); return; }
        vec2 w = vec2((c.x - 0.16) / 0.68, (c.y - 0.14) / 0.66);
        vec3 d = normalize(vec3(vView.x, vView.y, -abs(vView.z)));
        vec3 p = vec3(w * 2.0 - 1.0, 1.0);
        vec3 tt = vec3((sign(d.x) - p.x) / d.x, (sign(d.y) - p.y) / d.y, (-1.0 - p.z) / d.z);
        float t = min(min(tt.x, tt.y), tt.z); vec3 q = p + d * t;
        float r = h(id), lit = step(0.35, h(id + 7.0));
        vec3 room = mix(vec3(0.93,0.88,0.78), vec3(0.78,0.86,0.93), step(0.5, r));
        vec3 col;
        if (t == tt.z) col = room * (0.78 + 0.22 * step(0.6, fract(q.x * 1.5 + r))) ;
        else if (t == tt.y) col = d.y < 0.0 ? vec3(0.55,0.42,0.32) : room * 1.05;
        else col = room * 0.86;
        float depth = (1.0 - q.z) * 0.5;
        col *= 0.95 - depth * 0.35;
        vec3 dayC = mix(col * 0.75, vec3(0.75,0.85,0.95), 0.25);
        vec3 nightC = lit > 0.5 ? col * vec3(1.25,1.05,0.75) : col * 0.12;
        vec3 outC = mix(dayC, nightC, nightK);
        float fres = pow(1.0 - abs(normalize(vView).z), 2.0) * 0.35 * (1.0 - nightK * 0.7);
        gl_FragColor = vec4(outC + fres, 1.0);
      }`,
  });
  INTERIOR_MATS.push(m); return m;
}
function windowFacade(x, y, z, w, h, cols, rows, base) {
  if (!FX3D()) return;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), interiorMat(cols, rows, R() * 50, base));
  m.position.set(x, y, z); scene.add(m);
}

function buildFXPost(RW, RH) {
  if (!FX3D() || composer) return;
  composer = new EffectComposer(renderer); composer.setPixelRatio(1); composer.setSize(RW, RH);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(RW, RH), MODE === "ps2" ? 0.3 : 0.4, 0.42, MODE === "ps2" ? 1.6 : 1.45));
  composer.addPass(new OutputPass());
}
function updateFX(t, night, rain) {
  SHAFTS.forEach((s) => { s.material.uniforms.t.value = t; s.visible = !s.userData.night || night; });
  INTERIOR_MATS.forEach((m) => (m.uniforms.nightK.value = night ? 1 : 0));
  REFLECTORS.forEach((r) => { const on = !r.userData.onlyRain || rain; r.visible = on; const fm = r.userData.floor.material; fm.opacity = on ? 1 - r.userData.through : 1; fm.transparent = on; });
  if (FX.dust) { FX.dust.material.uniforms.t.value = t; const L = FOCUS || camera.position; FX.dust.material.uniforms.center.value.set(L.x, (L.y || 1) - 0.6, L.z + 0.6);
    FX.dust.material.uniforms.col.value.set(night ? 0xbcd2ff : 0xfff3dc); FX.dust.material.uniforms.amt.value = night ? 0.35 : 0.5; }
}

// ================================================================== REAL GROUND (photoreal PBR texture sets) + GRASS
const REALG = () => MODE === "std" || MODE === "cgi" || MODE === "toon" || MODE === "toon2" || MODE === "ps2";
const REAL_KINDS = ["asphalt", "pavers", "grass", "sand", "wood", "carpet", "concrete", "tiles", "slate", "marble", "checker", "snow", "rubber", "cobble", "gravel", "metal"];
const TEX_M = { asphalt: 3.2, pavers: 2.4, grass: 1.6, sand: 3, wood: 2.6, carpet: 1.4, concrete: 4, tiles: 1.5, slate: 1.6, marble: 2.4, checker: 1.8, snow: 4, rubber: 2, cobble: 2.2, gravel: 1.4, metal: 1.4 };
const GLOSSY = { tiles: 0.16, marble: 0.2, checker: 0.18, wood: 0.1, slate: 0.08, metal: 0.06 };
const TEXSET = {};
async function loadRealTextures() {
  if (!REALG()) return;
  const L = new THREE.TextureLoader(), ld = (u) => new Promise((ok) => L.load(u, ok, undefined, () => ok(null)));
  await Promise.all(REAL_KINDS.map(async (k) => {
    const [c, n, r] = await Promise.all([ld(`/scene/tex/${k}_c.jpg`), ld(`/scene/tex/${k}_n.jpg`), ld(`/scene/tex/${k}_r.jpg`)]);
    if (!c) return;
    c.colorSpace = THREE.SRGBColorSpace;
    for (const t of [c, n, r]) if (t) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; }
    TEXSET[k] = { c, n, r };
  }));
}
function pbrMat(kind, w, d, o = {}) {
  const T = TEXSET[kind]; if (!T) return null;
  const rep = (t) => { const x = t.clone(); x.needsUpdate = true; x.repeat.set(w / TEX_M[kind], d / TEX_M[kind]); return x; };
  const tint = o.tint ?? 0xffffff;
  if (MODE === "std" || MODE === "cgi") return new THREE.MeshPhysicalMaterial({ color: tint, map: rep(T.c), normalMap: T.n ? rep(T.n) : null, normalScale: new THREE.Vector2(o.ns ?? 1, o.ns ?? 1),
    roughnessMap: T.r ? rep(T.r) : null, roughness: 1, metalness: kind === "metal" ? 0.7 : 0, clearcoat: GLOSSY[kind] ? 0.35 : 0, clearcoatRoughness: 0.25, envMapIntensity: 1 });
  return mat(tint, { map: rep(T.c), r: 0.9 });
}
function realFloor(mesh, kind, w, d, o = {}) {
  if (!REALG() || !mesh) return false;
  const m = pbrMat(kind, w, d, o); if (!m) return false;
  mesh.material = m; mesh.receiveShadow = true; return true;
}

// GPU grass: instanced blades that sway in the wind (bending done in the vertex shader)
const GRASS_MATS = [];
function grassField(parent, cx, cz, w, d, y = 0.0, density = 700) {
  if (!REALG() || MODE === "ps2") return;
  const n = Math.min(26000, Math.round(w * d * density));
  const bg = new THREE.BufferGeometry();
  const P = [], U = [];
  const seg = 3, bw = 0.018, bh = 1;
  for (let i = 0; i <= seg; i++) { const v = i / seg, ww = bw * (1 - v * 0.92); P.push(-ww, v * bh, 0, ww, v * bh, 0); U.push(0, v, 1, v); }
  const I = []; for (let i = 0; i < seg; i++) { const a = i * 2; I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  bg.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); bg.setAttribute("uv", new THREE.Float32BufferAttribute(U, 2)); bg.setIndex(I); bg.computeVertexNormals();
  const m = mat(0xffffff, { r: 0.8 }); m.side = THREE.DoubleSide;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.gT = { value: 0 }; m.userData.sh = sh;
    sh.vertexShader = "uniform float gT;\n" + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
      #ifdef USE_INSTANCING
      float ph = instanceMatrix[3].x * 1.7 + instanceMatrix[3].z * 2.3;
      #else
      float ph = 0.0;
      #endif
      float bend = uv.y * uv.y;
      transformed.x += (sin(gT * 1.6 + ph) * 0.6 + sin(gT * 3.1 + ph * 1.3) * 0.25) * 0.09 * bend;
      transformed.z += cos(gT * 1.2 + ph) * 0.05 * bend;`);
  };
  const im = new THREE.InstancedMesh(bg, m, n); im.castShadow = false; im.receiveShadow = true;
  const M4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const h = 0.07 + R() * 0.09;
    e.set((R() - 0.5) * 0.5, R() * Math.PI, (R() - 0.5) * 0.5); q.setFromEuler(e);
    M4.compose(new THREE.Vector3(cx + (R() - 0.5) * w, y, cz + (R() - 0.5) * d), q, new THREE.Vector3(1, h, 1)); im.setMatrixAt(i, M4);
    c.setHSL(0.24 + R() * 0.07, 0.45 + R() * 0.25, 0.22 + R() * 0.16); im.setColorAt(i, c);
  }
  parent.add(im); GRASS_MATS.push(m);
}
function updateGrass(t) { for (const m of GRASS_MATS) if (m.userData.sh) m.userData.sh.uniforms.gT.value = t; }

// ================================================================== REALISTIC HUMANS
const REAL_HUMANS = () => MODE !== "lego";
const EYES = [0x5a3a22, 0x3a2614, 0x4f7396, 0x5d7a4a, 0x2a1a10, 0x6b4a2a];
function limbGeo(r1, r2, len, seg = 14) {
  const pts = [];
  for (let i = 0; i <= 5; i++) { const a = (i / 5) * Math.PI / 2; pts.push(new THREE.Vector2(Math.sin(a) * r1 + 1e-4, Math.cos(a) * r1)); }
  for (let i = 1; i < 6; i++) { const v = i / 6, r = r1 + (r2 - r1) * v + Math.sin(v * Math.PI) * (r1 * 0.08); pts.push(new THREE.Vector2(r, -v * len)); }
  for (let i = 0; i <= 5; i++) { const a = (i / 5) * Math.PI / 2; pts.push(new THREE.Vector2(Math.cos(a) * r2 + 1e-4, -len - Math.sin(a) * r2)); }
  const g = new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(Math.max(1e-4, p.x), p.y)), seg); return g;
}
function lathe(profile, seg = 28, zs = 1) { const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(1e-4, r), y)), seg); g.scale(1, 1, zs); g.computeVertexNormals(); return g; }
const HW = 0.074, HH = 0.113, HD = 0.094;
function headDeform(x, y, z, s = 1) {
  let sx = 1, sz = 1;
  if (y < 0) { const k = Math.pow(-y, 1.4); sx = 1 - 0.32 * k; sz = 1 - 0.12 * k * (z < 0 ? 1.6 : 0.3); }
  if (z < 0) sz *= 1.06;
  if (z > 0.6) sz *= 1 - (z - 0.6) * 0.12;
  return [x * HW * sx * s, y * HH * s, z * HD * sz * s];
}
function headGeo(s = 1, thetaStart = 0, thetaLen = Math.PI, tilt = 0, phiStart = 0, phiLen = Math.PI * 2, ws = 44, hs = 32) {
  const g = new THREE.SphereGeometry(1, ws, hs, phiStart, phiLen, thetaStart, thetaLen); if (tilt) g.rotateX(tilt);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const [x, y, z] = headDeform(p.getX(i), p.getY(i), p.getZ(i), s); p.setXYZ(i, x, y, z); }
  g.computeVertexNormals(); return g;
}
function skinMat(c) {
  const m = mat(c, { r: 0.5 });
  if (m.isMeshPhysicalMaterial) { m.sheen = 0.7; m.sheenColor = new THREE.Color(0xffa58a); m.sheenRoughness = 0.45; m.clearcoat = 0.06; m.clearcoatRoughness = 0.5; }
  return m;
}
function clothMat(c, kind = "fabric") {
  const m = addNormal(mat(c, { r: 0.88 }), kind, 10, 0.45);
  if (m.isMeshPhysicalMaterial) { m.sheen = 0.5; m.sheenColor = new THREE.Color(c).lerp(new THREE.Color(0xffffff), 0.4); m.sheenRoughness = 0.7; m.clearcoat = 0; }
  return m;
}
function hairMat(c) {
  const m = addNormal(mat(c, { r: 0.5 }), "hair", 6, 0.8);
  if (m.isMeshPhysicalMaterial) { m.sheen = 0.6; m.sheenColor = new THREE.Color(c).lerp(new THREE.Color(0xffe6c8), 0.5); m.sheenRoughness = 0.35; m.clearcoat = 0.15; m.clearcoatRoughness = 0.4; }
  return m;
}
function makeHuman(o) {
  const H = hash(String(o.skin) + o.shirt + o.hair + (o.style || "")), root = new THREE.Group(), body = new THREE.Group(); root.add(body); scene.add(root);
  if (!_blob) _blob = canvasTex(128, 128, (x) => { const g = x.createRadialGradient(64, 64, 4, 64, 64, 62); g.addColorStop(0, "rgba(20,16,12,.6)"); g.addColorStop(1, "rgba(20,16,12,0)"); x.fillStyle = g; x.fillRect(0, 0, 128, 128); });
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 0.6), new THREE.MeshBasicMaterial({ map: _blob, transparent: true, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2; blob.visible = false; scene.add(blob);
  const skin = skinMat(o.skin), headM = skinMat(o.skin), shirt = clothMat(o.shirt), pants = clothMat(o.pants ?? 0x2f3644, "denim");
  const shoe = mat(H % 3 === 0 ? 0xf2f0ea : 0x1d1d22, { r: 0.42, cc: 0.4 }), sole = mat(0xe9e6df, { r: 0.7 }), hairM = hairMat(o.hair);
  const shortSleeve = (H >> 2) % 3 === 0;
  const hipH = 0.86;
  // pelvis + torso
  add(body, lathe([[0, 0.78], [0.1, 0.79], [0.152, 0.84], [0.158, 0.92], [0.15, 0.975], [0, 0.985]], 28, 0.68), pants, 0, 0, 0);
  add(body, lathe([[0, 0.9], [0.15, 0.905], [0.144, 0.98], [0.134, 1.04], [0.146, 1.14], [0.158, 1.24], [0.16, 1.3], [0.145, 1.36], [0.1, 1.4], [0.048, 1.42], [0, 1.425]], 32, 0.6), shirt, 0, 0, 0);
  add(body, new THREE.TorusGeometry(0.152, 0.008, 6, 32), mat(0x2a2522, { r: 0.4, m: 0.2 }), 0, 0.93, 0).scale.set(1, 1, 0.68);
  for (const s of [-1, 1]) { const sh = add(body, sph(0.047, 18, 14), shirt, s * 0.152, 1.345, 0); sh.scale.set(1.05, 0.8, 0.85); }
  add(body, cyl(0.046, 0.05, 0.1, 18), skin, 0, 1.445, 0.0);
  const collar = add(body, new THREE.TorusGeometry(0.052, 0.012, 8, 24), clothMat(new THREE.Color(o.shirt).multiplyScalar(0.85).getHex()), 0, 1.415, 0.004); collar.rotation.x = Math.PI / 2 - 0.25;
  // legs with knees
  const legs = [], knees = [];
  for (const s of [-1, 1]) {
    const p = group(body, s * 0.088, hipH, 0);
    add(p, limbGeo(0.072, 0.05, 0.39), pants, 0, 0, 0);
    const k = group(p, 0, -0.39, 0);
    add(k, limbGeo(0.054, 0.038, 0.37), pants, 0, 0, 0);
    const foot = group(k, 0, -0.4, 0.0);
    const sh = add(foot, sph(1, 20, 14), shoe, 0, 0.012, 0.045); sh.scale.set(0.048, 0.04, 0.12);
    add(foot, box(0.095, 0.018, 0.25, 0.008), sole, 0, -0.022, 0.045);
    legs.push(p); knees.push(k);
  }
  // arms with elbows + hands
  const arms = [], elbows = [];
  for (const s of [-1, 1]) {
    const p = group(body, s * 0.175, 1.335, 0);
    if (shortSleeve) { add(p, limbGeo(0.037, 0.031, 0.3), skin, 0, 0, 0); add(p, limbGeo(0.044, 0.04, 0.13), shirt, 0, 0, 0); }
    else add(p, limbGeo(0.04, 0.033, 0.3), shirt, 0, 0, 0);
    const e = group(p, 0, -0.3, 0);
    add(e, limbGeo(shortSleeve ? 0.03 : 0.034, shortSleeve ? 0.024 : 0.029, 0.25), shortSleeve ? skin : shirt, 0, 0, 0);
    if (!shortSleeve) add(e, cyl(0.025, 0.025, 0.03, 12), skin, 0, -0.25, 0);
    const hand = group(e, 0, -0.29, 0.005);
    const palm = add(hand, sph(1, 14, 10), skin, 0, 0, 0); palm.scale.set(0.026, 0.05, 0.013);
    const th = add(hand, limbGeo(0.009, 0.007, 0.035, 8), skin, -s * 0.02, 0.015, 0.01); th.rotation.z = s * 0.6; th.rotation.x = -0.3;
    arms.push(p); elbows.push(e);
  }
  // head (pivot at the neck)
  const head = group(body, 0, 1.47, 0);
  const face = group(head, 0, 0.088, 0.012); face.scale.setScalar(1.13);
  add(face, headGeo(1), headM, 0, 0, 0);
  for (const s of [-1, 1]) { const ear = add(face, sph(1, 14, 10), headM, s * 0.072, -0.002, -0.008); ear.scale.set(0.011, 0.027, 0.019); ear.rotation.y = s * 0.35; }
  // nose
  const br = add(face, box(0.013, 0.036, 0.016, 0.006), headM, 0, -0.005, 0.09); br.rotation.x = -0.25;
  add(face, sph(0.0115, 14, 10), headM, 0, -0.024, 0.1).scale.set(1, 0.9, 1);
  for (const s of [-1, 1]) add(face, sph(0.0085, 10, 8), headM, s * 0.0105, -0.028, 0.093);
  // eyes: sclera, iris, pupil, catch-light, lids
  const sclera = mat(0xf4f1ec, { r: 0.2, cc: 1 }), iris = mat(EYES[(H >> 4) % EYES.length], { r: 0.3 }), pupil = mat(0x060606, { r: 0.2 });
  for (const s of [-1, 1]) {
    const ex = s * 0.031, ey = 0.008;
    add(face, sph(0.0115, 16, 12), sclera, ex, ey, 0.073, false);
    add(face, new THREE.CircleGeometry(0.0068, 20), iris, ex, ey - 0.0005, 0.0848, false);
    add(face, new THREE.CircleGeometry(0.003, 16), pupil, ex, ey - 0.0005, 0.085, false);
    const lash = add(face, new THREE.TorusGeometry(0.0118, 0.0014, 4, 14, Math.PI), mat(0x1a120e, { r: 0.6 }), ex, ey + 0.001, 0.0752, false); lash.rotation.x = -0.35;
    add(face, new THREE.CircleGeometry(0.0011, 8), mat(0xffffff, { e: 0xffffff, ei: 1 }), ex + 0.002, ey + 0.002, 0.0852, false);
    const lid = add(face, new THREE.SphereGeometry(0.0124, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.4), headM, ex, ey, 0.073, false); lid.rotation.x = 0.2;
    const lo = add(face, new THREE.SphereGeometry(0.0122, 16, 6, 0, Math.PI * 2, Math.PI * 0.72, Math.PI * 0.2), headM, ex, ey, 0.073, false); lo.rotation.x = -0.2;
  }
  const brows = [-1, 1].map((s) => { const b = add(face, box(0.032, 0.0075, 0.008, 0.003), mat(new THREE.Color(o.hair).multiplyScalar(0.7).getHex(), { r: 0.8 }), s * 0.032, 0.033, 0.086, false); b.rotation.z = -s * 0.1; return b; });
  // mouth: lips + opening (the group is scaled for talking / smiling)
  const mouth = group(face, 0, -0.053, 0.086);
  const lipM = mat(new THREE.Color(o.skin).lerp(new THREE.Color(0xa8484c), 0.45).getHex(), { r: 0.4 });
  add(mouth, sph(1, 16, 8), mat(0x2a1212, { r: 0.8 }), 0, 0, -0.002, false).scale.set(0.017, 0.0026, 0.004);
  add(mouth, sph(1, 18, 10), lipM, 0, 0.0042, 0, false).scale.set(0.021, 0.0052, 0.0075);
  add(mouth, sph(1, 18, 10), lipM, 0, -0.0048, 0, false).scale.set(0.019, 0.0064, 0.0085);
  // hair styles
  const st = o.style;
  if (st === "bald") add(face, headGeo(1.03, 1.15, 0.6, 0, Math.PI + 0.25, Math.PI - 0.5), hairM, 0, 0, 0);
  else {
    add(face, headGeo(st === "curly" ? 1.12 : 1.06, 0, st === "long" ? 1.6 : 1.5, -0.62), hairM, 0, 0, 0);
    if (st === "curly") for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2; add(face, sph(0.024, 10, 8), hairM, Math.cos(a) * 0.068, 0.07 + (i % 3) * 0.012, Math.sin(a) * 0.08 - 0.02); }
    if (st === "bun") add(face, sph(0.04, 16, 12), hairM, 0, 0.075, -0.085);
    if (st === "long") { const b = add(face, new THREE.CapsuleGeometry(0.07, 0.17, 6, 16), hairM, 0, -0.1, -0.05); b.scale.set(1.08, 1, 0.55);
      for (const s of [-1, 1]) add(face, new THREE.CapsuleGeometry(0.02, 0.15, 4, 10), hairM, s * 0.064, -0.08, 0.012); }
  }
  if (o.beard) add(face, headGeo(1.035, 1.75, 0.95, 0, 0.15, Math.PI - 0.3), hairM, 0, 0, 0);
  if (o.extra === "glasses") { const gm = mat(0x16161a, { r: 0.3, cc: 1 });
    for (const s of [-1, 1]) { add(face, new THREE.TorusGeometry(0.0165, 0.0022, 6, 24), gm, s * 0.031, 0.008, 0.093, false); add(face, box(0.003, 0.003, 0.09), gm, s * 0.05, 0.012, 0.05, false); }
    add(face, box(0.016, 0.003, 0.003), gm, 0, 0.012, 0.096, false); }
  if (o.extra === "cap") { const cm = clothMat(0xc8372f); add(face, headGeo(1.1, 0, 1.15, -0.25), cm, 0, 0, 0); const v = add(face, box(0.12, 0.008, 0.08, 0.004), cm, 0, 0.055, 0.1); v.rotation.x = 0.18; }
  if (o.extra === "tie") { add(body, box(0.034, 0.3, 0.01, 0.004), mat(0xa52a2a, { r: 0.5 }), 0, 1.24, 0.108); add(body, box(0.04, 0.03, 0.02, 0.006), mat(0xa52a2a), 0, 1.395, 0.06); }
  if (o.extra === "apron") { add(body, box(0.3, 0.55, 0.012, 0.01), clothMat(0xf4f2ec), 0, 1.06, 0.112); for (const s of [-1, 1]) add(body, box(0.02, 0.2, 0.01), clothMat(0xf4f2ec), s * 0.1, 1.33, 0.09); }
  // props
  const phone = group(body, 0, 1.16, 0.3); phone.rotation.x = -0.9;
  add(phone, box(0.075, 0.15, 0.009, 0.01), mat(0x1c1c20, { r: 0.2, m: 0.5, cc: 1 }), 0, 0, 0, false);
  const pscreen = add(phone, new THREE.PlaneGeometry(0.066, 0.138), mat(0x0f2a20, { e: ACC.getHex(), ei: 1.0 }), 0, 0, 0.0055, false);
  const handset = add(elbows[1], box(0.05, 0.18, 0.05, 0.02), mat(0x9c2f2a, { cc: 0.6 }), 0.0, -0.3, 0.04, false);
  const carry = add(body, box(0.38, 0.28, 0.32, 0.02), mat(0xc89b63, { r: 0.85 }), 0, 1.02, 0.34);
  const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ depthWrite: false, depthTest: false })); bubble.renderOrder = 10; root.add(bubble);
  const say = new THREE.Sprite(new THREE.SpriteMaterial({ depthWrite: false, depthTest: false })); say.renderOrder = 11; root.add(say);
  const c = { root, body, legs, knees, arms, elbows, head, headM, skin: new THREE.Color(o.skin), brows, mouth, phone, pscreen, handset, carry, bubble, say, blob, ph: R() * 6,
    real: true, hipH, top: 1.86, mouthY: -0.053, browY: 0.033, fs: 0.32 };
  chars.push(c); return c;
}
// joint angles that make the realistic body read as natural for each pose (shoulder x/y/z, elbow x)
function realPose(c, p, t, moving, seated, o) {
  const A = c.arms, E = c.elbows, K = c.knees;
  E.forEach((e) => e.rotation.set(-0.14, 0, 0)); K.forEach((k) => k.rotation.set(0.04, 0, 0));
  A.forEach((a, i) => { a.rotation.y = 0; a.rotation.z = (i ? 1 : -1) * 0.07; });
  if (moving) {
    const run = p === "run", f = run ? 11 : 7.2, s = Math.sin(t * f + c.ph), a = run ? 0.75 : 0.42;
    c.legs[0].rotation.x = s * a; c.legs[1].rotation.x = -s * a;
    K[0].rotation.x = 0.08 + Math.max(0, Math.sin(t * f + c.ph + 1.2)) * (run ? 1.5 : 0.75);
    K[1].rotation.x = 0.08 + Math.max(0, -Math.sin(t * f + c.ph + 1.2)) * (run ? 1.5 : 0.75);
    A[0].rotation.x = -s * a * 0.8; A[1].rotation.x = s * a * 0.8; E.forEach((e) => (e.rotation.x = run ? -1.3 : -0.3));
    c.body.position.y = Math.abs(Math.cos(t * f + c.ph)) * (run ? 0.05 : 0.022); c.body.rotation.x = run ? 0.16 : 0.03;
  } else if (seated) {
    c.root.position.y = o.seat - c.hipH + 0.09; c.legs.forEach((l, i) => { l.rotation.x = -1.42; l.rotation.z = (i ? 1 : -1) * 0.06; }); K.forEach((k) => (k.rotation.x = 1.42));
  }
  if (p === "celebrate" && !seated) { K[0].rotation.x = -c.legs[0].rotation.x * 2; K[1].rotation.x = -c.legs[1].rotation.x * 2; }
  const sideIn = (i, v) => (A[i].rotation.y = (i ? -1 : 1) * v);
  if (p === "phone") { A.forEach((a, i) => { a.rotation.x = -0.4; a.rotation.z = (i ? -1 : 1) * 0.12; sideIn(i, 0.5); }); E.forEach((e) => (e.rotation.x = -1.5)); c.head.rotation.x = 0.38; }
  if (p === "call") { A[1].rotation.set(-0.5, 0, 0.42); E[1].rotation.x = -2.5; c.head.rotation.z = -0.12; }
  if (p === "type") { A.forEach((a, i) => { a.rotation.x = -0.5; a.rotation.z = (i ? -1 : 1) * 0.1; sideIn(i, 0.25); }); E.forEach((e, i) => (e.rotation.x = -1.05 + Math.sin(t * 22 + i * 1.7) * 0.06)); c.head.rotation.x = 0.22; }
  if (p === "work") { A[1].rotation.x = -0.55 + Math.sin(t * (o.fast ? 16 : 8)) * 0.25; A[0].rotation.x = -0.4; E[1].rotation.x = -0.95; E[0].rotation.x = -0.9; sideIn(0, 0.3); sideIn(1, 0.3); }
  if (p === "talk") { A[1].rotation.set(-0.3 + Math.sin(t * 5) * 0.15, -0.3, 0.22); E[1].rotation.x = -1.25 + Math.sin(t * 5) * 0.3; A[0].rotation.x = -0.12; E[0].rotation.x = -0.45 + Math.sin(t * 4 + 1) * 0.15; }
  if (p === "wave") { A[1].rotation.set(0, 0, 2.2); E[1].rotation.set(0, 0, 0.35 + Math.sin(t * 10) * 0.45); }
  if (p === "point") { A[1].rotation.set(-1.45, 0, 0.15); E[1].rotation.x = -0.05; }
  if (p === "carry") { A.forEach((a, i) => { a.rotation.x = -0.75; a.rotation.z = (i ? -1 : 1) * 0.08; }); E.forEach((e) => (e.rotation.x = -0.75)); }
  if (p === "celebrate" && seated) { A.forEach((a, i) => a.rotation.set(-0.9, 0, (i ? 1 : -1) * 0.25)); E.forEach((e) => (e.rotation.x = -1.6 + Math.sin(t * 7) * 0.12)); }
  else if (p === "celebrate") { A.forEach((a, i) => (a.rotation.z = (i ? 1 : -1) * (2.6 - Math.sin(t * 7) * 0.2))); E.forEach((e) => (e.rotation.x = -0.2)); }
  if (p === "facepalm") { A[1].rotation.set(-0.95, -0.2, 0.35); E[1].rotation.x = -2.25; c.head.rotation.x = 0.3; }
  if (p === "shrug") { const k = Math.abs(Math.sin(t * 2.5)); A.forEach((a, i) => { a.rotation.set(-0.15, 0, (i ? 1 : -1) * (0.35 + k * 0.15)); }); E.forEach((e, i) => e.rotation.set(-1.35, 0, (i ? 1 : -1) * 0.5)); c.head.rotation.z = 0.12; }
  if (p === "panic") { A.forEach((a, i) => (a.rotation.z = (i ? 1 : -1) * (2.3 + Math.sin(t * 18 + i) * 0.3))); E.forEach((e) => (e.rotation.x = -0.7)); }
}

// ------------------------------------------------------------------ setup
async function setup(job) {
  J = job; W = job.width; H = job.height; R = rng(job.seed || 1);
  MODE = LOOK_MODE[job.look] || "std"; GRAD3 = gradTex([90, 175, 255]); GRAD2 = gradTex([150, 255]);
  ACC = new THREE.Color(job.palette.accent); ACC_D = ACC.clone().lerp(new THREE.Color(0x0b1a14), 0.55);
  await document.fonts.load("800 64px Inter"); await document.fonts.load("600 32px Inter");
  MODE = LOOK_MODE[job.look] || MODE; await loadRealTextures();
  const sc = job.render_scale || 0.6667;
  const RW = Math.round((W * sc) / 2) * 2, RH = Math.round((H * sc) / 2) * 2;
  const canvas = $("gl"); canvas.width = RW; canvas.height = RH;
  renderer = new THREE.WebGLRenderer({ canvas, antialias: MODE !== "ps2", preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(RW, RH, false);
  renderer.toneMapping = MODE === "flat" ? THREE.NoToneMapping : THREE.NeutralToneMapping; renderer.toneMappingExposure = MODE === "cgi" ? 0.92 : 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = MODE !== "flat"; renderer.shadowMap.type = THREE.PCFShadowMap;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(38, W / H, 0.1, 300);
  if (MODE !== "flat") { const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = MODE === "cgi" ? 0.18 : MODE === "std" ? 0.16 : 0.22; }
  if (MODE === "cgi") {
    composer = new EffectComposer(renderer); composer.setPixelRatio(1); composer.setSize(RW, RH);
    composer.addPass(new RenderPass(scene, camera));
    bokeh = new BokehPass(scene, camera, { focus: 7.0, aperture: 0.0006, maxblur: 0.004 }); composer.addPass(bokeh);
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(RW, RH), 0.1, 0.35, 0.97));
    composer.addPass(new OutputPass());
  }
  const S = job.story;
  const used = new Set(S.shots.map((x) => x.set));
  buildSky();
  if (TOWN.some((n) => used.has(n))) {
    buildStreet(); buildShop(S); buildHome(); buildOffice(S); buildWarehouse(S); buildPark();
    buildNeighbours(); buildStreetLife(); if (MODE === "lego") buildStuds();
  }
  if (used.has("stage")) buildStage();
  for (const [k, fn] of Object.entries(PLACE_BUILDERS)) if (used.has(k)) fn(S);
  if (!Object.keys(SETS).length) { buildStreet(); buildShop(S); }
  buildFX(); buildWeather(); buildDust(); buildCast(S);
  buildFXPost(RW, RH);
  if (MODE === "ps2") scene.fog = new THREE.Fog(0xc8d8e8, 14, 48);
  return { total: S.total, shots: S.shots };
}

// ------------------------------------------------------------------ sky + street
function buildSky() {
  skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x6fb8ec) }, bottom: { value: new THREE.Color(0xeaf5fb) } },
    vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }",
    fragmentShader: "uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float h = clamp(vP.y*1.6+.1,0.,1.); gl_FragColor = vec4(mix(bottom, top, h), 1.); }",
  });
  FX.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(150, 32, 16), skyMat); scene.add(FX.skyMesh);
  scene.fog = new THREE.Fog(0xe3f0f8, 26, 90);
  hemi = new THREE.HemisphereLight(0xe6f3ff, 0xdacbb2, 1.35); scene.add(hemi);
  sun = new THREE.DirectionalLight(0xfff1dc, 2.3); sun.castShadow = true;
  sun.shadow.mapSize.set(MODE === "cgi" || MODE === "lego" ? 2048 : MODE === "ps2" ? 512 : 1536, MODE === "cgi" || MODE === "lego" ? 2048 : MODE === "ps2" ? 512 : 1536); sun.shadow.radius = MODE === "cgi" ? 4 : 2; const s = sun.shadow.camera; s.left = -6; s.right = 6; s.top = 6; s.bottom = -4; s.near = 1; s.far = 40;
  sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.025; scene.add(sun, sun.target);
  const cm = mat(0xffffff, { r: 1, e: 0xffffff, ei: 0.25 });
  for (let i = 0; i < 14; i++) {
    const g = new THREE.Group(); const n = 4 + Math.floor(R() * 3);
    for (let k = 0; k < n; k++) { const m = add(g, sph(0.6 + R() * 0.5, 16, 12), cm, k * 0.75 - n * 0.37, (k % 2) * 0.25, R() * 0.3, false); m.scale.y = 0.75; }
    g.userData.base = new THREE.Vector3(-26 + R() * 64, 6.5 + R() * 4, -10 - R() * 14); g.userData.sp = 0.08 + R() * 0.12;
    scene.add(g); clouds.push(g);
  }
  night.moon = add(scene, sph(0.9, 24, 16), mat(0xfff6d8, { e: 0xfff1c8, ei: 1.2 }), 9, 11, -30, false); night.moon.visible = false;
  const n = 300, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { pos[i * 3] = -50 + R() * 110; pos[i * 3 + 1] = 6 + R() * 26; pos[i * 3 + 2] = -45 - R() * 10; }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  night.stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.16, color: 0xffffff, fog: false })); night.stars.visible = false; scene.add(night.stars);
}

function buildStreet() {
  const base = add(scene, new THREE.PlaneGeometry(260, 260), mat(0xe6e0d3), 0, -0.03, 0, false); base.rotation.x = -Math.PI / 2; realFloor(base, "pavers", 260, 260);
  const tiles = canvasTex(256, 64, (x, w, h) => { x.fillStyle = "#ebe7de"; x.fillRect(0, 0, w, h); x.strokeStyle = "rgba(0,0,0,.07)"; x.lineWidth = 2;
    for (let i = 0; i <= w; i += 64) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, h); x.stroke(); } });
  tiles.wrapS = THREE.RepeatWrapping; tiles.repeat.set(60, 1);
  const walk = add(scene, new THREE.BoxGeometry(120, WALK, 1.05), mat(0xffffff, { map: tiles }), 8, WALK / 2, 0.5, false); realFloor(walk, "pavers", 120, 1.05);
  add(scene, new THREE.BoxGeometry(120, 0.12, 0.1), mat(0xd3cdc1), 8, 0.06, 1.05, false);
  const road = add(scene, new THREE.PlaneGeometry(120, 14), mat(0x3e424b, { r: 0.95 }), 8, 0.004, 8.1, false); road.rotation.x = -Math.PI / 2; realFloor(road, "asphalt", 120, 14);
  reflectFloor(road, 8, 0.004, 8.1, 120, 14, 0.16, true);
  const dm = mat(0xf3e7b4);
  for (let x = -50; x < 66; x += 1.4) add(scene, new THREE.BoxGeometry(0.7, 0.006, 0.09), dm, x, 0.008, 3.4, false);
}

let _brick = null;
function brickTex() {
  if (_brick) return _brick;
  _brick = canvasTex(256, 256, (x) => { x.fillStyle = "#ffffff"; x.fillRect(0, 0, 256, 256); x.strokeStyle = "rgba(0,0,0,.16)"; x.lineWidth = 3;
    for (let r = 0; r < 8; r++) { x.beginPath(); x.moveTo(0, r * 32); x.lineTo(256, r * 32); x.stroke();
      for (let k = 0; k < 4; k++) { const xx = k * 64 + (r % 2) * 32; x.beginPath(); x.moveTo(xx, r * 32); x.lineTo(xx, r * 32 + 32); x.stroke(); } } });
  _brick.wrapS = _brick.wrapT = THREE.RepeatWrapping; _brick.repeat.set(4, 4); return _brick;
}
function cutaway(x0, w, d, h, wallC, floorTex, kind) {
  const g = group(scene, x0);
  const wall = MODE === "lego" ? mat(wallC, { map: brickTex() }) : mat(wallC);
  add(g, box(w + 0.3, FLOOR, d + 0.2, 0.01), mat(0xd9d2c4), 0, FLOOR / 2, -d / 2 + 0.05);
  const fl = add(g, new THREE.PlaneGeometry(w - 0.1, d), addNormal(mat(0xffffff, { map: floorTex, r: 0.5 }), "tiles", 6, 0.5), 0, FLOOR + 0.002, -d / 2, false); fl.rotation.x = -Math.PI / 2;
  addNormal(wall, MODE === "lego" ? "brick" : "plaster", 3, 0.5);
  add(g, new THREE.BoxGeometry(w, h, 0.15), wall, 0, FLOOR + h / 2, -d - 0.02);
  for (const s of [-1, 1]) add(g, new THREE.BoxGeometry(0.16, h + 0.02, d + 0.1), wall, s * (w / 2), FLOOR + h / 2, -d / 2 + 0.03);
  add(g, new THREE.BoxGeometry(w + 0.34, 0.2, d + 0.4), mat(0xf7f1e6), 0, FLOOR + h + 0.1, -d / 2 + 0.06);
  g.userData.floor = fl; g.userData.dims = [w, d, h];
  const rk = kind && realFloor(fl, kind, w - 0.1, d);
  if (!rk || GLOSSY[kind]) reflectFloor(fl, x0, FLOOR + 0.002, -d / 2, w - 0.1, d, rk ? GLOSSY[kind] : 0.14);
  for (const lx of [-w / 4, w / 4]) lightShaft(g, lx, FLOOR + h, -d / 2, h, 0.9, 0xfff0d2, 0.035);
  return g;
}
function facade(g, w, h, signText, signCol, awningCol) {
  add(g, box(w + 0.34, 0.62, 0.22, 0.03), mat(0xf7f1e6), 0, FLOOR + h - 0.2, 0.06);
  add(g, box(w + 0.36, 0.08, 0.24, 0.01), mat(awningCol.getHex()), 0, FLOOR + h - 0.48, 0.07);
  for (const s of [-1, 1]) add(g, box(0.24, h, 0.26, 0.03), mat(0xf7f1e6), s * (w / 2 + 0.04), FLOOR + h / 2, 0.02);
  if (signText) {
    const tex = canvasTex(1024, 256, (x, W2, H2) => {
      x.fillStyle = hex(signCol); rr(x, 0, 0, W2, H2, 40); x.fill();
      x.strokeStyle = "#e3c26a"; x.lineWidth = 12; rr(x, 14, 14, W2 - 28, H2 - 28, 30); x.stroke();
      x.fillStyle = "#ffe9a8"; for (let i = 0; i < 22; i++) { x.beginPath(); x.arc(46 + i * 44, 34, 6, 0, 7); x.fill(); x.beginPath(); x.arc(46 + i * 44, H2 - 34, 6, 0, 7); x.fill(); }
      let fs = 132; x.font = `800 ${fs}px Inter`; const name = String(signText).toUpperCase().slice(0, 18);
      while (x.measureText(name).width > W2 - 120 && fs > 50) { fs -= 6; x.font = `800 ${fs}px Inter`; }
      x.fillStyle = "#fff6dc"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText(name, W2 / 2, H2 / 2 + 6);
    });
    const sg = group(g, 0, FLOOR + h + 0.5, 0.2);
    add(sg, box(2.7, 0.68, 0.14, 0.05), mat(signCol.getHex()), 0, 0, 0);
    add(sg, new THREE.PlaneGeometry(2.62, 0.65), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.18 }), 0, 0, 0.075, false);
    for (const s of [-1, 1]) add(sg, cyl(0.02, 0.02, 0.5, 8), mat(0x444444, { m: 0.6 }), s * 1.0, -0.4, -0.05);
  }
  const aw = canvasTex(512, 64, (x) => { for (let i = 0; i < 16; i++) { x.fillStyle = i % 2 ? "#ffffff" : hex(awningCol); x.fillRect(i * 32, 0, 32, 64); } });
  const a = add(g, new THREE.PlaneGeometry(w + 0.2, 0.42), mat(0xffffff, { map: aw, ds: true }), 0, FLOOR + h - 0.56, 0.3, true); a.rotation.x = -1.2;
}
function clock(g, x, y, z, setName) {
  const c = group(g, x, y, z);
  add(c, cyl(0.24, 0.24, 0.06, 32), mat(0x2c2c30), 0, 0, 0).rotation.x = Math.PI / 2;
  add(c, cyl(0.205, 0.205, 0.07, 32), mat(0xffffff), 0, 0, 0.01).rotation.x = Math.PI / 2;
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; add(c, new THREE.BoxGeometry(0.012, 0.035, 0.01), mat(0x222222), Math.sin(a) * 0.17, Math.cos(a) * 0.17, 0.05, false).rotation.z = -a; }
  const hands = [];
  for (const [len, wd] of [[0.15, 0.022], [0.11, 0.03]]) { const p = group(c, 0, 0, 0.06); add(p, new THREE.BoxGeometry(wd, len, 0.01), mat(0x16161a), 0, len / 2 - 0.02, 0, false); hands.push(p); }
  SETS[setName].clock = hands;
}
function plant(g, x, y, z, s = 1) {
  const p = group(g, x, y, z); p.scale.setScalar(s);
  add(p, cyl(0.15, 0.11, 0.3, 20), mat(0xc96f45, { r: 0.8 }), 0, 0.15, 0);
  const lm = mat(0x4f9d57, { r: 0.7 });
  for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; const l = add(p, sph(0.12, 12, 8), lm, Math.cos(a) * 0.1, 0.42 + (i % 3) * 0.12, Math.sin(a) * 0.1); l.scale.set(0.7, 1.4, 0.5); l.rotation.z = Math.cos(a) * 0.5; l.rotation.x = Math.sin(a) * 0.5; }
  return p;
}
function sofa(color, len) {
  const g = new THREE.Group(); const m = addNormal(mat(color, { r: 0.85 }), "fabric", 6, 0.35);
  contactShadow(g, 0, 0.02, len + 0.5, 0.95, 0.008, 0.55);
  add(g, box(len, 0.24, 0.55, 0.06), m, 0, 0.28, 0);
  add(g, box(len, 0.55, 0.16, 0.07), m, 0, 0.5, -0.22);
  for (const s of [-1, 1]) add(g, box(0.16, 0.38, 0.58, 0.06), m, s * (len / 2 - 0.02), 0.36, 0);
  const n = Math.max(2, Math.round(len / 0.5));
  for (let i = 0; i < n; i++) add(g, box(len / n - 0.04, 0.08, 0.46, 0.04), mat(new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.12).getHex(), { r: 0.9 }), -len / 2 + (i + 0.5) * (len / n), 0.43, 0.03);
  for (const s of [-1, 1]) add(g, cyl(0.03, 0.03, 0.16, 8), mat(0x3a2a1e), s * (len / 2 - 0.12), 0.08, 0.15);
  return g;
}
function chair(g, x, z, ry = 0, col = 0x2b3532) {
  const c = group(g, x, FLOOR, z); c.rotation.y = ry; contactShadow(c, 0, 0, 0.7, 0.7, 0.008, 0.45);
  add(c, cyl(0.2, 0.24, 0.04, 20), mat(0x444448, { m: 0.6, r: 0.4 }), 0, 0.02, 0); add(c, cyl(0.035, 0.035, 0.3, 10), mat(0x777777, { m: 0.7 }), 0, 0.2, 0);
  add(c, box(0.46, 0.1, 0.44, 0.04), mat(col), 0, 0.4, 0); add(c, box(0.46, 0.5, 0.08, 0.04), mat(col), 0, 0.7, -0.2);
  return c;
}
function desk(g, x, z, w = 1.1) {
  const d = group(g, x, FLOOR, z); contactShadow(d, 0, 0, w + 0.3, 0.9, 0.008, 0.4);
  add(d, box(w, 0.05, 0.6, 0.01), addNormal(mat(0xd8b88c, { r: 0.42 }), "wood", 2, 0.4), 0, 0.74, 0);
  for (const s of [-1, 1]) add(d, box(0.05, 0.72, 0.56, 0.01), mat(0xbfa07a), s * (w / 2 - 0.04), 0.36, 0);
  add(d, box(w - 0.1, 0.4, 0.03, 0.01), mat(0xcfae84), 0, 0.5, 0.27);
  return d;
}
function laptop(g, x, y, z) { // lid faces the camera, screen faces the person behind the desk
  const l = group(g, x, y, z);
  add(l, box(0.42, 0.02, 0.3, 0.01), mat(0xb8bcc4, { m: 0.6, r: 0.35 }), 0, 0.01, 0);
  const lid = add(l, box(0.42, 0.28, 0.015, 0.01), mat(0xc8ccd2, { m: 0.6, r: 0.35 }), 0, 0.15, 0.14); lid.rotation.x = 0.25;
  add(l, sph(0.03, 12, 8), mat(0xffffff, { e: 0xffffff, ei: 0.6 }), 0, 0.16, 0.155, false).scale.z = 0.2;
  return l;
}
function crt(g, x, y, z) {
  const c = group(g, x, y, z);
  add(c, box(0.42, 0.36, 0.4, 0.04), mat(0xe2dccb), 0, 0.2, 0);
  add(c, box(0.3, 0.06, 0.25, 0.02), mat(0xd6cfbb), 0, 0.01, 0);
  add(c, box(0.46, 0.03, 0.16, 0.01), mat(0xe2dccb), 0, 0.02, 0.32);
  return c;
}
function papers(g, x, y, z, n = 5) {
  const p = group(g, x, y, z);
  for (let i = 0; i < n; i++) { const s = add(p, new THREE.BoxGeometry(0.26, 0.012, 0.34), mat(i % 3 ? 0xfafaf5 : 0xf1ead2), Math.sin(i) * 0.02, i * 0.014, Math.cos(i * 2) * 0.02, false); s.rotation.y = Math.sin(i * 3) * 0.15; }
  return p;
}
function landline(g, x, y, z) {
  const p = group(g, x, y, z);
  add(p, box(0.2, 0.08, 0.16, 0.03), mat(0x9c2f2a), 0, 0.04, 0);
  add(p, box(0.24, 0.05, 0.06, 0.025), mat(0x8a2925), 0, 0.1, 0);
  add(p, cyl(0.05, 0.05, 0.012, 16), mat(0xf2ead8), 0, 0.085, 0.045).rotation.x = 0.4;
  return p;
}
function cabinet(g, x, z) {
  const c = group(g, x, FLOOR, z);
  add(c, box(0.45, 1.2, 0.5, 0.02), mat(0x8d949c, { m: 0.5, r: 0.45 }), 0, 0.6, 0);
  for (let i = 0; i < 3; i++) { add(c, box(0.38, 0.32, 0.02, 0.01), mat(0x9aa1a9, { m: 0.5, r: 0.4 }), 0, 0.25 + i * 0.38, 0.26); add(c, box(0.1, 0.02, 0.03, 0.005), mat(0x333333), 0, 0.33 + i * 0.38, 0.28); }
  return c;
}
function slot(set, name, x, z, o = {}) { set.slots[name] = { x: set.x + x, z, ry: o.ry ?? 0, seat: o.seat, desk: o.desk ? { x: set.x + o.desk[0], y: o.desk[1], z: o.desk[2] } : null }; }
function newSet(name, x, o) {
  const s = { name, x, slots: {}, crowd: [], ...o };
  s.groups = { now: group(scene, 0), past: group(scene, 0) };
  ERA.now.push(s.groups.now); ERA.past.push(s.groups.past); SETS[name] = s; return s;
}

// ------------------------------------------------------------------ SHOP (business varies)
const BUSINESS = {
  salon: { station: "chair", title: "PRICES" }, clinic: { station: "chair", title: "SERVICES" }, restaurant: { station: "table", title: "MENU" },
  cafe: { station: "counter", title: "MENU" }, store: { station: "counter", title: "TODAY" }, gym: { station: "counter", title: "PLANS" },
  bakery: { station: "counter", title: "FRESH" }, agency: { station: "counter", title: "SERVICES" },
};
function buildShop(S) {
  const X = 0, w = 4.2, d = 2.45, h = 2.6;
  const checker = canvasTex(256, 256, (x) => { for (let i = 0; i < 8; i++) for (let k = 0; k < 8; k++) { x.fillStyle = (i + k) % 2 ? "#2b2d33" : "#f4f1ea"; x.fillRect(i * 32, k * 32, 32, 32); } });
  checker.wrapS = checker.wrapT = THREE.RepeatWrapping; checker.repeat.set(4.5, 2.6);
  const set = newSet("shop", X, { cams: { wide: { p: [X, 2.2, 13.2], l: [X, 1.9, 0] }, medium: { p: [X, 1.5, 8.3], l: [X, 1.4, -1.0] } }, door: [X + 1.6, -0.15], outside: [X + 3.3, 0.4] });
  const g = cutaway(X, w, d, h, 0xf6efe2, checker, "checker");
  const biz = BUSINESS[S.business] || BUSINESS.salon;
  add(g, box(w - 0.18, 0.82, 0.05, 0.01), mat(ACC_D.getHex(), { r: 0.55 }), 0, FLOOR + 0.41, -d + 0.08);
  add(g, box(w - 0.18, 0.05, 0.07, 0.01), mat(0xd9b45f, { r: 0.4, m: 0.3 }), 0, FLOOR + 0.84, -d + 0.08);
  facade(g, w, h, S.business_name || "Shop", ACC_D, ACC);
  clock(g, -0.15, FLOOR + 1.95, -d + 0.1, "shop");
  const board = canvasTex(400, 460, (x, w2, h2) => {
    x.fillStyle = "#26302c"; rr(x, 0, 0, w2, h2, 22); x.fill(); x.strokeStyle = "#7a5a3a"; x.lineWidth = 18; rr(x, 9, 9, w2 - 18, h2 - 18, 18); x.stroke();
    x.fillStyle = "#f6e7b8"; x.font = "800 54px Inter"; x.textAlign = "center"; x.fillText(biz.title, w2 / 2, 92);
    x.font = "600 36px Inter"; const sv = (S.services && S.services.length ? S.services : [["Basic", "$15"], ["Plus", "$25"], ["Full", "$40"]]).slice(0, 4);
    sv.forEach(([n, p], i) => { x.textAlign = "left"; x.fillStyle = "#fff"; x.fillText(String(n).slice(0, 11), 44, 170 + i * 70); x.textAlign = "right"; x.fillStyle = "#f6e7b8"; x.fillText(String(p).slice(0, 5), w2 - 44, 170 + i * 70); });
  });
  add(g, new THREE.PlaneGeometry(0.62, 0.72), mat(0xffffff, { map: board, r: 0.9 }), -1.05, FLOOR + 1.75, -d + 0.1, false);
  for (const x of [-1.0, 0.95]) {
    const lp = group(g, x, FLOOR + h, -1.0);
    add(lp, cyl(0.008, 0.008, 0.45, 6), mat(0x333333), 0, -0.22, 0, false);
    add(lp, new THREE.ConeGeometry(0.17, 0.16, 24, 1, true), mat(ACC_D.getHex(), { r: 0.5, ds: true }), 0, -0.5, 0, false);
    add(lp, sph(0.06, 12, 8), mat(0xfff3d0, { e: 0xffe2a8, ei: 2 }), 0, -0.55, 0, false);
    const pl = new THREE.PointLight(0xffdca8, 0.9, 4, 1.6); pl.position.set(X + x, FLOOR + h - 0.6, -1.0); scene.add(pl); night.lights.push(pl);
  }
  plant(g, -1.85, FLOOR, -d + 0.35, 1.0); plant(g, 1.85, FLOOR, -0.55, 0.85);
  const couch = sofa(ACC_D.clone().lerp(ACC, 0.35).getHex(), 1.65); couch.position.set(-1.12, FLOOR, -d + 0.42); g.add(couch);
  const seatY = FLOOR + 0.47;
  [[-1.67, -1.95], [-1.29, -1.95], [-0.92, -1.95], [-0.55, -1.95]].forEach(([x, z], i) => slot(set, `couch${i + 1}`, x, z, { seat: seatY }));
  slot(set, "queue1", -1.45, -0.95); slot(set, "queue2", -0.85, -0.85); slot(set, "center", 0.0, -0.6); slot(set, "door", 1.6, -0.2, { ry: -0.5 });
  set.crowd = ["couch1", "couch2", "couch3", "couch4", "queue1", "queue2"];
  if (biz.station === "chair") {
    const st = group(g, 0.95, FLOOR, -1.45);
    add(st, cyl(0.22, 0.26, 0.05, 24), mat(0xdcdcdc, { m: 0.8, r: 0.3 }), 0, 0.03, 0); add(st, cyl(0.05, 0.05, 0.3, 12), mat(0xdcdcdc, { m: 0.8, r: 0.3 }), 0, 0.2, 0);
    add(st, box(0.56, 0.14, 0.5, 0.05), mat(0x2b3532, { r: 0.6 }), 0, 0.42, 0); add(st, box(0.56, 0.62, 0.12, 0.05), mat(0x2b3532, { r: 0.6 }), 0, 0.78, -0.22);
    if (S.business === "clinic") {
      const cr = group(g, 0.95, FLOOR + 1.55, -d + 0.1); add(cr, box(0.5, 0.5, 0.04, 0.05), mat(0xffffff), 0, 0, 0);
      add(cr, box(0.12, 0.36, 0.05, 0.01), mat(ACC.getHex()), 0, 0, 0.01); add(cr, box(0.36, 0.12, 0.05, 0.01), mat(ACC.getHex()), 0, 0, 0.01);
    } else {
      const mir = group(g, 0.95, FLOOR + 1.45, -d + 0.1);
      add(mir, new THREE.TorusGeometry(0.4, 0.045, 12, 40), mat(0xd9b45f, { m: 0.6, r: 0.35 }), 0, 0, 0);
      add(mir, new THREE.CircleGeometry(0.4, 40), mat(0xcfe9f2, { m: 0.2, r: 0.15 }), 0, 0, -0.01, false);
    }
    slot(set, "service", 0.95, -1.45, { seat: FLOOR + 0.49 }); slot(set, "staff", 1.52, -1.05, { ry: -0.55 });
  } else if (biz.station === "table") {
    const t = group(g, 1.25, FLOOR, -1.4);
    add(t, cyl(0.38, 0.38, 0.04, 28), mat(0xf7f1e6), 0, 0.72, 0); add(t, cyl(0.04, 0.06, 0.7, 12), mat(0x3a2a1e), 0, 0.36, 0);
    add(t, cyl(0.12, 0.12, 0.015, 24), mat(0xffffff), -0.12, 0.75, 0.08);
    chair(g, 0.72, -1.4, Math.PI / 2, 0x8a5a3b);
    slot(set, "service", 0.74, -1.4, { ry: Math.PI / 2, seat: FLOOR + 0.49 }); slot(set, "staff", 1.55, -0.85, { ry: -0.6 });
  } else {
    const c = group(g, 1.0, FLOOR, -1.25);
    add(c, box(1.4, 0.86, 0.5, 0.03), mat(ACC_D.clone().lerp(ACC, 0.2).getHex(), { r: 0.6 }), 0, 0.43, 0);
    add(c, box(1.48, 0.05, 0.58, 0.02), mat(0xc9975f, { r: 0.5 }), 0, 0.88, 0);
    if (S.business === "cafe" || S.business === "bakery") {
      add(c, box(0.36, 0.34, 0.3, 0.03), mat(0xd8d8d8, { m: 0.7, r: 0.3 }), 0.35, 1.08, -0.05);
      add(c, sph(0.12, 16, 10), mat(0xe8c39a), -0.48, 0.98, -0.05).scale.y = 0.6;
      add(c, sph(0.1, 16, 10), mat(0xd99a5a), -0.25, 0.97, 0.05).scale.y = 0.55;
    } else {
      const sh = group(g, -0.1, FLOOR, -d + 0.2);
      for (let r = 0; r < 3; r++) { add(sh, box(0.9, 0.03, 0.26, 0.01), mat(0xc9975f), 0, 1.05 + r * 0.32, 0);
        for (let k = 0; k < 4; k++) add(sh, box(0.16, 0.2, 0.16, 0.02), mat([0xe0483f, 0x3d7fe0, 0xf2c240, 0x3fb07a][(k + r) % 4]), -0.32 + k * 0.21, 1.17 + r * 0.32, 0); }
    }
    const tab = group(set.groups.now, X + 1.4, FLOOR + 0.9, -1.2); add(tab, box(0.26, 0.18, 0.02, 0.01), mat(0x1c1c20), 0, 0.09, 0).rotation.x = -0.4;
    const reg = group(set.groups.past, X + 1.4, FLOOR + 0.9, -1.25); add(reg, box(0.36, 0.22, 0.3, 0.03), mat(0x8c7b5c, { m: 0.4, r: 0.4 }), 0, 0.11, 0); add(reg, box(0.3, 0.12, 0.1, 0.02), mat(0x6e5f45), 0, 0.27, -0.08);
    slot(set, "service", 0.95, -0.62, { ry: Math.PI }); slot(set, "staff", 1.0, -1.75, { desk: [1.0, FLOOR + 0.9, -1.25] });
  }
  if (!set.slots.staff.desk) set.slots.staff.desk = { x: X + 1.75, y: FLOOR + 1.22, z: -d + 0.2 };
  add(g, box(0.36, 0.04, 0.22, 0.01), mat(0xd9b45f, { r: 0.5 }), 1.75, FLOOR + 1.2, -d + 0.2);
  const ph = group(set.groups.now, X + 1.75, FLOOR + 1.36, -d + 0.22); add(ph, box(0.13, 0.24, 0.02, 0.015), mat(0x1c1c20, { r: 0.3 }), 0, 0, 0);
  add(ph, new THREE.PlaneGeometry(0.11, 0.21), mat(0x111111, { e: ACC.getHex(), ei: 0.6 }), 0, 0, 0.012, false); ph.rotation.x = -0.25;
  landline(set.groups.past, X + 1.75, FLOOR + 1.22, -d + 0.22);
  papers(set.groups.past, X - 0.3, FLOOR, -d + 0.3, 3);
}

// ------------------------------------------------------------------ HOME
function buildHome() {
  const X = 7.6, w = 3.6, d = 2.3, h = 2.4;
  const wood = canvasTex(256, 256, (x) => { for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? "#c8955f" : "#d4a36d"; x.fillRect(0, i * 32, 256, 32); x.fillStyle = "rgba(0,0,0,.06)"; x.fillRect(0, i * 32, 256, 2); } });
  wood.wrapS = wood.wrapT = THREE.RepeatWrapping; wood.repeat.set(2, 2);
  const set = newSet("home", X, { cams: { wide: { p: [X, 2.2, 13.2], l: [X, 1.9, 0] }, medium: { p: [X, 1.5, 7.2], l: [X, 1.3, -0.9] } }, door: [X + 1.2, -0.2], outside: [X, 0.45] });
  const g = cutaway(X, w, d, h, 0xf6dcc2, wood, "wood");
  const sh = new THREE.Shape(); sh.moveTo(-w / 2 - 0.35, 0); sh.lineTo(0, 1.05); sh.lineTo(w / 2 + 0.35, 0); sh.lineTo(-w / 2 - 0.35, 0);
  add(g, new THREE.ExtrudeGeometry(sh, { depth: d + 0.5, bevelEnabled: false }), mat(0xc8473d, { r: 0.7 }), 0, FLOOR + h + 0.2, -d - 0.25);
  add(g, box(0.3, 0.6, 0.3, 0.02), mat(0xb03b33), 1.0, FLOOR + h + 0.9, -d / 2);
  add(g, new THREE.ShapeGeometry(sh), mat(0xf6e8d6), 0, FLOOR + h + 0.2, 0.26, false).scale.set(0.86, 0.8, 1);
  const sky = canvasTex(128, 128, (x) => { const gr = x.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, "#7cc2ee"); gr.addColorStop(1, "#dff1fb"); x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
    x.fillStyle = "#fff"; x.beginPath(); x.arc(40, 50, 14, 0, 7); x.arc(58, 46, 18, 0, 7); x.arc(76, 52, 13, 0, 7); x.fill(); });
  add(g, box(1.1, 0.85, 0.06, 0.02), mat(0xffffff), -0.85, FLOOR + 1.55, -d + 0.07);
  add(g, new THREE.PlaneGeometry(0.96, 0.72), mat(0xffffff, { map: sky, e: 0xffffff, ei: 0.25 }), -0.85, FLOOR + 1.55, -d + 0.11, false);
  for (const s of [-1, 1]) add(g, box(0.22, 1.0, 0.05, 0.03), mat(0xd04a3c, { r: 0.9 }), -0.85 + s * 0.62, FLOOR + 1.5, -d + 0.14);
  add(g, box(0.5, 0.38, 0.04, 0.02), mat(0xc9975f), 0.9, FLOOR + 1.65, -d + 0.08);
  add(g, new THREE.PlaneGeometry(0.42, 0.3), mat(0x9fd3a6), 0.9, FLOOR + 1.65, -d + 0.105, false);
  const couch = sofa(0x3f66c4, 1.75); couch.position.set(0, FLOOR, -d + 0.42); g.add(couch);
  const rug = add(g, new THREE.CircleGeometry(1, 40), mat(0xe9c46a, { r: 1 }), 0, FLOOR + 0.006, -0.95, false); rug.rotation.x = -Math.PI / 2; rug.scale.set(1.3, 0.55, 1);
  add(g, cyl(0.02, 0.02, 1.2, 8), mat(0x333333), 1.35, FLOOR + 0.6, -d + 0.35); add(g, cyl(0.04, 0.16, 0.12, 16), mat(0x333333), 1.35, FLOOR + 0.03, -d + 0.35);
  add(g, new THREE.ConeGeometry(0.22, 0.26, 24, 1, true), mat(0xf6e3b4, { e: 0xffe3a0, ei: 0.4, ds: true }), 1.35, FLOOR + 1.28, -d + 0.35);
  const hl = new THREE.PointLight(0xffd9a0, 0.6, 4, 1.6); hl.position.set(X + 1.35, FLOOR + 1.2, -d + 0.5); scene.add(hl); night.lights.push(hl);
  plant(g, -1.5, FLOOR, -0.6, 1.0);
  add(g, box(0.5, 0.45, 0.4, 0.02), mat(0xb98a5c), -1.25, FLOOR + 0.225, -d + 0.4);
  const tv = group(set.groups.past, X - 1.25, FLOOR + 0.45, -d + 0.4); add(tv, box(0.44, 0.36, 0.36, 0.05), mat(0x5a4a3a), 0, 0.18, 0); add(tv, box(0.32, 0.24, 0.02, 0.03), mat(0x2b3a3a), 0, 0.2, 0.18);
  landline(set.groups.past, X - 1.0, FLOOR + 0.45, -d + 0.55);
  const sp = group(set.groups.now, X - 1.25, FLOOR + 0.45, -d + 0.4); add(sp, cyl(0.07, 0.07, 0.2, 16), mat(0x2b2b30), 0, 0.1, 0);
  slot(set, "couch", 0, -d + 0.45, { seat: FLOOR + 0.47 }); slot(set, "couch2", 0.5, -d + 0.45, { seat: FLOOR + 0.47 });
  slot(set, "center", 0.45, -0.65); slot(set, "window", -0.85, -1.45); slot(set, "door", 1.2, -0.2, { ry: -0.5 });
  set.slots.couch.desk = { x: X - 1.25, y: FLOOR + 0.45, z: -d + 0.4 };
  set.crowd = ["couch2", "center", "window"];
}

// ------------------------------------------------------------------ OFFICE
function buildOffice(S) {
  const X = 14.4, w = 4.8, d = 2.6, h = 2.8;
  const carpet = canvasTex(128, 128, (x) => { x.fillStyle = "#c9cdd4"; x.fillRect(0, 0, 128, 128); x.fillStyle = "rgba(0,0,0,.05)"; for (let i = 0; i < 128; i += 8) x.fillRect(i, 0, 1, 128); });
  carpet.wrapS = carpet.wrapT = THREE.RepeatWrapping; carpet.repeat.set(4, 2);
  const set = newSet("office", X, { cams: { wide: { p: [X, 2.3, 13.6], l: [X, 2.0, 0] }, medium: { p: [X, 1.55, 8.6], l: [X, 1.4, -1.1] } }, door: [X + 2.0, -0.2], outside: [X + 3.0, 0.4] });
  const g = cutaway(X, w, d, h, 0xeef1f4, carpet, "carpet");
  facade(g, w, h, S.office_name || "HQ", new THREE.Color(0x26323f), new THREE.Color(0x3d6fe0));
  add(g, box(w - 0.18, 0.08, 0.05, 0.01), mat(0x3d6fe0), 0, FLOOR + 0.95, -d + 0.08);
  const wb = canvasTex(512, 300, (x, w2, h2) => { x.fillStyle = "#fbfbfb"; x.fillRect(0, 0, w2, h2); x.strokeStyle = "#9aa3ad"; x.lineWidth = 14; x.strokeRect(0, 0, w2, h2);
    x.strokeStyle = hex(ACC); x.lineWidth = 10; x.beginPath(); x.moveTo(40, 240); x.lineTo(150, 200); x.lineTo(250, 220); x.lineTo(360, 120); x.lineTo(470, 70); x.stroke();
    x.fillStyle = "#e0483f"; x.font = "800 40px Inter"; x.fillText("Q4", 40, 70); });
  add(g, new THREE.PlaneGeometry(1.3, 0.76), mat(0xffffff, { map: wb, r: 0.5 }), 0, FLOOR + 1.75, -d + 0.1, false);
  clock(g, 1.75, FLOOR + 2.1, -d + 0.1, "office");
  for (const [k, dx] of [[1, -1.15], [2, 1.15]]) {
    desk(g, dx, -1.55);
    chair(g, dx, -2.05, 0, 0x2f3a46);
    laptop(set.groups.now, X + dx - 0.05, FLOOR + 0.77, -1.6);
    add(set.groups.now, cyl(0.04, 0.035, 0.1, 12), mat(0xffffff), X + dx + 0.38, FLOOR + 0.82, -1.45);
    crt(set.groups.past, X + dx + 0.3, FLOOR + 0.77, -1.6);
    papers(set.groups.past, X + dx - 0.4, FLOOR + 0.77, -1.45, 6);
    slot(set, `desk${k}`, dx, -2.05, { seat: FLOOR + 0.47, desk: [dx - 0.42, FLOOR + 0.77, -1.45] });
  }
  landline(set.groups.past, X - 0.6, FLOOR + 0.77, -1.45);
  cabinet(set.groups.past, X - 2.0, -d + 0.35); cabinet(set.groups.past, X - 1.5, -d + 0.35);
  plant(set.groups.now, X - 2.0, FLOOR, -d + 0.4, 1.1); plant(g, 2.0, FLOOR, -0.5, 0.9);
  const screen = group(set.groups.now, X, FLOOR + 2.35, -d + 0.12);
  add(screen, box(0.8, 0.42, 0.04, 0.02), mat(0x1c1c20), 0, 0, 0);
  add(screen, new THREE.PlaneGeometry(0.74, 0.36), mat(0xffffff, { map: canvasTex(256, 128, (x) => { x.fillStyle = "#0f1720"; x.fillRect(0, 0, 256, 128);
    for (let i = 0; i < 6; i++) { x.fillStyle = hex(ACC); x.fillRect(20 + i * 38, 110 - (20 + i * 14), 24, 20 + i * 14); } }), e: 0xffffff, ei: 0.35 }), 0, 0, 0.025, false);
  for (const x of [-1.2, 1.2]) { const pl = new THREE.PointLight(0xfff2dc, 0.7, 4, 1.6); pl.position.set(X + x, FLOOR + h - 0.5, -1.2); scene.add(pl); night.lights.push(pl);
    add(g, box(0.9, 0.04, 0.25, 0.01), mat(0xffffff, { e: 0xffffff, ei: 0.8 }), x, FLOOR + h - 0.03, -1.2, false); }
  slot(set, "boss", 0, -0.75); slot(set, "whiteboard", -0.75, -1.95, { ry: 0.3 }); slot(set, "center", 0.3, -0.6); slot(set, "door", 2.0, -0.2, { ry: -0.5 });
  set.crowd = ["center", "boss", "whiteboard"];
}

// ------------------------------------------------------------------ WAREHOUSE
function buildWarehouse(S) {
  const X = 26.5, w = 6.0, d = 3.0, h = 3.2;
  const conc = canvasTex(128, 128, (x) => { x.fillStyle = "#c7c3bb"; x.fillRect(0, 0, 128, 128); x.strokeStyle = "rgba(0,0,0,.08)"; x.strokeRect(0, 0, 128, 128); });
  conc.wrapS = conc.wrapT = THREE.RepeatWrapping; conc.repeat.set(5, 3);
  const set = newSet("warehouse", X, { cams: { wide: { p: [X, 2.5, 15.0], l: [X, 2.1, 0] }, medium: { p: [X, 1.7, 9.8], l: [X, 1.45, -1.3] } }, door: [X + 2.6, -0.2], outside: [X + 3.6, 0.4] });
  const g = cutaway(X, w, d, h, 0xd9dde2, conc, "concrete");
  facade(g, w, h, S.warehouse_name || "DEPOT", new THREE.Color(0x3a3f47), new THREE.Color(0xf2a33a));
  const box0 = mat(0xc89b63, { r: 0.85 }), tape = mat(0xe8d3a8);
  const cardboard = (pg, x, y, z, s = 0.42) => { add(pg, box(s, s * 0.8, s, 0.02), box0, x, y + s * 0.4, z); add(pg, new THREE.BoxGeometry(s * 1.01, 0.02, 0.06), tape, x, y + s * 0.8, z, false); };
  for (const sx of [-2.2, -0.8]) {
    const sh = group(g, sx, FLOOR, -d + 0.35);
    for (const px of [-0.6, 0.6]) add(sh, box(0.06, 2.4, 0.5, 0.01), mat(0x3d6fe0, { m: 0.3 }), px, 1.2, 0);
    for (let r = 0; r < 3; r++) { add(sh, box(1.3, 0.05, 0.52, 0.01), mat(0xf2a33a), 0, 0.4 + r * 0.8, 0); for (let k = 0; k < 3; k++) cardboard(sh, -0.4 + k * 0.4, 0.43 + r * 0.8, 0, 0.36); }
  }
  const tb = group(g, 1.3, FLOOR, -1.45); add(tb, box(1.4, 0.05, 0.7, 0.01), mat(0xd8b88c), 0, 0.78, 0); for (const a of [-0.62, 0.62]) for (const b of [-0.3, 0.3]) add(tb, box(0.05, 0.76, 0.05, 0.01), mat(0x555555), a, 0.38, b);
  cardboard(tb, -0.35, 0.8, 0, 0.36);
  for (let i = 0; i < 4; i++) cardboard(g, 2.4 - (i % 2) * 0.45, FLOOR + Math.floor(i / 2) * 0.34, -2.4 + (i % 2) * 0.1, 0.42);
  const scanner = group(set.groups.now, X + 1.75, FLOOR + 0.8, -1.45); add(scanner, box(0.3, 0.2, 0.02, 0.01), mat(0x1c1c20), 0, 0.12, 0).rotation.x = -0.35;
  papers(set.groups.past, X + 1.75, FLOOR + 0.8, -1.45, 7); add(set.groups.past, box(0.24, 0.32, 0.02, 0.01), mat(0x8a5a3b), X + 1.0, FLOOR + 0.82, -1.3).rotation.x = -1.4;
  for (const x of [-1.8, 0, 1.8]) { const pl = new THREE.PointLight(0xfff2dc, 0.7, 5, 1.6); pl.position.set(X + x, FLOOR + h - 0.5, -1.4); scene.add(pl); night.lights.push(pl); }
  slot(set, "packing", 1.3, -2.05, { desk: [1.3, FLOOR + 0.8, -1.45] }); slot(set, "shelf", -1.5, -1.6, { ry: 0.6 }); slot(set, "center", 0.2, -0.7);
  slot(set, "door", 2.6, -0.2, { ry: -0.5 }); slot(set, "boxes", 2.1, -1.3, { ry: -0.6, desk: [2.4, FLOOR, -2.0] });
  set.crowd = ["center", "shelf", "boxes"];
}

// ------------------------------------------------------------------ PARK
function buildPark() {
  const X = -13.5;
  const set = newSet("park", X, { cams: { wide: { p: [X, 2.2, 13.0], l: [X, 1.6, -1.2] }, medium: { p: [X, 1.45, 7.6], l: [X, 1.15, -1.3] } }, door: [X + 3.0, 0.35], outside: [X + 4.0, 0.4] });
  const g = group(scene, X);
  const lawn = add(g, new THREE.PlaneGeometry(7.4, 4.2), mat(0x8fcf7a, { r: 1 }), 0, 0.01, -2.1, false); lawn.rotation.x = -Math.PI / 2; realFloor(lawn, "grass", 7.4, 4.2);
  const path = add(g, new THREE.PlaneGeometry(7.4, 0.7), mat(0xe8dcc2, { r: 1 }), 0, 0.015, -0.55, false); path.rotation.x = -Math.PI / 2; realFloor(path, "gravel", 7.4, 0.7);
  grassField(g, 0, -2.45, 7.2, 3.4, 0.01, 650);
  for (const [x, z, s] of [[-2.6, -3.3, 1.2], [2.7, -3.4, 1.35], [-0.6, -3.8, 1.0], [1.2, -3.9, 1.1]]) {
    const t = group(g, x, 0, z); t.scale.setScalar(s); add(t, cyl(0.07, 0.1, 1.3, 10), mat(0x7a5236), 0, 0.65, 0);
    [[0, 1.65, 0, 0.62], [-0.38, 1.4, 0.05, 0.42], [0.4, 1.45, -0.05, 0.45], [0, 2.05, 0, 0.42]].forEach(([a, b, c, r], i) => add(t, sph(r, 18, 12), mat([0x5daa5a, 0x6bb964, 0x4f9a50][i % 3]), a, b, c));
  }
  const b = group(g, 0, 0, -1.55);
  add(b, box(1.5, 0.06, 0.45, 0.02), mat(0x9a6b45), 0, 0.42, 0); add(b, box(1.5, 0.35, 0.05, 0.02), mat(0x9a6b45), 0, 0.68, -0.2);
  for (const s of [-1, 1]) add(b, box(0.06, 0.42, 0.42, 0.01), mat(0x2f3a36), s * 0.65, 0.21, 0);
  const f = group(g, -2.3, 0, -1.7); add(f, cyl(0.6, 0.65, 0.3, 28), mat(0xd9d2c4), 0, 0.15, 0); add(f, cyl(0.52, 0.52, 0.02, 28), mat(0x7cc6ee, { r: 0.1, m: 0.2 }), 0, 0.29, 0);
  add(f, cyl(0.06, 0.08, 0.6, 12), mat(0xd9d2c4), 0, 0.5, 0); add(f, sph(0.12, 14, 10), mat(0x9fd8f5, { r: 0.1 }), 0, 0.85, 0);
  for (let i = 0; i < 10; i++) add(g, sph(0.08 + R() * 0.05, 8, 6), mat([0xf2c240, 0xe86fa3, 0xffffff][i % 3]), -3.3 + R() * 6.6, 0.06, -2.6 - R() * 1.2, false);
  const sy = WALK + 0.42;
  slot(set, "bench1", -0.35, -1.5, { seat: sy }); slot(set, "bench2", 0.35, -1.5, { seat: sy });
  slot(set, "path_left", -1.9, -0.55, { ry: Math.PI / 2 }); slot(set, "path_right", 1.9, -0.55, { ry: -Math.PI / 2 }); slot(set, "center", 0.9, -0.8);
  slot(set, "fountain", -1.5, -1.0, { ry: 0.6 }); slot(set, "door", 3.0, 0.35, { ry: -Math.PI / 2 });
  for (const s of Object.values(set.slots)) s.floor = WALK;
  set.crowd = ["path_left", "path_right", "fountain", "center"];
}

// ------------------------------------------------------------------ STAGE (abstract explainer studio)
function buildStage() {
  const X = 200;
  const set = newSet("stage", X, { cams: { wide: { p: [X, 1.9, 9.0], l: [X, 1.5, -1.0] }, medium: { p: [X, 1.45, 6.4], l: [X, 1.2, -1.0] } }, door: [X + 2.4, -0.4], outside: [X + 3.4, -0.4], interior: true });
  const g = group(scene, X);
  const back = canvasTex(64, 512, (x) => { const gr = x.createLinearGradient(0, 0, 0, 512); gr.addColorStop(0, hex(ACC.clone().lerp(new THREE.Color(0xffffff), 0.7)));
    gr.addColorStop(1, hex(ACC.clone().lerp(new THREE.Color(0xffffff), 0.9))); x.fillStyle = gr; x.fillRect(0, 0, 64, 512); });
  const cy = add(g, new THREE.CylinderGeometry(9, 9, 14, 48, 1, true), new THREE.MeshBasicMaterial({ map: back, side: THREE.BackSide, fog: false }), 0, 6, 2, false);
  cy.receiveShadow = false;
  add(g, new THREE.CircleGeometry(9, 48), mat(ACC.clone().lerp(new THREE.Color(0xffffff), 0.86).getHex(), { r: 1 }), 0, 0.001, 2, false).rotation.x = -Math.PI / 2;
  add(g, cyl(1.6, 1.7, 0.12, 48), mat(0xffffff, { r: 0.6 }), 0, 0.06, -0.9);
  FX.stageProps = {};
  const bp = group(g, 0, 0, -1.3); add(bp, box(0.9, 1.7, 0.1, 0.12), mat(0x1c1c20, { r: 0.3 }), 0, 1.15, 0);
  add(bp, new THREE.PlaneGeometry(0.8, 1.56), mat(0xffffff, { map: canvasTex(256, 500, (x) => { x.fillStyle = "#f5f4f0"; x.fillRect(0, 0, 256, 500); x.fillStyle = hex(ACC); x.fillRect(0, 0, 256, 70);
    for (let i = 0; i < 4; i++) { x.fillStyle = i % 2 ? hex(ACC) : "#e1ded6"; rr(x, i % 2 ? 90 : 20, 100 + i * 90, 146, 60, 22); x.fill(); } }), e: 0xffffff, ei: 0.3 }), 0, 1.15, 0.055, false);
  FX.stageProps.big_phone = bp;
  const lp = group(g, 0, 0, -1.3); add(lp, box(1.6, 0.06, 1.0, 0.03), mat(0xb8bcc4, { m: 0.6, r: 0.35 }), 0, 0.5, 0.3);
  const lid = add(lp, box(1.6, 1.0, 0.04, 0.03), mat(0x1c1c20), 0, 1.0, -0.2); lid.rotation.x = -0.15;
  add(lp, new THREE.PlaneGeometry(1.5, 0.9), mat(0xffffff, { map: canvasTex(320, 200, (x) => { x.fillStyle = "#0f1720"; x.fillRect(0, 0, 320, 200);
    for (let i = 0; i < 7; i++) { x.fillStyle = hex(ACC); x.fillRect(30 + i * 40, 180 - (20 + i * 20), 26, 20 + i * 20); } }), e: 0xffffff, ei: 0.4 }), 0, 1.0, -0.175, false).rotation.x = -0.15;
  FX.stageProps.big_laptop = lp;
  const coins = group(g, 0, 0, -1.2); for (let k = 0; k < 3; k++) for (let i = 0; i < 4 + k * 2; i++) add(coins, cyl(0.28, 0.28, 0.08, 28), mat(0xf2c240, { m: 0.6, r: 0.3 }), -0.7 + k * 0.7, 0.16 + i * 0.085, 0);
  FX.stageProps.coins = coins;
  const bc = group(g, 0, 1.4, -1.4); add(bc, cyl(0.75, 0.75, 0.14, 40), mat(0xffffff), 0, 0, 0).rotation.x = Math.PI / 2;
  add(bc, new THREE.TorusGeometry(0.75, 0.06, 12, 48), mat(ACC.getHex()), 0, 0, 0.02);
  const hs = []; for (const [len, wd] of [[0.6, 0.06], [0.42, 0.08]]) { const p = group(bc, 0, 0, 0.1); add(p, new THREE.BoxGeometry(wd, len, 0.03), mat(0x16161a), 0, len / 2 - 0.06, 0, false); hs.push(p); }
  FX.stageProps.big_clock = bc; set.clock = hs;
  for (const p of Object.values(FX.stageProps)) p.visible = false;
  slot(set, "left", -1.15, -0.7, { ry: 0.25 }); slot(set, "center", 0, -0.55); slot(set, "right", 1.15, -0.7, { ry: -0.25 }); slot(set, "door", 2.4, -0.4, { ry: -1.2 });
  for (const s of Object.values(set.slots)) s.floor = 0.12;
  set.crowd = ["left", "right", "center"];
  const kl = new THREE.PointLight(0xffffff, 1.2, 12, 1.4); kl.position.set(X, 4, 2); scene.add(kl);
}

function car(x, z, color, dir) {
  const g = group(scene, x, 0, z); g.rotation.y = dir > 0 ? 0 : Math.PI; contactShadow(g, 0, 0, 1.6, 0.85, 0.012, 0.65);
  add(g, box(1.15, 0.3, 0.52, 0.08), mat(color, { r: 0.3, m: 0.35, cc: 1.0 }), 0, 0.3, 0);
  add(g, box(0.62, 0.24, 0.47, 0.07), mat(0x26323f, { r: 0.15, m: 0.3 }), -0.06, 0.55, 0);
  add(g, box(0.5, 0.04, 0.44, 0.02), mat(color, { r: 0.35, m: 0.2 }), -0.06, 0.68, 0);
  for (const a of [-0.38, 0.38]) for (const b of [-0.25, 0.25]) add(g, cyl(0.12, 0.12, 0.08, 14), mat(0x1b1b1f, { r: 0.9 }), a, 0.12, b).rotation.x = Math.PI / 2;
  for (const b of [-0.17, 0.17]) { add(g, box(0.03, 0.06, 0.1, 0.01), mat(0xfff6d8, { e: 0xfff6d8, ei: 0.8 }), 0.58, 0.34, b, false); add(g, box(0.03, 0.06, 0.1, 0.01), mat(0xe0483f, { e: 0xe0483f, ei: 0.6 }), -0.58, 0.34, b, false); }
  return g;
}
function buildStreetLife() {
  const cols = [0xe0483f, 0x3d7fe0, 0xf2c240, 0xf3f1ec, 0x2f4a7a, 0x3fb07a, 0x8d949c, 0xe86fa3];
  [-8.6, -4.4, 4.9, 11.3, 19.6, 23.4, 32.2, -18.0].forEach((x, i) => car(x, 1.48, cols[i % cols.length], i % 2 ? 1 : -1));
  for (let i = 0; i < 3; i++) movers.push({ g: car(0, i === 1 ? 4.35 : 2.6, cols[(i * 3 + 1) % cols.length], i === 1 ? -1 : 1), dir: i === 1 ? -1 : 1, sp: 3.2 + i * 0.9, off: i * 11 });
  // zebra crossing + traffic light
  for (let z = 1.35; z < 6.6; z += 0.55) add(scene, new THREE.BoxGeometry(0.95, 0.008, 0.28), mat(0xf4f1ea), 4.05, 0.01, z, false);
  const tl = group(scene, 3.25, WALK, 0.95);
  add(tl, cyl(0.035, 0.04, 2.1, 10), mat(0x2f3a36, { m: 0.4 }), 0, 1.05, 0);
  add(tl, box(0.16, 0.42, 0.14, 0.03), mat(0x1f2428), 0, 2.15, 0);
  FX.traffic = [0xe0483f, 0xf2c240, 0x3fb07a].map((c, i) => add(tl, sph(0.045, 12, 8), mat(0x333333, { e: c, ei: 0.1 }), 0, 2.29 - i * 0.135, 0.075, false));
  // bins, hydrants, planters, bushes
  for (const x of [-2.55, 12.7, 24.1]) { const b = group(scene, x, WALK, 0.72); add(b, cyl(0.15, 0.13, 0.42, 16), mat(0x3e5c4a), 0, 0.21, 0); add(b, cyl(0.16, 0.16, 0.04, 16), mat(0x2f4538), 0, 0.44, 0); }
  for (const x of [9.9, -7.2]) { const h = group(scene, x, WALK, 0.8); add(h, cyl(0.07, 0.08, 0.3, 12), mat(0xd23b30), 0, 0.15, 0); add(h, sph(0.075, 12, 8), mat(0xd23b30), 0, 0.31, 0); add(h, cyl(0.03, 0.03, 0.2, 8), mat(0xd23b30), 0, 0.2, 0).rotation.z = Math.PI / 2; }
  for (const x of [2.55, -2.55, 12.0, 16.85, 23.3, 29.7]) { const p = group(scene, x, WALK, 0.18); add(p, box(0.42, 0.26, 0.3, 0.03), mat(0xc96f45), 0, 0.13, 0);
    for (let k = 0; k < 4; k++) add(p, sph(0.09, 10, 8), mat([0x4f9d57, 0x5daa5a, 0xe86fa3, 0xf2c240][k]), -0.13 + k * 0.09, 0.3 + (k % 2) * 0.05, 0); }
}
function buildStuds() {
  const geo = new THREE.CylinderGeometry(0.062, 0.062, 0.045, 10);
  const place = (cells, color) => { const im = new THREE.InstancedMesh(geo, mat(color), cells.length); const m = new THREE.Matrix4();
    cells.forEach(([x, y, z], i) => { m.makeTranslation(x, y, z); im.setMatrixAt(i, m); }); im.receiveShadow = true; im.castShadow = false; scene.add(im); };
  const light = [], dark = [], green = [];
  for (let x = -20; x < 34; x += 0.22) { for (let z = 0.12; z < 1.0; z += 0.22) light.push([x, WALK + 0.022, z]); for (let z = 1.3; z < 6.2; z += 0.22) dark.push([x, 0.024, z]); }
  for (const [cx, w, d] of [[0, 4.2, 2.45], [7.6, 3.6, 2.3], [14.4, 4.8, 2.6], [26.5, 6.0, 3.0]])
    for (let x = cx - w / 2 + 0.15; x < cx + w / 2 - 0.1; x += 0.22) for (let z = -d + 0.15; z < -0.05; z += 0.22) light.push([x, FLOOR + 0.024, z]);
  for (let x = -17; x < -10; x += 0.22) for (let z = -4.0; z < -0.2; z += 0.22) green.push([x, 0.034, z]);
  place(light, 0xe8e4da); place(dark, 0x4a4e57); place(green, 0x6fbf5f);
}

// ================================================================== WORLDS BEYOND THE STREET
// Each place stands alone far from the town (its own ground, walls, light) and is only built when a shot uses it.
const TOWN = ["shop", "home", "office", "warehouse", "park", "street"];
const PLACE_X = { beach: 300, rooftop: 340, kitchen: 380, supermarket: 420, airport: 460, car: 500, cabin: 540, gym: 580, market: 620, space: 660, phone: 700 };
function ground(X, w, d, color, tex, z = 0, kind) {
  const g = add(scene, new THREE.PlaneGeometry(w, d), mat(color, { map: tex || null, r: 1 }), X, 0.0, z, false); g.rotation.x = -Math.PI / 2;
  if (kind) realFloor(g, kind, w, d); return g;
}
function room(X, w, d, h, wallC, floorTex, o = {}) {
  const g = group(scene, X);
  add(g, box(w + 0.3, FLOOR, d + 0.2, 0.01), mat(0x8d8a84), 0, FLOOR / 2, -d / 2 + 0.05);
  const fl = add(g, new THREE.PlaneGeometry(w - 0.1, d), addNormal(mat(0xffffff, { map: floorTex, r: 0.45 }), "tiles", 6, 0.5), 0, FLOOR + 0.002, -d / 2, false); fl.rotation.x = -Math.PI / 2;
  const rk = o.floor && realFloor(fl, o.floor, w - 0.1, d);
  if (!rk || GLOSSY[o.floor]) reflectFloor(fl, X, FLOOR + 0.002, -d / 2, w - 0.1, d, rk ? GLOSSY[o.floor] : 0.2);
  const wall = addNormal(mat(wallC, o.wallTex ? { map: o.wallTex } : {}), "plaster", 3, 0.45);
  add(g, new THREE.BoxGeometry(w, h, 0.15), wall, 0, FLOOR + h / 2, -d - 0.02);
  for (const s of [-1, 1]) add(g, new THREE.BoxGeometry(0.16, h + 0.02, d + 0.1), wall, s * (w / 2), FLOOR + h / 2, -d / 2 + 0.03);
  const ceil = add(g, new THREE.BoxGeometry(w + 0.3, 0.12, d + 0.2), mat(o.ceilC ?? 0xf2f0ec), 0, FLOOR + h + 0.06, -d / 2, false); ceil.castShadow = false;
  add(scene, new THREE.PlaneGeometry(40, 40), mat(0x2a2c31, { r: 1 }), X, -0.01, 0, false).rotation.x = -Math.PI / 2;
  for (const x of o.lights || [-1.2, 1.2]) { const pl = new THREE.PointLight(o.lightC ?? 0xfff2dc, o.lightI ?? 1.1, 6, 1.5); pl.position.set(X + x, FLOOR + h - 0.4, -d / 2); scene.add(pl);
    lightShaft(g, x, FLOOR + h - 0.05, -d / 2, h - 0.1, 0.85, o.lightC ?? 0xfff0d2, 0.04);
    add(g, box(0.8, 0.04, 0.25, 0.01), mat(0xffffff, { e: 0xffffff, ei: 0.9 }), x, FLOOR + h - 0.02, -d / 2, false); }
  return g;
}
function texStripes(c1, c2, n = 8, w = 256, h = 64) { return canvasTex(w, h, (x) => { for (let i = 0; i < n; i++) { x.fillStyle = i % 2 ? c2 : c1; x.fillRect((i * w) / n, 0, w / n + 1, h); } }); }
function texTiles(c1, c2, n = 8) { const t = canvasTex(256, 256, (x) => { for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) { x.fillStyle = (i + k) % 2 ? c2 : c1; x.fillRect(i * 256 / n, k * 256 / n, 256 / n, 256 / n); }
  x.strokeStyle = "rgba(0,0,0,.08)"; for (let i = 0; i <= n; i++) { x.beginPath(); x.moveTo(i * 256 / n, 0); x.lineTo(i * 256 / n, 256); x.stroke(); x.beginPath(); x.moveTo(0, i * 256 / n); x.lineTo(256, i * 256 / n); x.stroke(); } });
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(4, 3); return t; }
function signBoard(g, text, x, y, z, w = 1.6, bg = "#1f2a44", fg = "#ffe9a8") {
  const t = canvasTex(512, 128, (c) => { c.fillStyle = bg; rr(c, 0, 0, 512, 128, 24); c.fill(); c.fillStyle = fg; let fs = 72; c.font = `800 ${fs}px Inter`;
    const s = String(text).toUpperCase().slice(0, 18); while (c.measureText(s).width > 470 && fs > 30) { fs -= 4; c.font = `800 ${fs}px Inter`; }
    c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(s, 256, 68); });
  add(g, new THREE.PlaneGeometry(w, w / 4), new THREE.MeshBasicMaterial({ map: t, transparent: true }), x, y, z, false);
}
function palm(g, x, z, s = 1, lean = 0.2) {
  const p = group(g, x, 0, z); p.scale.setScalar(s); p.rotation.z = lean;
  for (let i = 0; i < 7; i++) add(p, cyl(0.09 - i * 0.006, 0.1 - i * 0.006, 0.42, 9), mat(0x9b7650), Math.sin(i * 0.3) * 0.06 * i, 0.21 + i * 0.4, 0);
  for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; const l = add(p, sph(0.5, 12, 6), mat([0x3f9e4c, 0x4fb35a][i % 2]), Math.cos(a) * 0.55 + 0.25, 2.9 - 0.12, Math.sin(a) * 0.55);
    l.scale.set(1.6, 0.12, 0.42); l.rotation.y = -a; l.rotation.z = -0.35; }
}
function pine(g, x, z, s = 1, snow = false) {
  const p = group(g, x, 0, z); p.scale.setScalar(s); add(p, cyl(0.08, 0.1, 0.5, 8), mat(0x6b4a2e), 0, 0.25, 0);
  for (let i = 0; i < 3; i++) { add(p, new THREE.ConeGeometry(0.75 - i * 0.18, 0.9, 10), mat(0x2f6f47), 0, 0.85 + i * 0.5, 0);
    if (snow) add(p, new THREE.ConeGeometry(0.42 - i * 0.1, 0.3, 10), mat(0xffffff), 0, 1.22 + i * 0.5, 0); }
}
function newPlace(name, o) { const X = PLACE_X[name]; const s = newSet(name, X, o); return [s, X]; }

function buildBeach(S) {
  const [set, X] = newPlace("beach", { cams: { wide: { p: [PLACE_X.beach, 2.3, 12], l: [PLACE_X.beach, 1.3, -2.5] }, medium: { p: [PLACE_X.beach, 1.45, 7.0], l: [PLACE_X.beach, 1.0, -1.4] } },
    door: [PLACE_X.beach + 3.6, 0.4], outside: [PLACE_X.beach + 5.0, 0.6] });
  const g = group(scene, X);
  ground(X, 70, 40, 0xf0d6a0, null, 4, "sand");
  const seaT = canvasTex(256, 256, (x) => { x.fillStyle = "#2aa7d6"; x.fillRect(0, 0, 256, 256); x.strokeStyle = "rgba(255,255,255,.35)"; x.lineWidth = 4;
    for (let i = 0; i < 12; i++) { x.beginPath(); for (let k = 0; k <= 256; k += 16) x.lineTo(k, i * 22 + Math.sin(k / 30 + i) * 6); x.stroke(); } });
  seaT.wrapS = seaT.wrapT = THREE.RepeatWrapping; seaT.repeat.set(10, 6); FX.seaTex = seaT;
  add(scene, new THREE.PlaneGeometry(90, 60), mat(0xffffff, { map: seaT, r: 0.2, m: 0.1 }), X, 0.02, -36, false).rotation.x = -Math.PI / 2;
  add(scene, new THREE.PlaneGeometry(90, 1.4), mat(0xffffff, { o: 0.8, t: true }), X, 0.03, -6.2, false).rotation.x = -Math.PI / 2;
  add(scene, new THREE.PlaneGeometry(90, 3), mat(0xd9bd86), X, 0.01, -5.0, false).rotation.x = -Math.PI / 2;
  const sun = add(scene, sph(3.2, 24, 16), mat(0xfff0b0, { e: 0xffd27a, ei: 1.4 }), X + 14, 7, -70, false); sun.castShadow = false;
  palm(g, -3.3, -1.8, 1.1, 0.18); palm(g, 3.6, -2.6, 1.25, -0.22); palm(g, -5.5, -3.5, 1.0, 0.25);
  // beach bar
  const bar = group(g, 1.6, 0, -1.9);
  add(bar, box(1.8, 1.0, 0.6, 0.04), mat(0xb98a5c), 0, 0.5, 0);
  add(bar, box(1.95, 0.06, 0.72, 0.02), mat(0x7a5236), 0, 1.03, 0.04);
  for (const sx of [-0.85, 0.85]) add(bar, cyl(0.05, 0.05, 2.2, 8), mat(0x7a5236), sx, 1.1, -0.25);
  add(bar, new THREE.ConeGeometry(1.5, 0.6, 4), mat(0xd9b26a, { r: 1 }), 0, 2.45, -0.25).rotation.y = Math.PI / 4;
  for (let i = 0; i < 5; i++) add(bar, cyl(0.04, 0.04, 0.22, 10), mat([0x3fb07a, 0xe0483f, 0xf2c240, 0x3d7fe0, 0xffffff][i], { t: true, o: 0.85 }), -0.6 + i * 0.3, 1.17, -0.05);
  signBoard(bar, S.business_name || "Beach Bar", 0, 1.95, 0.08, 1.6, "#0f6f8f", "#ffffff");
  // umbrellas + loungers + towel + ball
  for (const [ux, uz, c] of [[-1.5, -1.1, "#e0483f"], [-0.2, -1.4, "#3d7fe0"]]) {
    const u = group(g, ux, 0, uz); add(u, cyl(0.03, 0.03, 2.0, 8), mat(0xdddddd), 0, 1.0, 0);
    add(u, new THREE.ConeGeometry(1.0, 0.4, 16, 1, true), mat(0xffffff, { map: texStripes(c, "#ffffff", 16), ds: true }), 0, 2.0, 0);
    const l = group(g, ux + 0.1, 0, uz + 0.3); add(l, box(0.55, 0.08, 1.4, 0.02), mat(0xffffff), 0, 0.3, 0); const bk = add(l, box(0.55, 0.06, 0.6, 0.02), mat(0xffffff), 0, 0.52, -0.58); bk.rotation.x = 0.8;
    for (const a of [-0.22, 0.22]) for (const b of [-0.55, 0.55]) add(l, cyl(0.02, 0.02, 0.28, 6), mat(0x999999), a, 0.14, b);
  }
  add(g, new THREE.PlaneGeometry(0.7, 1.5), mat(0xffffff, { map: texStripes("#f2c240", "#e86fa3", 6) }), 0.6, 0.012, -0.4, false).rotation.x = -Math.PI / 2;
  add(g, sph(0.16, 16, 12), mat(0xffffff, { map: texStripes("#e0483f", "#ffffff", 6) }), -2.4, 0.16, -0.2);
  for (let i = 0; i < 8; i++) add(g, sph(0.05 + R() * 0.05, 8, 6), mat(0xe8d1a0), -4 + R() * 8, 0.02, -3 + R() * 3, false);
  slot(set, "bar", 1.6, -1.0, { ry: Math.PI }); slot(set, "staff", 1.6, -2.45); slot(set, "lounger1", -1.4, -0.75, { seat: 0.36 }); slot(set, "lounger2", -0.1, -1.05, { seat: 0.36 });
  slot(set, "sand_left", -2.4, -0.4, { ry: 0.4 }); slot(set, "sand_right", 0.7, -0.2, { ry: -0.3 }); slot(set, "sea", -0.8, -4.2, { ry: 0 }); slot(set, "center", 0.2, -0.5); slot(set, "door", 3.6, 0.4, { ry: -1.2 });
  for (const s of Object.values(set.slots)) s.floor = 0.0;
  set.crowd = ["sand_left", "sea", "sand_right", "lounger2"];
}

function buildRooftop(S) {
  const [set, X] = newPlace("rooftop", { cams: { wide: { p: [PLACE_X.rooftop, 2.4, 11.5], l: [PLACE_X.rooftop, 1.4, -1.5] }, medium: { p: [PLACE_X.rooftop, 1.55, 7.0], l: [PLACE_X.rooftop, 1.1, -1.2] } },
    door: [PLACE_X.rooftop + 2.8, -0.3], outside: [PLACE_X.rooftop + 3.4, -1.8], night: true });
  const g = group(scene, X);
  add(g, box(9, 0.3, 18, 0.02), mat(0x8c8f96), 0, FLOOR - 0.15, 4.0);
  add(g, new THREE.BoxGeometry(9, 14, 0.4), mat(0x3a4157), 0, FLOOR - 7.3, 12.8, false);
  add(g, new THREE.PlaneGeometry(8.8, 6.8), mat(0xffffff, { map: texTiles("#b9b2a5", "#a9a294", 10) }), 0, FLOOR + 0.002, -1.5, false).rotation.x = -Math.PI / 2;
  for (const [x, z, w, d] of [[0, -4.9, 9, 0.12], [-4.45, -1.5, 0.12, 7], [4.45, -1.5, 0.12, 7]]) {
    add(g, box(w, 0.55, d, 0.01), mat(0x9aa0a8), x, FLOOR + 0.28, z); add(g, box(w + 0.02, 0.04, d + 0.02, 0.01), mat(0x4a4f57, { m: 0.6 }), x, FLOOR + 1.05, z);
    add(g, box(w * 0.98, 0.5, d * 0.98, 0.01), mat(0xbfe4f2, { t: true, o: 0.25 }), x, FLOOR + 0.8, z, false); }
  const win = (lit) => canvasTex(128, 256, (x) => { x.fillStyle = lit ? "#000000" : "#2b3350"; x.fillRect(0, 0, 128, 256); for (let r = 0; r < 12; r++) for (let k = 0; k < 5; k++) { const on = ((r * 7 + k * 3) % 5) < 3; x.fillStyle = lit ? (on ? "#ffd98a" : "#000000") : (on ? "#ffe7b0" : "#1d2438"); x.fillRect(8 + k * 24, 8 + r * 20, 14, 12); } });
  const wm = win(false), we = win(true);
  for (let i = 0; i < 22; i++) { const h = 8 + R() * 16; const b = add(scene, box(2.4 + R() * 2, h, 2.4, 0.02), mat(0xffffff, { map: wm, e: 0xffffff, ei: 0.9, em: we }), X - 26 + i * 2.6 + R(), h / 2 - 12, -16 - R() * 14, false); b.castShadow = false; }
  for (let i = 0; i < 16; i++) { const x = -3.8 + i * 0.5, y = FLOOR + 2.3 - Math.sin((i / 15) * Math.PI) * 0.35; add(g, sph(0.05, 8, 6), mat(0xfff1c8, { e: 0xffd88a, ei: 2.2 }), x, y, -2.2, false); }
  for (const x of [-4.0, 4.0]) add(g, cyl(0.03, 0.03, 2.3, 8), mat(0x333333), x, FLOOR + 1.15, -2.2);
  const pl = new THREE.PointLight(0xffd59a, 1.6, 9, 1.4); pl.position.set(X, FLOOR + 2.0, -1.6); scene.add(pl);
  for (const [tx, k] of [[-1.3, 1], [1.2, 2]]) {
    const t = group(g, tx, FLOOR, -1.7); add(t, cyl(0.4, 0.4, 0.04, 24), mat(0xf3f1ec), 0, 0.74, 0); add(t, cyl(0.04, 0.06, 0.72, 10), mat(0x333333), 0, 0.36, 0);
    add(t, cyl(0.05, 0.04, 0.16, 10), mat(0xf2c240, { t: true, o: 0.8 }), 0.12, 0.84, 0.05); add(t, sph(0.05, 10, 8), mat(0xfff1c8, { e: 0xffc070, ei: 1.5 }), -0.12, 0.8, -0.05);
    chair(g, tx - 0.55, -1.7, Math.PI / 2, 0x2b2b30); slot(set, `table${k}`, tx - 0.55, -1.7, { ry: Math.PI / 2, seat: FLOOR + 0.49 });
  }
  const sofaR = sofa(0x7b5cd6, 1.6); sofaR.position.set(X + 2.6, FLOOR, -3.8); scene.add(sofaR);
  plant(g, -3.6, FLOOR, -4.2, 1.2); plant(g, 3.8, FLOOR, -0.4, 1.0);
  add(g, box(0.9, 2.2, 0.9, 0.02), mat(0x6e737c), 3.6, FLOOR + 1.1, -0.4 - 1.8);
  slot(set, "sofa", 2.6, -3.75, { seat: FLOOR + 0.47 }); slot(set, "railing", -0.2, -4.1, { ry: 0 }); slot(set, "center", 0.1, -0.7); slot(set, "bar", 0.2, -2.8, { ry: 0.2 });
  slot(set, "door", 2.8, -0.3, { ry: -1.2 });
  set.crowd = ["center", "railing", "bar", "sofa"];
}

function buildKitchen(S) {
  const [set, X] = newPlace("kitchen", { cams: { wide: { p: [PLACE_X.kitchen, 2.4, 8.6], l: [PLACE_X.kitchen, 1.4, -1.2] }, medium: { p: [PLACE_X.kitchen, 1.75, 6.2], l: [PLACE_X.kitchen, 1.05, -1.2] } },
    door: [PLACE_X.kitchen + 2.3, -0.2], outside: [PLACE_X.kitchen + 3.2, 0.4], interior: true });
  const wt = canvasTex(256, 256, (x) => { x.fillStyle = "#f7f7f4"; x.fillRect(0, 0, 256, 256); x.strokeStyle = "#d8d8d2"; x.lineWidth = 3; for (let i = 0; i <= 256; i += 32) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, 256); x.stroke(); x.beginPath(); x.moveTo(0, i); x.lineTo(256, i); x.stroke(); } });
  wt.wrapS = wt.wrapT = THREE.RepeatWrapping; wt.repeat.set(5, 3);
  const g = room(X, 5.2, 2.8, 3.0, 0xffffff, texTiles("#3a3d44", "#2f3238", 8), { wallTex: wt, floor: "slate" });
  const steel = mat(0xcfd3d8, { m: 0.7, r: 0.3 });
  add(g, box(4.8, 0.62, 0.6, 0.02), steel, 0, FLOOR + 0.31, -2.45);
  for (let i = 0; i < 4; i++) { add(g, cyl(0.12, 0.12, 0.02, 16), mat(0x222222), -1.9 + i * 0.4, FLOOR + 0.64, -2.4); add(g, cyl(0.09, 0.09, 0.022, 16), mat(0x441100, { e: 0xff5a1f, ei: 0.9 }), -1.9 + i * 0.4, FLOOR + 0.645, -2.4, false); }
  for (let i = 0; i < 3; i++) { add(g, cyl(0.15, 0.14, 0.2, 18), mat(0x9aa0a8, { m: 0.8, r: 0.3 }), -1.7 + i * 0.5, FLOOR + 0.75, -2.4); }
  add(g, box(2.2, 0.5, 0.7, 0.03), steel, -1.3, FLOOR + 2.35, -2.4);
  FX.steam = []; for (let i = 0; i < 9; i++) FX.steam.push(sprite(iconTex("steam"), 0.35, 0.35));
  add(g, box(4.4, 0.56, 0.7, 0.02), steel, 0.2, FLOOR + 0.28, -0.15);
  for (let i = 0; i < 5; i++) add(g, box(0.25, 0.06, 0.18, 0.02), mat([0xe0483f, 0xf2c240, 0x3fb07a, 0xf08a3c, 0xffffff][i]), -1.2 + i * 0.55, FLOOR + 0.59, -0.15);
  add(g, box(4.0, 0.03, 0.06, 0.005), steel, 0.6, FLOOR + 2.05, -2.68);
  const tk = canvasTex(64, 96, (x) => { x.fillStyle = "#fffdf5"; x.fillRect(0, 0, 64, 96); x.fillStyle = "#555"; for (let i = 0; i < 6; i++) x.fillRect(8, 14 + i * 12, 30 + (i * 7) % 18, 4); });
  for (let i = 0; i < 7; i++) add(g, new THREE.PlaneGeometry(0.18, 0.27), mat(0xffffff, { map: tk, ds: true }), -0.8 + i * 0.4, FLOOR + 1.88, -2.66, false);
  add(g, box(0.9, 2.2, 0.7, 0.03), mat(0xe6e8eb, { m: 0.5, r: 0.35 }), 2.1, FLOOR + 1.1, -2.3);
  for (let r = 0; r < 2; r++) add(g, box(1.6, 0.04, 0.3, 0.01), steel, -0.6 + r * 0, FLOOR + 1.55 + r * 0.45, -2.6);
  slot(set, "stove", -1.2, -1.55, { ry: 0, desk: [-0.9, FLOOR + 0.59, -0.15] }); slot(set, "island", 0.9, -0.95, { desk: [1.4, FLOOR + 0.59, -0.15] });
  slot(set, "pass", 1.9, -0.35, { ry: -0.9 }); slot(set, "center", -0.3, -0.35); slot(set, "door", 2.3, -0.2, { ry: -0.8 });
  set.crowd = ["center", "pass", "island"];
}

function buildSupermarket(S) {
  const [set, X] = newPlace("supermarket", { cams: { wide: { p: [PLACE_X.supermarket, 2.6, 9.6], l: [PLACE_X.supermarket, 1.4, -1.6] }, medium: { p: [PLACE_X.supermarket, 1.6, 6.8], l: [PLACE_X.supermarket, 1.2, -1.4] } },
    door: [PLACE_X.supermarket + 2.8, -0.2], outside: [PLACE_X.supermarket + 3.6, 0.4], interior: true });
  const g = room(X, 6.2, 3.4, 3.2, 0xf3efe6, texTiles("#e9e6df", "#dcd8cf", 10), { lights: [-2, 0, 2], floor: "tiles" });
  const cols = [0xe0483f, 0x3d7fe0, 0xf2c240, 0x3fb07a, 0xf08a3c, 0xe86fa3, 0xffffff, 0x7b5cd6];
  const pg = new THREE.BoxGeometry(0.14, 0.2, 0.14);
  for (const [sx, sz] of [[-2.2, -2.9], [-0.6, -2.0], [-2.2, -1.1]]) {
    add(g, box(1.8, 1.7, 0.42, 0.01), mat(0xf7f7f4), sx, FLOOR + 0.85, sz);
    const n = 4 * 10, im = new THREE.InstancedMesh(pg, mat(0xffffff), n); const m4 = new THREE.Matrix4(); let k = 0;
    for (let r = 0; r < 4; r++) for (let c = 0; c < 10; c++) { m4.makeTranslation(X + sx - 0.8 + c * 0.175, FLOOR + 0.3 + r * 0.4, sz + 0.24); im.setMatrixAt(k, m4); im.setColorAt(k, new THREE.Color(cols[(r * 3 + c) % cols.length])); k++; }
    im.instanceColor.needsUpdate = true; scene.add(im);
  }
  signBoard(g, "FRESH", -2.2, FLOOR + 2.4, -2.88, 1.2, "#3fb07a", "#ffffff"); signBoard(g, "SNACKS", -0.6, FLOOR + 2.4, -1.98, 1.2, "#e0483f", "#ffffff");
  const co = group(g, 1.8, FLOOR, -1.6); add(co, box(1.6, 0.66, 0.55, 0.02), mat(0x2f3a46), 0, 0.33, 0);
  const belt = canvasTex(64, 64, (x) => { x.fillStyle = "#202226"; x.fillRect(0, 0, 64, 64); x.fillStyle = "#2c2f35"; x.fillRect(0, 0, 64, 6); });
  belt.wrapS = belt.wrapT = THREE.RepeatWrapping; belt.repeat.set(6, 1); FX.beltTex = belt;
  add(co, new THREE.PlaneGeometry(1.4, 0.4), mat(0xffffff, { map: belt }), -0.05, 0.665, 0.0, false).rotation.x = -Math.PI / 2;
  add(co, box(0.32, 0.26, 0.04, 0.01), mat(0x111111), 0.55, 0.86, -0.15).rotation.x = -0.3;
  for (let i = 0; i < 3; i++) add(co, box(0.16, 0.16, 0.16, 0.02), mat(cols[i + 2]), -0.5 + i * 0.25, 0.76, 0);
  const cart = group(g, 0.6, FLOOR, -0.6); add(cart, box(0.6, 0.4, 0.4, 0.02), mat(0xb8bcc4, { m: 0.7, r: 0.3, t: true, o: 0.8 }), 0, 0.55, 0);
  for (const a of [-0.25, 0.25]) for (const b of [-0.15, 0.15]) add(cart, cyl(0.04, 0.04, 0.03, 10), mat(0x222222), a, 0.04, b).rotation.z = Math.PI / 2;
  add(cart, cyl(0.015, 0.015, 0.5, 6), mat(0xb8bcc4), 0.33, 0.85, 0).rotation.x = Math.PI / 2;
  for (let i = 0; i < 5; i++) add(cart, box(0.12, 0.15, 0.12, 0.02), mat(cols[i]), -0.2 + i * 0.1, 0.72, 0);
  const fr = group(g, -2.3, FLOOR, -0.3); add(fr, box(1.2, 0.5, 0.6, 0.02), mat(0x8a5a3b), 0, 0.25, 0);
  for (let i = 0; i < 18; i++) add(fr, sph(0.07, 10, 8), mat([0xe0483f, 0xf2c240, 0x3fb07a][i % 3]), -0.5 + (i % 6) * 0.2, 0.55, -0.15 + Math.floor(i / 6) * 0.15);
  slot(set, "checkout", 1.8, -2.05, { desk: [1.4, FLOOR + 0.68, -1.6] }); slot(set, "customer", 1.6, -0.9, { ry: Math.PI });
  slot(set, "aisle", -1.4, -1.55, { ry: 0.5 }); slot(set, "cart", 0.15, -0.55, { ry: 0.6 }); slot(set, "fruit", -2.3, 0.2, { ry: Math.PI });
  slot(set, "center", -0.3, -0.4); slot(set, "door", 2.8, -0.2, { ry: -0.8 });
  set.crowd = ["aisle", "center", "fruit", "cart"];
}

function buildAirport(S) {
  const [set, X] = newPlace("airport", { cams: { wide: { p: [PLACE_X.airport, 2.5, 9.4], l: [PLACE_X.airport, 1.5, -1.6] }, medium: { p: [PLACE_X.airport, 1.6, 6.8], l: [PLACE_X.airport, 1.2, -1.4] } },
    door: [PLACE_X.airport + 2.9, -0.2], outside: [PLACE_X.airport + 3.6, 0.4], interior: true });
  const g = room(X, 6.4, 3.4, 3.4, 0xe9ecf0, texTiles("#d7dbe0", "#cfd3d9", 8), { lights: [-2, 0, 2], floor: "marble" });
  const sky = canvasTex(256, 128, (x) => { const gr = x.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, "#6fb8ec"); gr.addColorStop(1, "#e7f3fb"); x.fillStyle = gr; x.fillRect(0, 0, 256, 128);
    x.fillStyle = "#9aa3ad"; x.fillRect(0, 110, 256, 18); });
  add(g, new THREE.PlaneGeometry(6.0, 2.1), mat(0xffffff, { map: sky, e: 0xffffff, ei: 0.5 }), 0, FLOOR + 1.75, -3.33, false);
  for (let i = 0; i <= 6; i++) add(g, box(0.06, 2.2, 0.06, 0.01), mat(0x4a4f57, { m: 0.6 }), -3 + i, FLOOR + 1.75, -3.3);
  const pl = group(scene, X, FLOOR + 2.2, -6); add(pl, new THREE.CapsuleGeometry(0.22, 2.4, 6, 12), mat(0xffffff), 0, 0, 0).rotation.z = Math.PI / 2;
  add(pl, box(0.5, 0.04, 2.6, 0.01), mat(0xffffff), 0.1, 0, 0); add(pl, box(0.4, 0.6, 0.04, 0.01), mat(0xe0483f), -1.25, 0.3, 0); FX.plane = pl;
  const board = canvasTex(512, 256, (x) => { x.fillStyle = "#111318"; x.fillRect(0, 0, 512, 256); x.font = "700 30px Inter"; const rows = [["ROME", "10:40", "ON TIME", "#3fd07a"], ["PARIS", "11:15", "DELAYED", "#ff5a4a"], ["LONDON", "11:50", "BOARDING", "#f2c240"], ["MADRID", "12:30", "ON TIME", "#3fd07a"]];
    rows.forEach((r, i) => { x.fillStyle = "#e8e8e8"; x.fillText(r[0], 20, 50 + i * 56); x.fillText(r[1], 220, 50 + i * 56); x.fillStyle = r[3]; x.fillText(r[2], 340, 50 + i * 56); }); });
  const bg2 = group(g, 1.7, FLOOR + 2.35, -1.4); bg2.rotation.y = -0.3;
  add(bg2, box(1.9, 0.98, 0.08, 0.02), mat(0x222428), 0, 0, 0);
  add(bg2, new THREE.PlaneGeometry(1.8, 0.9), new THREE.MeshBasicMaterial({ map: board }), 0, 0, 0.05, false);
  for (const [rx, rz] of [[-1.8, -1.9], [-1.8, -0.9]]) for (let i = 0; i < 4; i++) {
    add(g, box(0.48, 0.08, 0.45, 0.03), mat(0x3d6fe0), rx + i * 0.52 - 0.8, FLOOR + 0.45, rz); add(g, box(0.48, 0.45, 0.06, 0.03), mat(0x3d6fe0), rx + i * 0.52 - 0.8, FLOOR + 0.7, rz - 0.2);
    add(g, box(0.04, 0.45, 0.04, 0.01), mat(0x777777), rx + i * 0.52 - 0.8, FLOOR + 0.22, rz); }
  const desk2 = group(g, 1.6, FLOOR, -2.4); add(desk2, box(1.4, 1.0, 0.5, 0.03), mat(0x2f3a46), 0, 0.5, 0); signBoard(desk2, "GATE 7", 0, 1.35, 0.27, 1.0, "#f2c240", "#16161a");
  for (const [sx, c] of [[0.4, 0xe0483f], [-0.1, 0x3fb07a], [2.4, 0x2f4a7a]]) { const s2 = group(g, sx, FLOOR, -0.5); add(s2, box(0.36, 0.5, 0.22, 0.04), mat(c), 0, 0.25, 0); add(s2, cyl(0.01, 0.01, 0.3, 6), mat(0x333333), 0, 0.62, 0); }
  slot(set, "seat1", -2.08, -1.9, { seat: FLOOR + 0.49 }); slot(set, "seat2", -1.56, -1.9, { seat: FLOOR + 0.49 }); slot(set, "seat3", -2.08, -0.9, { seat: FLOOR + 0.49 });
  slot(set, "gate", 1.6, -2.85); slot(set, "board", 1.2, -0.7, { ry: Math.PI - 0.3 }); slot(set, "window", -0.3, -2.9, { ry: Math.PI }); slot(set, "center", 0.4, -0.2); slot(set, "door", 2.9, -0.2, { ry: -0.8 });
  set.crowd = ["seat2", "seat3", "window", "center"];
}

function buildCar(S) {
  const [set, X] = newPlace("car", { cams: { wide: { p: [PLACE_X.car + 2.2, 1.9, 4.6], l: [PLACE_X.car, 0.9, -0.4] }, medium: { p: [PLACE_X.car, 1.25, 2.6], l: [PLACE_X.car, 0.95, -0.5] } },
    door: [PLACE_X.car + 1.2, -0.5], outside: [PLACE_X.car + 2.2, -0.5] });
  const g = group(scene, X);
  const road = canvasTex(128, 256, (x) => { x.fillStyle = "#3e424b"; x.fillRect(0, 0, 128, 256); x.fillStyle = "#f3e7b4"; x.fillRect(60, 0, 8, 128); });
  road.wrapS = road.wrapT = THREE.RepeatWrapping; road.repeat.set(1, 12); FX.roadTex = road;
  add(scene, new THREE.PlaneGeometry(6, 120), mat(0xffffff, { map: road, r: 0.95 }), X, -0.32, -50, false).rotation.x = -Math.PI / 2;
  ground(X, 80, 120, 0x8fcf7a, null, -50, "grass").position.y = -0.33;
  FX.roadside = [];
  for (let i = 0; i < 16; i++) { const t = group(scene, X + (i % 2 ? 4.2 : -4.2) + R() - 0.5, -0.33, -6 - i * 5); add(t, cyl(0.1, 0.13, 1.6, 8), mat(0x7a5236), 0, 0.8, 0);
    add(t, sph(0.9, 14, 10), mat(0x5daa5a), 0, 2.1, 0); t.userData.z0 = t.position.z; FX.roadside.push(t); }
  const body = mat(0xe0483f, { r: 0.35, m: 0.2 }), dark = mat(0x26292f, { r: 0.7 });
  add(g, box(1.9, 0.5, 2.6, 0.12), body, 0, 0.05, -0.6);
  add(g, box(1.7, 0.55, 0.5, 0.06), dark, 0, 0.55, 0.35);
  add(g, box(1.72, 0.06, 0.6, 0.02), mat(0x1c1e22), 0, 0.84, 0.34);
  for (const sx of [-0.4, 0.4]) { add(g, box(0.55, 0.12, 0.55, 0.06), mat(0x3a3f47), sx, 0.38, -0.55); add(g, box(0.55, 0.75, 0.14, 0.06), mat(0x3a3f47), sx, 0.75, -0.85); add(g, box(0.3, 0.16, 0.12, 0.04), mat(0x3a3f47), sx, 1.22, -0.86); }
  const wheel = add(g, new THREE.TorusGeometry(0.17, 0.025, 8, 24), mat(0x16161a), -0.4, 0.92, 0.12); wheel.rotation.x = -0.9;
  add(g, box(0.12, 0.2, 0.012, 0.01), mat(0x111111), 0.12, 0.98, 0.22).rotation.x = -0.4;
  for (const sx of [-0.86, 0.86]) add(g, box(0.06, 0.9, 0.06, 0.02), body, sx, 1.2, 0.55).rotation.x = -0.35;
  add(g, box(1.8, 0.07, 0.07, 0.02), body, 0, 1.62, 0.38);
  add(g, box(1.8, 0.08, 1.7, 0.04), body, 0, 1.66, -0.4);
  for (const sx of [-0.86, 0.86]) add(g, box(0.06, 0.95, 0.06, 0.02), body, sx, 1.2, -1.5);
  add(g, box(1.7, 0.12, 0.08, 0.02), dark, 0, 1.55, 0.4);
  slot(set, "driver", -0.4, -0.5, { seat: 0.47 }); slot(set, "passenger", 0.4, -0.5, { seat: 0.47 }); slot(set, "center", 0.0, -0.4); slot(set, "door", 1.2, -0.5, { ry: -1.2 });
  for (const s of Object.values(set.slots)) s.floor = 0.2;
  set.crowd = [];
}

function buildCabin(S) {
  const [set, X] = newPlace("cabin", { cams: { wide: { p: [PLACE_X.cabin, 2.4, 11.5], l: [PLACE_X.cabin, 1.5, -1.2] }, medium: { p: [PLACE_X.cabin, 1.5, 7.0], l: [PLACE_X.cabin, 1.2, -1.0] } },
    door: [PLACE_X.cabin + 1.3, -0.2], outside: [PLACE_X.cabin + 2.6, 0.5], snow: true });
  ground(X, 70, 50, 0xf4f7fb, null, 0, "snow");
  const logs = canvasTex(256, 256, (x) => { for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? "#8a5a3b" : "#9a6845"; x.fillRect(0, i * 32, 256, 32); x.fillStyle = "rgba(0,0,0,.18)"; x.fillRect(0, i * 32 + 28, 256, 4); } });
  logs.wrapS = logs.wrapT = THREE.RepeatWrapping; logs.repeat.set(2, 2);
  const wood = canvasTex(256, 256, (x) => { for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? "#b5814f" : "#c48f5b"; x.fillRect(0, i * 32, 256, 32); } });
  wood.wrapS = wood.wrapT = THREE.RepeatWrapping; wood.repeat.set(2, 2);
  const g = cutaway(X, 4.0, 2.4, 2.5, 0xffffff, wood, "wood");
  g.children.filter((c) => c.geometry && c.geometry.type === "BoxGeometry" && c.geometry.parameters.height > 2).forEach((c) => (c.material = mat(0xffffff, { map: logs })));
  const sh = new THREE.Shape(); sh.moveTo(-2.4, 0); sh.lineTo(0, 1.2); sh.lineTo(2.4, 0); sh.lineTo(-2.4, 0);
  add(g, new THREE.ExtrudeGeometry(sh, { depth: 2.9, bevelEnabled: false }), mat(0x5a3a26), 0, FLOOR + 2.7, -2.65);
  add(g, new THREE.ExtrudeGeometry(sh, { depth: 2.95, bevelEnabled: false }), mat(0xffffff), 0, FLOOR + 2.85, -2.68).scale.set(0.98, 0.5, 1);
  const fp = group(g, -1.1, FLOOR, -2.15); add(fp, box(1.1, 1.0, 0.45, 0.03), mat(0x8d8a84), 0, 0.5, 0); add(fp, box(0.6, 0.5, 0.3, 0.02), mat(0x1c1c1c), 0, 0.35, 0.1);
  add(fp, box(0.5, 1.6, 0.35, 0.02), mat(0x8d8a84), 0, 1.75, -0.05);
  FX.fire = []; for (let i = 0; i < 3; i++) FX.fire.push(add(fp, new THREE.ConeGeometry(0.09 - i * 0.02, 0.32, 8), mat(0xff7a1a, { e: [0xff5a00, 0xff9a1a, 0xffd23f][i], ei: 1.6 }), -0.1 + i * 0.1, 0.32, 0.16, false));
  const fl = new THREE.PointLight(0xff9a3c, 1.4, 4, 1.6); fl.position.set(X - 1.1, FLOOR + 0.6, -1.6); scene.add(fl); FX.fireLight = fl;
  const so = sofa(0x9c2f2a, 1.5); so.position.set(X + 0.6, FLOOR, -1.95); scene.add(so);
  const rug = add(g, new THREE.CircleGeometry(0.9, 32), mat(0xe9c46a), 0.2, FLOOR + 0.006, -0.9, false); rug.rotation.x = -Math.PI / 2; rug.scale.set(1.4, 0.6, 1);
  const tree = group(g, 1.6, FLOOR, -0.6); pine(tree, 0, 0, 0.55);
  for (let i = 0; i < 10; i++) add(tree, sph(0.03, 8, 6), mat(0xffffff, { e: [0xff5a4a, 0xffd23f, 0x5ad8ff][i % 3], ei: 2 }), Math.cos(i * 2.1) * (0.3 - i * 0.02), 0.5 + i * 0.09, Math.sin(i * 2.1) * (0.3 - i * 0.02), false);
  for (const [x, z, s] of [[-4.2, -3.5, 1.3], [3.9, -4.2, 1.5], [-6.0, -6.5, 1.8], [5.8, -7.0, 1.6], [-3.0, -8.0, 2.0], [2.0, -9.0, 2.2]]) pine(scene, X + x, z, s, true);
  slot(set, "fireplace", -1.1, -1.35, { ry: 0.3 }); slot(set, "sofa", 0.35, -1.9, { seat: FLOOR + 0.47 }); slot(set, "sofa2", 0.85, -1.9, { seat: FLOOR + 0.47 });
  slot(set, "window", -0.3, -1.6); slot(set, "center", 0.0, -0.55); slot(set, "door", 1.3, -0.2, { ry: -0.6 });
  set.crowd = ["sofa2", "center", "window"];
}

function buildGym(S) {
  const [set, X] = newPlace("gym", { cams: { wide: { p: [PLACE_X.gym, 2.5, 9.0], l: [PLACE_X.gym, 1.4, -1.5] }, medium: { p: [PLACE_X.gym, 1.6, 6.6], l: [PLACE_X.gym, 1.2, -1.3] } },
    door: [PLACE_X.gym + 2.8, -0.2], outside: [PLACE_X.gym + 3.6, 0.4], interior: true });
  const g = room(X, 6.0, 3.2, 3.2, 0x2f3238, texTiles("#26282d", "#2c2f35", 8), { lights: [-2, 0, 2], ceilC: 0x1f2125, floor: "rubber" });
  add(g, new THREE.PlaneGeometry(4.2, 2.0), mat(0xcfe4ef, { m: 0.6, r: 0.08 }), -0.6, FLOOR + 1.4, -3.13, false);
  signBoard(g, S.business_name || "FIT ZONE", 1.9, FLOOR + 2.55, -3.1, 1.6, "#f2c240", "#16161a");
  for (const tx of [-2.3, -1.1]) { const tm = group(g, tx, FLOOR, -1.9); add(tm, box(0.6, 0.12, 1.4, 0.03), mat(0x1c1c20), 0, 0.12, 0);
    add(tm, box(0.5, 0.02, 1.2, 0.01), mat(0x3a3d44), 0, 0.19, 0); for (const sx of [-0.27, 0.27]) add(tm, box(0.05, 1.0, 0.05, 0.01), mat(0x888888, { m: 0.6 }), sx, 0.6, -0.6);
    add(tm, box(0.6, 0.3, 0.08, 0.02), mat(0x1c1c20), 0, 1.1, -0.62).rotation.x = 0.4; }
  const rack = group(g, 1.2, FLOOR, -2.7); add(rack, box(1.6, 0.06, 0.4, 0.01), mat(0x555555, { m: 0.5 }), 0, 0.5, 0); add(rack, box(1.6, 0.06, 0.4, 0.01), mat(0x555555, { m: 0.5 }), 0, 0.9, 0);
  for (let r = 0; r < 2; r++) for (let i = 0; i < 6; i++) { const db = group(rack, -0.65 + i * 0.26, 0.58 + r * 0.4, 0); add(db, cyl(0.025, 0.025, 0.26, 8), mat(0x999999, { m: 0.7 }), 0, 0, 0).rotation.z = Math.PI / 2;
    for (const s of [-0.11, 0.11]) add(db, cyl(0.07, 0.07, 0.06, 12), mat(0x1c1c20), s, 0, 0).rotation.z = Math.PI / 2; }
  const bench = group(g, 0.2, FLOOR, -1.3); add(bench, box(0.4, 0.1, 1.2, 0.04), mat(0xe0483f), 0, 0.45, 0); add(bench, box(0.06, 0.42, 0.06, 0.01), mat(0x555555), 0, 0.2, 0);
  for (let i = 0; i < 4; i++) add(g, sph(0.12, 12, 10), mat([0xf2c240, 0x3d7fe0, 0xe0483f, 0x3fb07a][i]), -2.6 + i * 0.3, FLOOR + 0.12, -0.4);
  const rd = group(g, 2.1, FLOOR, -1.0); add(rd, box(1.2, 0.68, 0.5, 0.03), mat(0xf2c240), 0, 0.34, 0); laptop(rd, 0.15, 0.7, -0.05);
  slot(set, "treadmill", -1.1, -1.85, { ry: 0 }); slot(set, "treadmill2", -2.3, -1.85); slot(set, "bench", 0.2, -1.3, { seat: FLOOR + 0.5 });
  slot(set, "rack", 1.2, -2.2, { ry: 0.3 }); slot(set, "reception", 2.1, -1.55); slot(set, "center", -0.4, -0.4); slot(set, "door", 2.8, -0.2, { ry: -0.8 });
  set.crowd = ["treadmill2", "rack", "center"];
}

function buildMarket(S) {
  const [set, X] = newPlace("market", { cams: { wide: { p: [PLACE_X.market, 2.5, 11.5], l: [PLACE_X.market, 1.4, -1.6] }, medium: { p: [PLACE_X.market, 1.55, 7.2], l: [PLACE_X.market, 1.1, -1.3] } },
    door: [PLACE_X.market + 3.4, 0.3], outside: [PLACE_X.market + 4.6, 0.5] });
  const cob = canvasTex(256, 256, (x) => { x.fillStyle = "#b9aa95"; x.fillRect(0, 0, 256, 256); for (let i = 0; i < 120; i++) { x.fillStyle = ["#a89a86", "#c4b6a1", "#9d8f7c"][i % 3]; x.beginPath(); x.ellipse(Math.random() * 256, Math.random() * 256, 12, 9, Math.random() * 3, 0, 7); x.fill(); } });
  cob.wrapS = cob.wrapT = THREE.RepeatWrapping; cob.repeat.set(14, 10);
  ground(X, 70, 50, 0xffffff, cob, 0, "cobble");
  const g = group(scene, X);
  const stallCols = ["#e0483f", "#3d7fe0", "#3fb07a"], goods = [[0xe0483f, 0xf2c240, 0x3fb07a], [0xf08a3c, 0xffffff, 0xe86fa3], [0x7b5cd6, 0x3fb07a, 0xf2c240]];
  for (let k = 0; k < 3; k++) {
    const s = group(g, -2.6 + k * 2.6, 0, -2.2);
    add(s, box(1.9, 0.85, 0.75, 0.03), mat(0xb98a5c), 0, 0.42, 0);
    for (const sx of [-0.9, 0.9]) add(s, cyl(0.04, 0.04, 2.3, 8), mat(0x6b4a2e), sx, 1.15, -0.3);
    const aw = add(s, new THREE.PlaneGeometry(2.1, 1.1), mat(0xffffff, { map: texStripes(stallCols[k], "#ffffff", 10), ds: true }), 0, 2.25, 0.05); aw.rotation.x = -1.0;
    for (let i = 0; i < 3; i++) { add(s, box(0.5, 0.18, 0.4, 0.02), mat(0x8a5a3b), -0.6 + i * 0.6, 0.94, 0.05);
      for (let j = 0; j < 6; j++) add(s, sph(0.07, 10, 8), mat(goods[k][i]), -0.75 + i * 0.6 + (j % 3) * 0.14, 1.08, -0.05 + Math.floor(j / 3) * 0.12); }
    signBoard(s, k === 1 ? (S.business_name || "Fresh & Co") : ["FRUIT", "", "BREAD"][k] || "FRUIT", 0, 1.75, 0.3, 1.3, "#ffffff", stallCols[k]);
  }
  for (let i = 0; i < 18; i++) { const x = -4 + i * 0.47, y = 2.75 - Math.sin((i / 17) * Math.PI) * 0.3; add(g, sph(0.045, 8, 6), mat(0xfff1c8, { e: 0xffd88a, ei: 1.8 }), x, y, -1.4, false); }
  for (const [x, z, s] of [[-5.5, -4.5, 1.2], [5.6, -4.8, 1.3]]) { const t = group(g, x, 0, z); t.scale.setScalar(s); add(t, cyl(0.08, 0.1, 1.4, 8), mat(0x7a5236), 0, 0.7, 0); add(t, sph(0.75, 14, 10), mat(0x5daa5a), 0, 1.8, 0); }
  slot(set, "stall1", -2.6, -2.8); slot(set, "stall2", 0.0, -2.8); slot(set, "stall3", 2.6, -2.8);
  slot(set, "buyer1", -2.6, -1.3, { ry: Math.PI }); slot(set, "buyer2", 0.1, -1.3, { ry: Math.PI }); slot(set, "center", 0.8, -0.4); slot(set, "door", 3.4, 0.3, { ry: -1.3 });
  for (const s of Object.values(set.slots)) s.floor = 0.0;
  set.crowd = ["center", "buyer2", "buyer1"];
}

function buildSpace(S) {
  const [set, X] = newPlace("space", { cams: { wide: { p: [PLACE_X.space, 2.3, 8.6], l: [PLACE_X.space, 1.4, -1.4] }, medium: { p: [PLACE_X.space, 1.6, 6.4], l: [PLACE_X.space, 1.2, -1.3] } },
    door: [PLACE_X.space + 2.6, -0.3], outside: [PLACE_X.space + 3.4, 0.3], interior: true });
  const pan = canvasTex(256, 256, (x) => { x.fillStyle = "#c9ced6"; x.fillRect(0, 0, 256, 256); x.strokeStyle = "#9aa2ad"; x.lineWidth = 4; for (let i = 0; i <= 256; i += 64) { x.strokeRect(i + 4, 4, 56, 248); } x.fillStyle = "#8d949c"; for (let i = 0; i < 4; i++) for (let k = 0; k < 8; k++) x.fillRect(i * 64 + 8, k * 32 + 8, 4, 4); });
  pan.wrapS = pan.wrapT = THREE.RepeatWrapping; pan.repeat.set(3, 2);
  const g = room(X, 5.6, 3.0, 3.0, 0xffffff, texTiles("#5a6270", "#4f5663", 8), { wallTex: pan, lightC: 0xcfe6ff, ceilC: 0x9aa2ad, floor: "metal" });
  const space = canvasTex(512, 256, (x) => { x.fillStyle = "#050816"; x.fillRect(0, 0, 512, 256); for (let i = 0; i < 260; i++) { x.fillStyle = `rgba(255,255,255,${Math.random()})`; x.fillRect(Math.random() * 512, Math.random() * 256, 2, 2); }
    const gr = x.createRadialGradient(380, 300, 20, 380, 300, 220); gr.addColorStop(0, "#5ad1ff"); gr.addColorStop(0.55, "#2a7bd6"); gr.addColorStop(1, "rgba(5,8,22,0)"); x.fillStyle = gr; x.beginPath(); x.arc(380, 320, 210, 0, 7); x.fill();
    x.fillStyle = "rgba(80,190,110,.7)"; x.beginPath(); x.ellipse(330, 200, 50, 26, 0.4, 0, 7); x.fill(); });
  FX.spaceTex = space;
  add(g, new THREE.PlaneGeometry(3.6, 1.6), new THREE.MeshBasicMaterial({ map: space }), 0, FLOOR + 1.75, -2.93, false);
  add(g, new THREE.TorusGeometry(1.0, 0.08, 10, 40), mat(0xdfe3e8, { m: 0.6, r: 0.3 }), 0, FLOOR + 1.75, -2.9).scale.set(1.9, 0.9, 1);
  for (const cx of [-1.6, 1.6]) { const c = group(g, cx, FLOOR, -1.7); add(c, box(1.2, 0.85, 0.6, 0.06), mat(0xdfe3e8, { m: 0.4, r: 0.4 }), 0, 0.42, 0);
    const sc = add(c, box(1.0, 0.35, 0.03, 0.01), mat(0x0b1a2a, { e: ACC.getHex(), ei: 0.7 }), 0, 1.05, -0.2); sc.rotation.x = -0.35;
    for (let i = 0; i < 6; i++) add(c, cyl(0.025, 0.025, 0.02, 10), mat(0x111111, { e: [0xff5a4a, 0x5ad8ff, 0x3fd07a][i % 3], ei: 1.6 }), -0.35 + i * 0.14, 0.87, 0.1, false);
    chair(g, cx, -1.05, Math.PI, 0xdfe3e8); }
  slot(set, "console1", -1.6, -1.05, { ry: Math.PI, seat: FLOOR + 0.49 }); slot(set, "console2", 1.6, -1.05, { ry: Math.PI, seat: FLOOR + 0.49 });
  slot(set, "window", 0.0, -2.2, { ry: 0 }); slot(set, "center", 0.0, -0.6); slot(set, "door", 2.6, -0.3, { ry: -0.8 });
  set.crowd = ["center", "window"];
}

function buildPhoneWorld(S) {
  const [set, X] = newPlace("phone", { cams: { wide: { p: [PLACE_X.phone, 2.6, 9.0], l: [PLACE_X.phone, 1.3, -1.4] }, medium: { p: [PLACE_X.phone, 1.7, 6.6], l: [PLACE_X.phone, 1.1, -1.4] } },
    door: [PLACE_X.phone + 2.6, -0.2], outside: [PLACE_X.phone + 3.4, 0.4], interior: true });
  const g = group(scene, X);
  const bgT = canvasTex(64, 512, (x) => { const gr = x.createLinearGradient(0, 0, 0, 512); gr.addColorStop(0, hex(ACC.clone().lerp(new THREE.Color(0xffffff), 0.55))); gr.addColorStop(1, hex(ACC.clone().lerp(new THREE.Color(0xffffff), 0.85))); x.fillStyle = gr; x.fillRect(0, 0, 64, 512); });
  add(g, new THREE.CylinderGeometry(10, 10, 14, 48, 1, true), new THREE.MeshBasicMaterial({ map: bgT, side: THREE.BackSide, fog: false }), 0, 6, 2, false);
  const scr = canvasTex(512, 1024, (x) => { x.fillStyle = "#f5f4f0"; x.fillRect(0, 0, 512, 1024); x.fillStyle = hex(ACC); x.fillRect(0, 0, 512, 120);
    x.fillStyle = "#fff"; x.font = "800 44px Inter"; x.fillText("Messages", 30, 80); });
  add(g, box(4.6, 0.2, 7.4, 0.4), mat(0x16161a, { r: 0.3 }), 0, 0.0, -2.6);
  add(g, new THREE.PlaneGeometry(4.3, 7.0), mat(0xffffff, { map: scr }), 0, 0.105, -2.6, false).rotation.x = -Math.PI / 2;
  FX.bubbles3d = [];
  for (let i = 0; i < 6; i++) { const mine = i % 2; const b = group(g, mine ? 0.7 : -0.7, 0.1, -5.2 + i * 0.85);
    add(b, box(2.2, 0.22, 0.6, 0.12), mat(mine ? ACC.getHex() : 0xe4e1db), 0, 0.11, 0);
    for (let k = 0; k < 3; k++) add(b, box(1.4 - k * 0.3, 0.02, 0.06, 0.01), mat(mine ? 0xffffff : 0x9a9a9a), -0.2, 0.23, -0.15 + k * 0.15, false);
    b.userData.y0 = 0.1; FX.bubbles3d.push(b); }
  const icons = [0xe0483f, 0x3fb07a, 0xf2c240, 0x7b5cd6];
  FX.appIcons = icons.map((c, i) => { const ic = add(g, box(0.5, 0.5, 0.5, 0.12), mat(c), -1.9 + i * 1.25, 2.6, -4.0); return ic; });
  const bell = group(g, 1.9, 1.9, -1.6); add(bell, sph(0.28, 16, 12), mat(0xf2c240, { m: 0.4, r: 0.35 }), 0, 0, 0).scale.set(1, 1.1, 1); add(bell, sph(0.24, 10, 8), mat(0xe0483f), 0.25, 0.25, 0.05).scale.setScalar(0.45); FX.bell = bell;
  slot(set, "left", -1.0, -1.2, { ry: 0.3 }); slot(set, "center", 0.0, -0.8); slot(set, "right", 1.0, -1.2, { ry: -0.3 }); slot(set, "bubble", -0.7, -2.7);
  slot(set, "door", 2.6, -0.2, { ry: -1.0 });
  for (const s of Object.values(set.slots)) s.floor = 0.12;
  set.slots.bubble.floor = 0.34;
  set.crowd = ["left", "right", "center"];
}

const PLACE_BUILDERS = { beach: buildBeach, rooftop: buildRooftop, kitchen: buildKitchen, supermarket: buildSupermarket, airport: buildAirport,
  car: buildCar, cabin: buildCabin, gym: buildGym, market: buildMarket, space: buildSpace, phone: buildPhoneWorld };

// weather: rain, snow, leaves (follow the camera)
function buildWeather() {
  const n = 700, rp = new Float32Array(n * 6);
  const rg = new THREE.BufferGeometry(); rg.setAttribute("position", new THREE.BufferAttribute(rp, 3));
  FX.rain3d = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xbfd8ee, transparent: true, opacity: 0.55 })); FX.rain3d.frustumCulled = false; FX.rain3d.visible = false; scene.add(FX.rain3d);
  FX.rainSeed = Array.from({ length: n }, () => [R(), R(), R()]);
  const sn = 900, sp = new Float32Array(sn * 3);
  const sg = new THREE.BufferGeometry(); sg.setAttribute("position", new THREE.BufferAttribute(sp, 3));
  FX.snow3d = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 0.05, map: iconTex("flake"), transparent: true, depthWrite: false })); FX.snow3d.frustumCulled = false; FX.snow3d.visible = false; scene.add(FX.snow3d);
  FX.snowSeed = Array.from({ length: sn }, () => [R(), R(), R(), R()]);
  FX.leaves = []; for (let i = 0; i < 40; i++) { const m = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.06), new THREE.MeshBasicMaterial({ color: [0xe0782a, 0xc9471e, 0xf2b33a][i % 3], side: THREE.DoubleSide }));
    m.visible = false; scene.add(m); FX.leaves.push(m); }
}
function updateWeather(kind, t) {
  const c = camera.position, l = FOCUS || new THREE.Vector3(c.x, 1, c.z - 6);
  FX.rain3d.visible = kind === "rain"; FX.snow3d.visible = kind === "snow"; FX.leaves.forEach((m) => (m.visible = kind === "leaves"));
  if (kind === "rain") { const a = FX.rain3d.geometry.attributes.position.array;
    FX.rainSeed.forEach(([u, v, w], i) => { const x = c.x - 5 + u * 10, z = l.z - 3 + w * (c.z - l.z + 4), y = 6 - ((t * 9 + v * 6) % 6.5);
      a.set([x, y, z, x - 0.03, y - 0.35, z], i * 6); }); FX.rain3d.geometry.attributes.position.needsUpdate = true; }
  if (kind === "snow") { const a = FX.snow3d.geometry.attributes.position.array;
    FX.snowSeed.forEach(([u, v, w, p], i) => { a.set([c.x - 5 + u * 10 + Math.sin(t * 0.8 + p * 9) * 0.25, 5.5 - ((t * 0.55 + v * 5.5) % 5.8), l.z - 3 + w * (c.z - l.z + 4)], i * 3); });
    FX.snow3d.geometry.attributes.position.needsUpdate = true; }
  if (kind === "leaves") FX.leaves.forEach((m, i) => { const ph = (i * 0.23) % 1; m.position.set(c.x - 3 + ((i * 1.37) % 6) + Math.sin(t * 1.3 + i) * 0.4, 4 - ((t * 0.6 + ph * 4) % 4.2), l.z + 0.5 + (i % 5) * 0.5);
    m.rotation.set(t * 2 + i, t * 1.5 + i * 0.5, t + i); });
}

function buildNeighbours() {
  const win = (c) => canvasTex(256, 512, (x, w, h) => { x.fillStyle = c; x.fillRect(0, 0, w, h);
    for (let r = 0; r < 5; r++) for (let k = 0; k < 3; k++) { x.fillStyle = "#cfe6f2"; x.fillRect(30 + k * 75, 40 + r * 95, 48, 60); x.fillStyle = "rgba(255,255,255,.5)"; x.fillRect(30 + k * 75, 40 + r * 95, 48, 8); } });
  const bld = (x, w, h, c) => { const b = add(scene, box(w, h, 2.4, 0.04), mat(0xffffff, { map: win(c) }), x, h / 2, -2.5);
    windowFacade(x, h / 2 + 0.1, -1.29, w - 0.2, h - 0.5, Math.max(2, Math.round(w / 1.2)), Math.max(3, Math.round(h / 1.1)), new THREE.Color(c)); return b; };
  bld(-6.0, 4.6, 4.4, "#e8cfa9"); bld(20.3, 3.6, 5.0, "#cfdfe9"); bld(33.5, 4.2, 4.2, "#e9d7e4"); bld(-20.5, 5, 5.6, "#dfe9cf");
  const far = ["#bcd8ee", "#cfe4f3", "#f0dcc8", "#d5e9d8", "#e9d5e6"];
  for (let i = 0; i < 26; i++) { const fh = 3.5 + R() * 6, fw = 2 + R() * 2.5, fx = -34 + i * 3.0 + R(), fz = -12 - R() * 6;
    add(scene, box(fw, fh, 2, 0.02), mat(0xffffff, { map: win(far[i % 5]), r: 1 }), fx, fh / 2, fz, false);
    windowFacade(fx, fh / 2 + 0.15, fz + 1.01, fw - 0.15, fh - 0.5, Math.max(2, Math.round(fw / 1.1)), Math.max(3, Math.round(fh / 1.0)), new THREE.Color(far[i % 5])); }
  for (const x of [3.9, 10.6, 17.9, 23.0, 30.4, -9.4]) tree(x, 0.32);
  for (const x of [-2.9, 5.7, 12.0, 22.3]) lamp(x);
}
function tree(x, z) {
  const g = group(scene, x, WALK, z);
  add(g, cyl(0.07, 0.1, 1.3, 10), mat(0x7a5236), 0, 0.65, 0);
  const lm = [mat(0x5daa5a), mat(0x6bb964), mat(0x4f9a50)];
  [[0, 1.65, 0, 0.62], [-0.38, 1.4, 0.05, 0.42], [0.4, 1.45, -0.05, 0.45], [0, 2.05, 0, 0.42]].forEach(([a, b, c, r], i) => add(g, sph(r, 18, 12), lm[i % 3], a, b, c));
}
function lamp(x) {
  const g = group(scene, x, WALK, 0.85);
  add(g, cyl(0.04, 0.05, 2.6, 10), mat(0x2f3a36, { m: 0.4 }), 0, 1.3, 0);
  night.lamps.push(add(g, sph(0.12, 14, 10), mat(0xfff7e0, { e: 0xffe6b0, ei: 0.3 }), 0, 2.66, 0));
  lightShaft(g, 0, 2.62, 0, 2.6, 0.9, 0xffd9a0, 0.22, true);
}

// ------------------------------------------------------------------ FX props
const _tx = {};
function iconTex(kind) {
  if (_tx[kind]) return _tx[kind];
  _tx[kind] = canvasTex(256, 256, (x) => {
    x.textAlign = "center"; x.textBaseline = "middle";
    if (kind === "bulb") { x.fillStyle = "rgba(255,220,80,.35)"; x.beginPath(); x.arc(128, 110, 110, 0, 7); x.fill(); x.fillStyle = "#ffd23f"; x.beginPath(); x.arc(128, 105, 62, 0, 7); x.fill();
      x.fillStyle = "#8d8d8d"; x.fillRect(100, 160, 56, 44); x.strokeStyle = "#fff6c8"; x.lineWidth = 10; x.beginPath(); x.arc(110, 90, 26, 3.6, 4.6); x.stroke(); }
    else if (kind === "bill") { x.fillStyle = "#3fae6a"; rr(x, 20, 70, 216, 116, 14); x.fill(); x.strokeStyle = "#cdeed7"; x.lineWidth = 8; rr(x, 34, 84, 188, 88, 10); x.stroke();
      x.fillStyle = "#e6fff0"; x.font = "800 72px Inter"; x.fillText("$", 128, 132); }
    else if (kind === "spark") { x.fillStyle = "#ffd23f"; x.beginPath(); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, r = i % 2 ? 34 : 110; x.lineTo(128 + Math.cos(a) * r, 128 + Math.sin(a) * r); } x.fill(); }
    else if (kind === "steam") { const g = x.createRadialGradient(128, 128, 10, 128, 128, 120); g.addColorStop(0, "rgba(255,255,255,.55)"); g.addColorStop(1, "rgba(255,255,255,0)"); x.fillStyle = g; x.fillRect(0, 0, 256, 256); }
    else if (kind === "flake") { const g = x.createRadialGradient(128, 128, 4, 128, 128, 120); g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.4, "rgba(255,255,255,.8)"); g.addColorStop(1, "rgba(255,255,255,0)"); x.fillStyle = g; x.fillRect(0, 0, 256, 256); }
    else if (kind === "clock") { x.fillStyle = "#fff"; x.beginPath(); x.arc(128, 128, 100, 0, 7); x.fill(); x.strokeStyle = "#16161a"; x.lineWidth = 14; x.stroke();
      x.lineCap = "round"; x.beginPath(); x.moveTo(128, 128); x.lineTo(128, 60); x.moveTo(128, 128); x.lineTo(176, 150); x.stroke(); }
  });
  return _tx[kind];
}
function buildFX() {
  FX.bills = []; for (let i = 0; i < 26; i++) FX.bills.push(sprite(iconTex("bill"), 0.32, 0.32));
  FX.confetti = []; const cg = new THREE.PlaneGeometry(0.06, 0.1);
  for (let i = 0; i < 70; i++) { const m = new THREE.Mesh(cg, new THREE.MeshBasicMaterial({ color: [0xe0483f, 0x3d7fe0, 0xf2c240, 0x3fb07a, 0xe86fa3, ACC.getHex()][i % 6], side: THREE.DoubleSide }));
    m.visible = false; scene.add(m); FX.confetti.push(m); }
  FX.bulb = sprite(iconTex("bulb"), 0.42, 0.42);
  FX.sparks = []; for (let i = 0; i < 6; i++) FX.sparks.push(sprite(iconTex("spark"), 0.2, 0.2));
  FX.floatClock = sprite(iconTex("clock"), 0.5, 0.5);
  const rc = group(scene); for (let k = 0; k < 4; k++) add(rc, sph(0.17 + (k % 2) * 0.05, 14, 10), mat(0x6f7785, { r: 1 }), -0.2 + k * 0.14, (k % 2) * 0.06, 0, false);
  const drops = []; for (let i = 0; i < 12; i++) drops.push(add(rc, new THREE.BoxGeometry(0.012, 0.12, 0.012), mat(0x7cc6ee, { e: 0x7cc6ee, ei: 0.3 }), -0.25 + (i % 6) * 0.1, -0.3, (i % 2) * 0.05, false));
  rc.userData.drops = drops; rc.visible = false; FX.rain = rc;
  const pp = group(scene); for (let i = 0; i < 40; i++) { const s = add(pp, new THREE.BoxGeometry(0.26, 0.014, 0.34), mat(i % 4 ? 0xfafaf5 : 0xf1ead2), Math.sin(i * 1.7) * 0.025, i * 0.016, Math.cos(i * 2.3) * 0.025, false); s.rotation.y = Math.sin(i * 3.1) * 0.25; }
  pp.visible = false; FX.papers = pp;
  const bp = group(scene); const bm = mat(0xc89b63, { r: 0.85 });
  [[0, 0, 0], [0.45, 0, 0.05], [-0.45, 0, -0.03], [0.2, 0.36, 0], [-0.22, 0.36, 0.02], [0, 0.72, 0], [0.62, 0.36, -0.1], [-0.6, 0.36, 0.08]].forEach(([x, y, z]) => add(bp, box(0.42, 0.34, 0.4, 0.02), bm, x, y + 0.17, z));
  bp.visible = false; FX.boxes = bp;
  FX.msgs = []; for (let i = 0; i < 6; i++) FX.msgs.push(sprite(bubbleTex("msg"), 0.3, 0.3));
}

// ------------------------------------------------------------------ characters
const SKINS = [0xf2c9a5, 0xe3b08a, 0xc68a62, 0x9a6643, 0xf6d6bd, 0xd9a07a];
const COLORS = { red: 0xe0483f, blue: 0x3d7fe0, green: 0x3fb07a, yellow: 0xf2c240, orange: 0xf08a3c, purple: 0x7b5cd6, pink: 0xe86fa3,
  teal: 0x2bb3a3, black: 0x2b2b30, white: 0xf3f1ec, gray: 0x8d949c, navy: 0x2f4a7a, brown: 0x8a5a3b };
const HAIRS = [0x2a1d17, 0x3b2a1f, 0x14110f, 0x6b4428, 0xb07a45, 0x9a9a9a];
const STYLES = ["short", "curly", "bun", "long", "bald"];

let _blob = null;
function makeChar(o) {
  if (REAL_HUMANS()) return makeHuman(o);
  const LEGO = MODE === "lego";
  if (LEGO) o = { ...o, skin: 0xf2cd37 };
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body); scene.add(root);
  if (!_blob) _blob = canvasTex(128, 128, (x) => { const g = x.createRadialGradient(64, 64, 4, 64, 64, 62); g.addColorStop(0, "rgba(20,16,12,.55)"); g.addColorStop(1, "rgba(20,16,12,0)"); x.fillStyle = g; x.fillRect(0, 0, 128, 128); });
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62), new THREE.MeshBasicMaterial({ map: _blob, transparent: true, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2; blob.visible = false; scene.add(blob);
  const skin = mat(o.skin, { r: 0.6 }), shirt = mat(o.shirt, { r: 0.85 }), pants = mat(o.pants ?? 0x2f3644), shoe = mat(0x1d1d22, { r: 0.5 }), hairM = mat(o.hair, { r: 0.9 });
  const legs = [];
  for (const s of [-1, 1]) { const p = group(body, s * 0.075, 0.32, 0);
    if (LEGO) { add(p, box(0.135, 0.3, 0.17, 0.015), pants, 0, -0.17, 0.01); } else { add(p, new THREE.CapsuleGeometry(0.06, 0.16, 4, 10), pants, 0, -0.14, 0); add(p, box(0.11, 0.07, 0.17, 0.03), shoe, 0, -0.29, 0.03); }
    legs.push(p); }
  if (LEGO) { const tor = add(body, new THREE.CylinderGeometry(0.15, 0.21, 0.34, 4), shirt, 0, 0.5, 0); tor.rotation.y = Math.PI / 4; tor.scale.set(1, 1, 0.62); add(body, box(0.3, 0.05, 0.19, 0.01), pants, 0, 0.32, 0); }
  else { const torso = add(body, new THREE.CapsuleGeometry(0.165, 0.13, 6, 16), shirt, 0, 0.5, 0); torso.scale.set(1, 1, 0.8); }
  if (o.extra === "apron") add(body, box(0.26, 0.3, 0.03, 0.02), mat(0xf7f7f2), 0, 0.45, 0.125);
  if (o.extra === "tie") { add(body, box(0.05, 0.2, 0.02, 0.01), mat(0xc0392b), 0, 0.52, 0.14); add(body, box(0.18, 0.05, 0.03, 0.01), mat(0xf3f1ec), 0, 0.63, 0.12); }
  const arms = [];
  for (const s of [-1, 1]) { const p = group(body, s * 0.2, 0.6, 0); add(p, new THREE.CapsuleGeometry(0.047, 0.15, 4, 10), shirt, 0, -0.1, 0); add(p, sph(0.052, 12, 10), skin, 0, -0.22, 0); arms.push(p); }
  const head = group(body, 0, 0.86, 0);
  const headM = skin.clone();
  if (LEGO) { add(head, new THREE.CylinderGeometry(0.2, 0.2, 0.3, 28), headM, 0, 0.02, 0); add(head, new THREE.CylinderGeometry(0.09, 0.09, 0.07, 20), headM, 0, 0.2, 0); }
  else { add(head, sph(0.215, 28, 20), headM, 0, 0.02, 0); for (const s of [-1, 1]) add(head, sph(0.05, 10, 8), headM, s * 0.21, 0.0, 0); add(head, sph(0.03, 10, 8), headM, 0, -0.005, 0.212); }
  const eyeM = mat(0x15151a, { r: 0.25 });
  for (const s of [-1, 1]) { add(head, sph(0.03, 12, 10), eyeM, s * 0.078, 0.035, 0.192, false); add(head, sph(0.009, 6, 6), mat(0xffffff, { e: 0xffffff, ei: 0.6 }), s * 0.078 + 0.01, 0.047, 0.218, false); }
  const brows = [-1, 1].map((s) => add(head, box(0.075, 0.018, 0.02, 0.008), hairM, s * 0.078, 0.1, 0.198, false));
  if (!LEGO) for (const s of [-1, 1]) add(head, sph(0.032, 10, 8), mat(0xf29a8f, { r: 0.9, t: true, o: 0.55 }), s * 0.12, -0.04, 0.178, false).scale.set(1, 0.6, 0.4);
  const mouth = add(head, new THREE.TorusGeometry(0.045, 0.012, 8, 18, Math.PI), mat(0x6e2b2b, { r: 0.6 }), 0, -0.075, 0.2, false);
  if (o.style !== "bald") { const cap = add(head, new THREE.SphereGeometry(0.228, 28, 14, 0, Math.PI * 2, 0, 1.3), hairM, 0, 0.03, -0.012); cap.rotation.x = -0.32; }
  else add(head, new THREE.SphereGeometry(0.222, 24, 12, 0, Math.PI * 2, Math.PI * 0.45, 0.5), hairM, 0, 0.02, -0.02).rotation.x = -0.6;
  if (o.style === "curly") for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; add(head, sph(0.075, 10, 8), hairM, Math.cos(a) * 0.15, 0.17 + (i % 2) * 0.03, Math.sin(a) * 0.13 - 0.02); }
  if (o.style === "bun") add(head, sph(0.095, 14, 10), hairM, 0, 0.24, -0.1);
  if (o.style === "long") { const l = add(head, new THREE.CapsuleGeometry(0.17, 0.18, 4, 14), hairM, 0, -0.1, -0.08); l.scale.set(1.18, 1, 0.75); }
  if (o.beard) { add(head, new THREE.SphereGeometry(0.222, 24, 12, 0, Math.PI * 2, Math.PI * 0.56, Math.PI * 0.36), hairM, 0, 0.0, 0.01).rotation.x = 0.15; mouth.position.z = 0.215; }
  if (o.extra === "glasses") { const gm = mat(0x16161a); for (const s of [-1, 1]) add(head, new THREE.TorusGeometry(0.045, 0.008, 6, 20), gm, s * 0.078, 0.035, 0.205, false); add(head, new THREE.BoxGeometry(0.06, 0.008, 0.008), gm, 0, 0.04, 0.21, false); }
  if (o.extra === "cap") { add(head, new THREE.SphereGeometry(0.232, 24, 12, 0, Math.PI * 2, 0, 1.1), mat(0xe0483f), 0, 0.04, 0); add(head, box(0.22, 0.02, 0.16, 0.01), mat(0xe0483f), 0, 0.12, 0.22); }
  const phone = group(body, 0, 0.5, 0.24); phone.rotation.x = -0.7;
  add(phone, box(0.09, 0.16, 0.014, 0.012), mat(0x1c1c20, { r: 0.3 }), 0, 0, 0, false);
  const pscreen = add(phone, new THREE.PlaneGeometry(0.076, 0.142), mat(0x0f2a20, { e: ACC.getHex(), ei: 1.0 }), 0, 0, 0.008, false);
  const handset = add(arms[1], box(0.05, 0.16, 0.05, 0.02), mat(0x9c2f2a), 0.0, -0.26, 0.04, false);
  const carry = add(body, box(0.36, 0.28, 0.32, 0.02), mat(0xc89b63, { r: 0.85 }), 0, 0.55, 0.3);
  const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ depthWrite: false, depthTest: false })); bubble.renderOrder = 10; root.add(bubble);
  const say = new THREE.Sprite(new THREE.SpriteMaterial({ depthWrite: false, depthTest: false })); say.renderOrder = 11; root.add(say);
  const c = { root, body, legs, arms, head, headM, skin: new THREE.Color(o.skin), brows, mouth, phone, pscreen, handset, carry, bubble, say, blob, ph: R() * 6 };
  chars.push(c); return c;
}

function buildCast(S) {
  for (const [i, c] of (S.cast || []).entries()) {
    const L = c.look || {}, h = hash(c.id || i);
    CAST[c.id] = makeChar({ skin: SKINS[(Number.isInteger(L.skin) ? L.skin : h) % SKINS.length], shirt: COLORS[L.shirt] ?? Object.values(COLORS)[h % 9],
      hair: HAIRS[(h >> 3) % HAIRS.length], style: STYLES.includes(L.hair) ? L.hair : STYLES[(h >> 5) % 4], beard: L.beard ?? ((h >> 7) % 4 === 0),
      extra: L.extra, pants: COLORS[L.pants] ?? 0x2f3644 });
  }
  const shirts = [0x7b5cd6, 0x3d7fe0, 0xf08a3c, 0xf2c240, 0xe0483f, 0x3fb07a, 0xe86fa3, 0x2bb3a3];
  for (let i = 0; i < 6; i++) crowd.push(makeChar({ skin: SKINS[(i * 2 + 1) % SKINS.length], shirt: shirts[(i + 3) % shirts.length], hair: HAIRS[i % 5], style: STYLES[i % 4] }));
}

const _bub = {};
function bubbleTex(kind) {
  if (_bub[kind]) return _bub[kind];
  _bub[kind] = canvasTex(256, 256, (x) => {
    x.fillStyle = "rgba(0,0,0,.12)"; rr(x, 30, 34, 196, 160, 60); x.fill();
    x.fillStyle = "#ffffff"; rr(x, 26, 24, 196, 160, 60); x.fill();
    x.beginPath(); x.moveTo(78, 176); x.lineTo(64, 224); x.lineTo(118, 180); x.fill();
    x.textAlign = "center"; x.textBaseline = "middle";
    const sym = (s, c, size = 120) => { x.fillStyle = c; x.font = `800 ${size}px Inter`; x.fillText(s, 124, 112); };
    if (kind === "?") sym("?", "#3d7fe0"); else if (kind === "!") sym("!", "#f08a3c");
    else if (kind === "zzz") sym("zzz", "#7b5cd6", 76); else if (kind === "$") sym("$", "#3fae6a");
    else if (kind === "check") { x.strokeStyle = hex(ACC); x.lineWidth = 22; x.lineCap = "round"; x.beginPath(); x.moveTo(78, 108); x.lineTo(112, 140); x.lineTo(172, 76); x.stroke(); }
    else if (kind === "heart") { x.fillStyle = "#e8455a"; x.beginPath(); x.moveTo(124, 160); x.bezierCurveTo(30, 100, 70, 30, 124, 78); x.bezierCurveTo(178, 30, 218, 100, 124, 160); x.fill(); }
    else if (kind === "angry") { x.strokeStyle = "#e0453a"; x.lineWidth = 16; x.lineCap = "round"; for (const [a, b] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { x.beginPath(); x.moveTo(124 + a * 18, 104 + b * 18); x.quadraticCurveTo(124 + a * 50, 104 + b * 8, 124 + a * 52, 104 + b * 46); x.stroke(); } }
    else if (kind === "msg") { x.fillStyle = hex(ACC); rr(x, 64, 70, 120, 80, 26); x.fill(); x.fillStyle = "#fff"; for (let i = 0; i < 3; i++) { x.beginPath(); x.arc(96 + i * 28, 110, 9, 0, 7); x.fill(); } }
    else if (kind === "idea") { x.fillStyle = "#ffd23f"; x.beginPath(); x.arc(124, 98, 46, 0, 7); x.fill(); x.fillStyle = "#8d8d8d"; x.fillRect(104, 136, 40, 24); }
    else if (kind === "clock") { x.strokeStyle = "#16161a"; x.lineWidth = 12; x.beginPath(); x.arc(124, 104, 52, 0, 7); x.stroke(); x.beginPath(); x.moveTo(124, 104); x.lineTo(124, 70); x.moveTo(124, 104); x.lineTo(150, 118); x.stroke(); }
    else if (kind === "sweat") { x.fillStyle = "#7cc6ee"; x.beginPath(); x.moveTo(124, 50); x.quadraticCurveTo(170, 120, 124, 150); x.quadraticCurveTo(78, 120, 124, 50); x.fill(); }
    else sym(String(kind).slice(0, 2), "#16161a", 100);
  });
  return _bub[kind];
}
const _say = {};
function sayTex(text, think) {
  const key = (think ? "T|" : "S|") + text;
  if (_say[key]) return _say[key];
  const c = document.createElement("canvas"), x = c.getContext("2d");
  x.font = "800 46px Inter"; const words = String(text).split(/\s+/); const lines = []; let cur = "";
  for (const w of words) { const n = (cur + " " + w).trim(); if (x.measureText(n).width > 380 && cur) { lines.push(cur); cur = w; } else cur = n; }
  if (cur) lines.push(cur);
  const tw = Math.max(...lines.map((l) => x.measureText(l).width)), W2 = Math.ceil(tw + 74), H2 = lines.length * 54 + 56 + 40;
  c.width = W2; c.height = H2; const y = c.getContext("2d");
  y.fillStyle = "rgba(0,0,0,.14)"; rr(y, 6, 10, W2 - 10, H2 - 46, 34); y.fill();
  y.fillStyle = think ? "#eef2ff" : "#ffffff"; rr(y, 2, 2, W2 - 10, H2 - 46, 34); y.fill();
  if (think) { y.beginPath(); y.arc(W2 / 2, H2 - 30, 13, 0, 7); y.fill(); y.beginPath(); y.arc(W2 / 2 - 14, H2 - 10, 8, 0, 7); y.fill(); }
  else { y.beginPath(); y.moveTo(W2 / 2 - 22, H2 - 48); y.lineTo(W2 / 2 - 6, H2 - 4); y.lineTo(W2 / 2 + 22, H2 - 48); y.fill(); }
  y.font = "800 46px Inter"; y.fillStyle = "#16161a"; y.textBaseline = "top"; lines.forEach((l, i) => y.fillText(l, 35, 24 + i * 54));
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.userData = { w: W2, h: H2 }; _say[key] = t; return t;
}

// ------------------------------------------------------------------ poses
function put(c, o) {
  c.root.visible = true;
  c.blob.visible = MODE !== "flat"; c.blob.position.set(o.x, (o.y ?? FLOOR) + 0.006, o.z);
  c.root.position.set(o.x, o.y ?? FLOOR, o.z); c.root.rotation.set(0, o.ry ?? 0, 0); c.root.scale.setScalar(o.scale ?? 1);
  const t = o.t ?? 0, p = o.pose || "stand";
  c.body.position.set(0, 0, 0); c.body.rotation.set(0, 0, 0); c.head.rotation.set(0, 0, 0);
  c.legs.forEach((l) => l.rotation.set(0, 0, 0)); c.arms.forEach((a, i) => a.rotation.set(0, 0, (i ? 1 : -1) * 0.1));
  c.phone.visible = false; c.handset.visible = false; c.carry.visible = false;
  c.mouth.rotation.set(0, 0, c.real ? 0 : Math.PI); c.mouth.scale.set(1, 1, 1); c.mouth.position.y = c.mouthY ?? -0.075;
  const breath = Math.sin(t * 2.4 + c.ph) * 0.01;
  const moving = p === "walk" || p === "run";
  const inCar = Math.abs(o.x - PLACE_X.car) < 1;   // nobody stands up inside a car
  const seated = o.seat !== undefined && o.seat !== null && !moving && (p !== "celebrate" || inCar);
  if (moving) {
    const f = p === "run" ? 17 : 11, s = Math.sin(t * f + c.ph), a = p === "run" ? 0.9 : 0.65;
    c.legs[0].rotation.x = s * a; c.legs[1].rotation.x = -s * a; c.arms[0].rotation.x = -s * a * 0.85; c.arms[1].rotation.x = s * a * 0.85;
    c.body.position.y = Math.abs(Math.cos(t * f + c.ph)) * (p === "run" ? 0.06 : 0.035); c.body.rotation.x = p === "run" ? 0.18 : 0.06;
  } else if (seated) {
    c.root.position.y = o.seat - 0.27; c.legs.forEach((l) => (l.rotation.x = -1.35)); c.body.position.y = breath;
  } else c.body.position.y = breath;
  if (p === "phone") { c.arms.forEach((a, i) => { a.rotation.x = -1.05; a.rotation.z = (i ? -1 : 1) * 0.35; }); c.phone.visible = true; c.head.rotation.x = 0.28; c.pscreen.material.emissiveIntensity = 0.8 + 0.4 * Math.sin(t * 6); }
  if (p === "call") { c.arms[1].rotation.set(-0.3, 0, 2.55); c.handset.visible = true; c.head.rotation.z = -0.15; c.head.rotation.y = Math.sin(t * 2) * 0.1; c.mouth.scale.y = 1 + Math.abs(Math.sin(t * 12)) * 0.6; }
  if (p === "type") { c.arms.forEach((a, i) => { a.rotation.x = -1.25 + Math.sin(t * 22 + i * 1.7) * 0.08; a.rotation.z = (i ? -1 : 1) * 0.2; }); c.head.rotation.x = 0.18; }
  if (p === "work") { c.arms[1].rotation.x = -1.0 + Math.sin(t * (o.fast ? 16 : 8)) * 0.3; c.arms[0].rotation.x = -0.7 + Math.sin(t * (o.fast ? 14 : 6) + 1) * 0.15; c.head.rotation.x = 0.15; c.body.rotation.y = Math.sin(t * 2) * 0.06; }
  if (p === "talk") { c.arms[1].rotation.x = -0.5 + Math.sin(t * 5) * 0.25; c.arms[1].rotation.z = 0.5; c.arms[0].rotation.x = -0.3 + Math.sin(t * 4 + 1) * 0.15; c.head.rotation.y = Math.sin(t * 1.8) * 0.12; c.mouth.scale.y = 1 + Math.abs(Math.sin(t * 14)) * 0.8; }
  if (p === "wave") c.arms[1].rotation.z = 2.5 + Math.sin(t * 10) * 0.35;
  if (p === "point") { c.arms[1].rotation.x = -1.45; c.arms[1].rotation.z = 0.2; }
  if (p === "carry") { c.arms.forEach((a, i) => { a.rotation.x = -1.2; a.rotation.z = (i ? -1 : 1) * 0.15; }); c.carry.visible = true; }
  if (p === "celebrate") { const j = inCar ? 0 : Math.abs(Math.sin(t * 7)); c.root.position.y += j * 0.22; c.arms[0].rotation.z = -2.6 + Math.sin(t * 7) * 0.2; c.arms[1].rotation.z = 2.6 - Math.sin(t * 7) * 0.2; c.legs[0].rotation.x = -j * 0.4; c.legs[1].rotation.x = -j * 0.3; }
  if (p === "facepalm") { c.arms[1].rotation.set(-2.2, 0, 0.75); c.head.rotation.x = 0.35; c.head.rotation.y = Math.sin(t * 3) * 0.15; }
  if (p === "sleep") { c.head.rotation.z = 0.35; c.head.rotation.x = 0.25; c.body.rotation.z = 0.05; }
  if (p === "shrug") { const k = Math.abs(Math.sin(t * 2.5)); c.arms.forEach((a, i) => { a.rotation.z = (i ? 1 : -1) * (0.9 + k * 0.3); a.rotation.x = -0.4; }); c.head.rotation.z = 0.12; }
  if (p === "panic") { c.arms.forEach((a, i) => { a.rotation.z = (i ? 1 : -1) * (2.4 + Math.sin(t * 18 + i) * 0.3); }); c.body.position.x = Math.sin(t * 30) * 0.015; }
  if (p === "carry" && moving) c.carry.visible = true;
  if (c.real) realPose(c, p, t, moving, seated, o);
  // emotion
  const e = o.emo || "neutral";
  const bY = c.browY ?? 0.1, fs = c.fs ?? 1, b0 = c.real ? 0.1 : 0;
  c.headM.color.copy(c.skin); c.brows[0].rotation.z = b0; c.brows[1].rotation.z = -b0; c.brows.forEach((b) => (b.position.y = bY));
  if (e === "happy" || e === "proud" || e === "excited") { c.mouth.scale.x = c.real ? 1.18 : 1.3; c.mouth.scale.y = Math.max(c.mouth.scale.y, c.real ? 1.25 : 1.5); c.brows.forEach((b) => (b.position.y = bY + 0.015 * fs)); }
  if (e === "sad" || e === "angry" || e === "stressed" || e === "tired") { if (!c.real) c.mouth.rotation.z = 0; c.mouth.position.y = (c.mouthY ?? -0.075) - 0.035 * fs * (c.real ? 0.3 : 1); c.mouth.scale.x = 0.9; c.mouth.scale.y = Math.min(c.mouth.scale.y, 0.7); }
  if (e === "angry") { c.headM.color.copy(c.skin).lerp(new THREE.Color(0xe2493c), clamp(o.emoK ?? 1) * (c.real ? 0.3 : 0.6)); c.brows[0].rotation.z = -0.5; c.brows[1].rotation.z = 0.5; if (c.real) c.brows.forEach((b) => (b.position.y = bY - 0.004)); }
  if (e === "sad" || e === "stressed" || e === "tired") { c.brows[0].rotation.z = 0.35; c.brows[1].rotation.z = -0.35; }
  if (e === "surprised" || e === "confused") { c.mouth.scale.set(c.real ? 0.75 : 0.55, c.real ? 2.4 : 1.6, 1); c.brows.forEach((b) => (b.position.y = bY + 0.025 * fs)); if (e === "confused") c.brows[0].rotation.z = 0.3; }
  if (o.shake) c.head.rotation.y = Math.sin(t * 14) * 0.25;
  // bubble (icon) and speech / thought
  const yTop = c.real ? c.top : seated ? 1.2 : 1.36;
  if (o.bubble) { const k = eob(o.bk ?? 1); c.bubble.visible = k > 0.01; c.bubble.material.map = bubbleTex(o.bubble); c.bubble.material.needsUpdate = true;
    const s = 0.34 * k * (1 + 0.04 * Math.sin(t * 5)); c.bubble.scale.set(s, s, 1); c.bubble.position.set(-0.22, yTop + Math.sin(t * 3) * 0.02, 0); }
  else c.bubble.visible = false;
  if (o.say) { const k = eob(o.sk ?? 1); const tex = sayTex(o.say, o.think); c.say.visible = k > 0.01; c.say.material.map = tex; c.say.material.needsUpdate = true;
    const sw = tex.userData.w / 340 * SAY_K, sh = tex.userData.h / 340 * SAY_K; c.say.scale.set(sw * k, sh * k, 1); c.say.center.set(0.5, 0.0);
    c.say.position.set(0, yTop + 0.06 + (o.bubble ? 0.3 : 0), 0.1); }
  else c.say.visible = false;
}

function walkPath(pts, k) {
  const seg = []; let tot = 0;
  for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(l); tot += l; }
  let d = clamp(k) * tot;
  for (let i = 0; i < seg.length; i++) {
    if (d <= seg[i] || i === seg.length - 1) { const f = seg[i] ? clamp(d / seg[i]) : 1, a = pts[i], b = pts[i + 1];
      return { x: lerp(a[0], b[0], f), z: lerp(a[1], b[1], f), y: lerp(a[2] ?? FLOOR, b[2] ?? FLOOR, f), ry: Math.atan2(b[0] - a[0], b[1] - a[1]) }; }
    d -= seg[i];
  }
  const e = pts[pts.length - 1]; return { x: e[0], z: e[1], y: e[2] ?? FLOOR, ry: 0 };
}

// ------------------------------------------------------------------ world state per frame
function setSky(time) {
  const N = time === "night", S = time === "sunset";
  skyMat.uniforms.top.value.set(N ? 0x0e1a3a : S ? 0x5b7fc4 : 0x6fb8ec); skyMat.uniforms.bottom.value.set(N ? 0x3a3f74 : S ? 0xffc59a : 0xeaf5fb);
  scene.fog.color.set(N ? 0x2b3160 : S ? 0xf3cdb4 : 0xe3f0f8);
  hemi.intensity = N ? 0.45 : 1.35; hemi.color.set(N ? 0x8fa0ff : S ? 0xffe0c8 : 0xe6f3ff);
  sun.intensity = N ? 0.35 : S ? 1.8 : 2.3; sun.color.set(N ? 0x9fb2ff : S ? 0xffb37a : 0xfff1dc);
  night.moon.visible = N; night.stars.visible = N; clouds.forEach((c) => (c.visible = !N));
  night.lights.forEach((l) => (l.intensity = N ? 0.25 : 0.9)); night.lamps.forEach((b) => (b.material.emissiveIntensity = N ? 2.5 : 0.3));
}
function setEra(era) { const past = era === "past"; ERA.now.forEach((g) => (g.visible = !past)); ERA.past.forEach((g) => (g.visible = past)); }

let ANGLE = "front", ANGLE_MAX = 0.6, SAY_K = 1;   // SAY_K: smaller speech bubbles when the camera is close
function camTo(spec, k, t, pull) {
  const e = eio(k), push = (spec.push ?? 0.7) * (pull ? e : 1 - e);
  camera.up.set(0, 1, 0);
  camera.position.set(spec.p[0] + Math.sin(t * 0.9) * 0.03, spec.p[1] + Math.sin(t * 1.3) * 0.02 + push * 0.12, spec.p[2] + push);
  if (ANGLE !== "front") {
    const L = new THREE.Vector3(spec.l[0], spec.l[1], spec.l[2]), v = camera.position.clone().sub(L), dist = v.length();
    if (ANGLE === "side_left" || ANGLE === "side_right") v.applyAxisAngle(new THREE.Vector3(0, 1, 0), (ANGLE === "side_left" ? -1 : 1) * Math.min(0.6, ANGLE_MAX) * (0.85 + 0.15 * e));
    else if (ANGLE === "high") { v.y += dist * 0.45; v.multiplyScalar(1.05); }
    else if (ANGLE === "low") { v.y = Math.max(0.25 - L.y, v.y - dist * 0.22); v.multiplyScalar(0.92); }
    else if (ANGLE === "top") { v.set(0.0001, dist * 0.92, dist * 0.32); }
    camera.position.copy(L).add(v);
  }
  camera.lookAt(spec.l[0], spec.l[1], spec.l[2]); FOCUS = new THREE.Vector3(spec.l[0], spec.l[1], spec.l[2]);
  if (ANGLE === "dutch") camera.rotateZ(0.14);
  sun.position.set(camera.position.x + 4, 9, 7); sun.target.position.set(spec.l[0], 0, -1); sun.target.updateMatrixWorld();
}

function slotOf(set, name) { return set.slots[name] || set.slots.center || Object.values(set.slots)[0]; }
function floorOf(set, s) { return s.floor ?? FLOOR; }
const POSES = { stand: "stand", sit: "stand", type: "type", phone: "phone", call: "call", talk: "talk", work: "work", serve: "work", wave: "wave",
  point: "point", carry: "carry", celebrate: "celebrate", facepalm: "facepalm", sleep: "sleep", shrug: "shrug", panic: "panic" };

const LANDMARK = { park: -13.5, shop: 1.8, home: 7.6, office: 15.6, warehouse: 28.0 };
function renderStreet(shot, lt, d, t) {
  setSky(shot.time || "day"); setEra(shot.era || "now");
  for (const k in FX.stageProps) FX.stageProps[k].visible = false;
  let lead = null;
  (shot.cast || []).forEach((r, idx) => {
    const c = CAST[r.who]; if (!c) return;
    const a = LANDMARK[r.from] ?? LANDMARK.home, b = LANDMARK[r.to] ?? LANDMARK.shop;
    const z = 0.38 + idx * 0.22, xoff = -idx * 0.55 * Math.sign(b - a || 1);
    const k = clamp((lt - 0.1) / Math.max(1, d - 0.5)), x = lerp(a, b, eio(k)) + xoff;
    const moving = k > 0 && k < 1, run = r.do === "run";
    const xb = { bubble: r.icon || null, bk: (lt / d - 0.15) / 0.12, say: r.say || r.think || null, think: !r.say && !!r.think, sk: (lt / d - 0.2 - idx * 0.12) / 0.1 };
    put(c, { x, z, y: WALK, ry: moving ? (b > a ? Math.PI / 2 : -Math.PI / 2) : 0, pose: moving ? (run ? "run" : r.do === "carry" ? "carry" : "walk") : (r.do === "phone" ? "phone" : "wave"),
      t: lt + idx, emo: r.emo || "neutral", ...xb });
    if (r.do === "carry") c.carry.visible = true;
    if (!lead) lead = x;
  });
  const cr = shot.crowd || {};
  for (let i = 0; i < Math.min(6, cr.n || 0); i++) {
    const base = (lead ?? LANDMARK.shop) + (i - 2.5) * 1.3, dir = i % 2 ? 1 : -1, x = base + dir * ((lt * 0.9 + i) % 3 - 1.5);
    put(crowd[i], { x, z: 0.3 + (i % 3) * 0.2, y: WALK, ry: dir * Math.PI / 2, pose: "walk", t: lt + i, emo: cr.emo || "neutral" });
  }
  const cx = lead ?? LANDMARK.shop;
  camTo({ p: [cx, 1.45, 6.2], l: [cx, 1.05, -0.6], push: 0 }, 0, t);
}

function animatePlace(set, t, lt) {
  const n = set.name;
  if (n === "beach" && FX.seaTex) FX.seaTex.offset.set(t * 0.01, t * 0.06);
  if (n === "kitchen" && FX.steam) FX.steam.forEach((sp, i) => { const q = ((t * 0.5 + i / 9) % 1); sp.visible = true; const sc = 0.25 + q * 0.5; sp.scale.set(sc, sc, 1);
    sp.position.set(set.x - 1.7 + (i % 3) * 0.5 + Math.sin(t + i) * 0.05, FLOOR + 0.9 + q * 1.1, -2.35); sp.material.opacity = 1 - q; });
  if (n === "supermarket" && FX.beltTex) FX.beltTex.offset.x = -t * 0.4;
  if (n === "airport" && FX.plane) { FX.plane.position.x = set.x + 7 - ((t * 1.6) % 14); FX.plane.position.y = FLOOR + 2.0 + ((t * 1.6) % 14) * 0.04; }
  if (n === "car") { if (FX.roadTex) FX.roadTex.offset.y = t * 1.8;
    (FX.roadside || []).forEach((tr) => { tr.position.z = -6 - (((-tr.userData.z0 - 6) + t * 9) % 80); }); }
  if (n === "cabin" && FX.fire) { FX.fire.forEach((f, i) => { f.scale.y = 1 + 0.25 * Math.sin(t * 13 + i * 2); f.scale.x = 1 + 0.1 * Math.sin(t * 9 + i); }); if (FX.fireLight) FX.fireLight.intensity = 1.2 + 0.35 * Math.sin(t * 11) * Math.sin(t * 7.3); }
  if (n === "phone") { (FX.bubbles3d || []).forEach((b, i) => (b.position.y = b.userData.y0 + 0.05 * Math.sin(t * 2 + i))); (FX.appIcons || []).forEach((ic, i) => { ic.rotation.y = t * 0.8 + i; ic.position.y = 2.6 + 0.12 * Math.sin(t * 1.5 + i); });
    if (FX.bell) FX.bell.rotation.z = Math.sin(t * 14) * 0.25 * Math.max(0, Math.sin(t * 1.3)); }
  if (n === "space" && FX.spaceTex) FX.spaceTex.offset.x = t * 0.004;
}

function renderShot(shot, lt, d, t) {
  ANGLE = shot.angle || "front";
  SAY_K = REAL_HUMANS() && (shot.camera === "close" || shot.set === "car") ? 0.45 : 1;
  if (shot.set === "street") { ANGLE_MAX = 0.3; return renderStreet(shot, lt, d, t); }
  const set = SETS[shot.set] || SETS.shop || Object.values(SETS)[0];
  ANGLE_MAX = ["shop", "home", "office", "warehouse", "cabin"].includes(set.name) ? 0.28 : 0.6;
  setSky(set.interior ? "day" : shot.time || (set.night ? "night" : "day")); setEra(shot.era || "now");
  animatePlace(set, t, lt);
  const P = new Set(shot.props || []);
  if (set.clock) { const sp = P.has("clock_fast") ? 9 : 0; set.clock[0].rotation.z = -t * 0.5 - lt * sp; set.clock[1].rotation.z = -t * 0.04 - 1.2 - lt * sp * 0.08; }
  for (const k in FX.stageProps) FX.stageProps[k].visible = set.name === "stage" && P.has(k);
  let focus = null, walkerX = null;
  (shot.cast || []).forEach((r, idx) => {
    const c = CAST[r.who]; if (!c) return;
    const s = slotOf(set, r.at), fl = floorOf(set, s);
    const doing = r.do || "stand", emo = r.emo || "neutral";
    const base = { x: s.x, z: s.z, ry: s.ry, y: fl, seat: s.seat, t: lt + idx, emo };
    const doorP = [set.door[0], set.door[1], fl], outP = [set.outside[0], set.outside[1], set.interior ? fl : WALK];
    const sayAt = 0.16 + idx * 0.14;
    const xb = { bubble: r.icon || null, bk: (lt / d - 0.12 - idx * 0.08) / 0.12, say: r.say || r.think || null, think: !r.say && !!r.think, sk: (lt / d - sayAt) / 0.1 };
    if (doing === "walk_in" || doing === "run_in") {
      const wt = Math.min(doing === "run_in" ? 1.0 : 1.8, d * 0.5), k = lt / wt;
      if (k < 1) { const p = walkPath([outP, doorP, [s.x, s.z + (s.seat ? 0.4 : 0), fl]], k); put(c, { ...p, pose: doing === "run_in" ? "run" : "walk", t: lt + idx, emo }); walkerX = p.x; }
      else put(c, { ...base, ...xb, pose: "stand", sk: (lt - wt) / 0.3 });
    } else if (doing === "walk_out" || doing === "storm_out") {
      const angry = doing === "storm_out", t0 = d * 0.35, k = (lt - t0) / Math.min(1.8, d * 0.6);
      if (k < 0) put(c, { ...base, ...xb, pose: "stand", emo: angry ? "angry" : emo, bubble: angry ? "angry" : xb.bubble });
      else if (k < 1) { const p = walkPath([[s.x, s.z + (s.seat ? 0.4 : 0), fl], doorP, outP, [outP[0] + 1.5, outP[1], outP[2]]], k); put(c, { ...p, pose: "walk", t: lt + idx, emo: angry ? "angry" : emo, bubble: angry ? "angry" : null }); }
    } else if (doing === "walk_to") {
      const to = slotOf(set, r.to || "center"), t0 = d * 0.12, wt = Math.min(1.8, d * 0.55), k = (lt - t0) / wt;
      if (k < 0) put(c, { ...base, pose: "stand", emo });
      else if (k < 1) { const p = walkPath([[s.x, s.z + (s.seat ? 0.4 : 0), fl], [to.x, to.z + (to.seat ? 0.4 : 0), floorOf(set, to)]], k); put(c, { ...p, pose: "walk", t: lt + idx, emo }); walkerX = p.x; }
      else put(c, { x: to.x, z: to.z, ry: to.ry, y: floorOf(set, to), seat: to.seat, t: lt + idx, emo, ...xb, pose: "stand", sk: (lt - t0 - wt) / 0.3 });
    } else {
      let pose = POSES[doing] || "stand";
      if (pose === "phone" && shot.era === "past") pose = "call";
      put(c, { ...base, ...xb, pose, fast: emo === "stressed" || doing === "panic", bubble: xb.bubble || (doing === "sleep" ? "zzz" : null), bk: doing === "sleep" ? 1 : xb.bk });
    }
    if (r.who === shot.focus || (!focus && idx === 0)) focus = { c, s, fl };
  });
  // crowd
  const cr = shot.crowd || {}; const n = Math.min(6, cr.n || 0), spots = set.crowd || [];
  for (let i = 0; i < n; i++) {
    const s = slotOf(set, spots[i % spots.length]), fl = floorOf(set, s), off = i >= spots.length ? (i - spots.length + 1) * 0.45 : 0;
    const emo = cr.emo || "neutral", bubble = cr.icon || (emo === "angry" ? "angry" : emo === "happy" ? (i % 2 ? "heart" : null) : emo === "tired" ? "zzz" : null);
    const home = { x: s.x + off, z: s.z, ry: s.ry, y: fl, seat: off ? undefined : s.seat };
    if (cr.do === "leave") {
      const t0 = 0.25 * d + i * 0.25, k = (lt - t0) / 1.4;
      if (k < 0) put(crowd[i], { ...home, t: lt + i, emo: "angry", emoK: (lt - t0 + 0.6) / 0.4, bubble: "angry", bk: (lt - t0 + 0.6) / 0.3 });
      else if (k < 1) { const p = walkPath([[home.x, home.z + (home.seat ? 0.4 : 0), fl], [set.door[0], set.door[1], fl], [set.outside[0] + 2, set.outside[1], set.interior ? fl : WALK]], k); put(crowd[i], { ...p, pose: "walk", t: lt + i, emo: "angry", bubble: "angry" }); }
    } else if (cr.do === "arrive") {
      const t0 = 0.1 * d + i * Math.min(0.45, (d * 0.6) / n), k = (lt - t0) / 0.8;
      if (k < 0) continue;
      if (k < 1) { const p = walkPath([[set.outside[0], set.outside[1], set.interior ? fl : WALK], [set.door[0], set.door[1], fl], [home.x, home.z + (home.seat ? 0.4 : 0), fl]], k); put(crowd[i], { ...p, pose: "walk", t: lt + i, emo }); }
      else put(crowd[i], { ...home, t: lt + i, emo, bubble, bk: (k - 1) * 2 });
    } else {
      const pose = cr.do === "celebrate" ? "celebrate" : cr.do === "phone" ? (shot.era === "past" ? "call" : "phone") : cr.do === "talk" ? "talk" : "stand";
      put(crowd[i], { ...home, t: lt + i, emo, pose, bubble, bk: (lt / d - 0.2 - i * 0.07) / 0.12 });
    }
  }
  // props
  const fp = focus ? focus.c.root.position.clone() : new THREE.Vector3(set.x, FLOOR, -1);
  const fSeat = focus && focus.s.seat;
  const deskOf = focus && focus.s.desk ? focus.s.desk : { x: fp.x + 0.5, y: focus ? focus.fl : FLOOR, z: fp.z + 0.15 };
  if (P.has("papers_pile")) { FX.papers.visible = true; FX.papers.position.set(deskOf.x, deskOf.y, deskOf.z); const k = clamp(0.15 + lt / d); FX.papers.children.forEach((s, i) => (s.visible = i < 4 + k * 36)); }
  if (P.has("boxes_pile")) { FX.boxes.visible = true; FX.boxes.position.set(fp.x + 0.8, focus ? focus.fl : FLOOR, fp.z - 0.1);
    FX.boxes.children.forEach((b, i) => { const q = eob((lt / d) * 2.2 - i * 0.18); b.visible = q > 0.02; b.scale.setScalar(Math.max(0.01, q)); }); }
  if (P.has("money_rain")) FX.bills.forEach((b, i) => { const ph = (i * 0.37) % 1, y = 3.2 - ((lt * 0.9 + ph * 3.2) % 3.4); b.visible = true;
    b.position.set(fp.x + Math.sin(i * 2.3) * 1.5, y, fp.z + 0.6 + Math.cos(i * 1.7) * 0.6); b.material.rotation = Math.sin(lt * 3 + i) * 0.8; });
  if (P.has("confetti")) FX.confetti.forEach((m, i) => { const ph = (i * 0.173) % 1, y = 3.4 - ((lt * 1.2 + ph * 3.4) % 3.6); m.visible = lt > 0.15;
    m.position.set(fp.x + Math.sin(i * 1.9) * 1.6, y, fp.z + 0.4 + Math.cos(i * 2.9) * 0.8); m.rotation.set(lt * 4 + i, lt * 3 + i * 2, i); });
  if (P.has("lightbulb") && focus) { const k = eob((lt / d - 0.3) / 0.12); FX.bulb.visible = k > 0.01; const s = 0.42 * k * (1 + 0.06 * Math.sin(lt * 9));
    FX.bulb.scale.set(s, s, 1); FX.bulb.position.set(fp.x, fp.y + (fSeat ? 1.25 : 1.6), fp.z + 0.05);
    FX.sparks.forEach((sp, i) => { const a = (i / 6) * Math.PI * 2 + lt * 0.8, r = 0.32 * k; sp.visible = k > 0.5; sp.scale.set(0.14, 0.14, 1); sp.position.set(FX.bulb.position.x + Math.cos(a) * r, FX.bulb.position.y + Math.sin(a) * r, FX.bulb.position.z); }); }
  if (P.has("sparkles") && focus) FX.sparks.forEach((sp, i) => { const a = (i / 6) * Math.PI * 2 + lt * 1.5, r = 0.45 + 0.05 * Math.sin(lt * 5 + i); sp.visible = true; const s = 0.16 + 0.06 * Math.sin(lt * 7 + i); sp.scale.set(s, s, 1);
    sp.position.set(fp.x + Math.cos(a) * r, fp.y + 0.6 + Math.sin(a) * r * 0.8, fp.z + 0.2); });
  if (P.has("rain_cloud") && focus) { FX.rain.visible = true; FX.rain.position.set(fp.x, fp.y + (fSeat ? 1.35 : 1.7) + Math.sin(lt * 2) * 0.03, fp.z);
    FX.rain.userData.drops.forEach((dr, i) => { dr.position.y = -0.2 - ((lt * 2.2 + i * 0.13) % 0.6); }); }
  if (P.has("msg_bubbles")) FX.msgs.forEach((b, i) => { const q = (lt - 0.2 - i * 0.35) / 1.8; if (q < 0) return; b.visible = true; const s = 0.42 * eob(Math.min(1, q * 4));
    b.scale.set(s, s, 1); b.position.set(set.x - 1.5 + i * 0.6, (set.interior ? 2.2 : FLOOR + 2.0) + (i % 2) * 0.4 + Math.sin(t * 2 + i) * 0.05 + Math.min(q, 1) * 0.3, -1.2 + (i % 3) * 0.2); });
  if (P.has("clock_fast") && !set.clock) { FX.floatClock.visible = true; FX.floatClock.position.set(set.x + 1.2, FLOOR + 2.0, -1.5); FX.floatClock.material.rotation = -lt * 6; }
  // camera
  const camK = lt / d;
  if (walkerX !== null && shot.camera === "track") camTo(REAL_HUMANS() ? { p: [walkerX, 1.6, 5.6], l: [walkerX, 1.25, -0.6], push: 0 } : { p: [walkerX, 1.4, 6.0], l: [walkerX, 1.0, -0.6], push: 0 }, 0, t);
  else if (shot.camera === "close" && focus) {
    if (REAL_HUMANS()) { const fy = fSeat ? focus.s.seat - 0.77 : focus.fl;   // realistic people: frame head and shoulders
      camTo({ p: [fp.x + 0.1, fy + 1.66, fp.z + 2.15], l: [fp.x, fy + 1.44, fp.z], push: 0.3 }, camK, t); }
    else { const fy = fSeat ? focus.s.seat - 0.27 : focus.fl;
    camTo({ p: [fp.x + 0.15, fy + (fSeat ? 1.55 : 1.2), fp.z + 4.3], l: [fp.x, fy + (fSeat ? 0.95 : 0.85), fp.z], push: 0.5 }, camK, t); }
  } else if (shot.camera !== "wide" && focus && set.name !== "car") {   // medium: lean towards the person the shot is about
    const m = set.cams.medium, dx = (fp.x - m.l[0]) * 0.55;
    camTo({ p: [m.p[0] + dx, m.p[1], m.p[2]], l: [m.l[0] + dx, m.l[1], m.l[2]], push: 0.8 }, camK, t, !!shot.pull);
  } else camTo({ ...set.cams[shot.camera === "wide" ? "wide" : "medium"], push: shot.camera === "wide" ? 1.4 : 0.8 }, camK, t, !!shot.pull);
}

function resetFrame(t) {
  chars.forEach((c) => { c.root.visible = false; c.blob.visible = false; });
  FX.bulb.visible = false; FX.floatClock.visible = false;
  for (const k of ["bills", "confetti", "sparks", "msgs"]) FX[k].forEach((m) => (m.visible = false));
  for (const k of ["rain", "papers", "boxes"]) FX[k].visible = false;
}

function renderFrame(t) {
  const S = J.story; let shot = S.shots[S.shots.length - 1];
  for (const x of S.shots) if (t >= x.start && t < x.start + x.dur) { shot = x; break; }
  resetFrame(t);
  renderShot(shot, t - shot.start, shot.dur, t);
  const inside = (SETS[shot.set] || {}).interior;
  FX.skyMesh.position.copy(camera.position);
  night.stars.position.set(camera.position.x, 0, 0); night.moon.position.set(camera.position.x + 9, 11, camera.position.z - 32);
  clouds.forEach((c) => { const b = c.userData.base; c.position.set(camera.position.x + ((((b.x + t * c.userData.sp) % 64) + 64) % 64) - 32, b.y, b.z); });
  const wset = SETS[shot.set] || {};
  updateWeather(shot.weather || (wset.snow ? "snow" : "none"), t);
  for (const m of movers) { const span = 36, k = ((m.off + m.sp * t) % span + span) % span; m.g.visible = !inside && camera.position.z > 10.5;
    m.g.position.x = m.dir > 0 ? camera.position.x - span / 2 + k : camera.position.x + span / 2 - k; }
  if (FX.traffic) { const ph = Math.floor(t / 2.5) % 3; FX.traffic.forEach((b, i) => { if (b.material.emissiveIntensity !== undefined) b.material.emissiveIntensity = i === [2, 1, 0][ph] ? 2.2 : 0.08; }); }
  const nightNow = (shot.time === "night" || (SETS[shot.set] || {}).night) && !(SETS[shot.set] || {}).interior;
  updateFX(t, !!nightNow, shot.weather === "rain"); updateGrass(t);
  if (composer) { if (bokeh && FOCUS) bokeh.uniforms.focus.value = camera.position.distanceTo(FOCUS); composer.render(); }
  else renderer.render(scene, camera);
  return grab();
}

let _buf, _c2, _x2;
function grab() {
  const cv = $("gl"), w = cv.width, h = cv.height, gl = renderer.getContext();
  if (!_buf) { _buf = new Uint8ClampedArray(w * h * 4); _c2 = document.createElement("canvas"); _c2.width = w; _c2.height = h; _x2 = _c2.getContext("2d", { willReadFrequently: true }); }
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, _buf);
  _x2.putImageData(new ImageData(_buf, w, h), 0, 0);
  return _c2.toDataURL("image/jpeg", 0.94); // rows are bottom-up (flipped in Python)
}

window.setup = setup;
window.renderFrame = renderFrame;
window.__ready = true;
