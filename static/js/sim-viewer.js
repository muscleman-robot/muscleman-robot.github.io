// MuscleMan interactive rollout viewer: replays logged Isaac Lab rollouts (static/sim/*.bin) of the G1 + Dex3-1 with
// three.js. Orbit camera, play / pause / scrub, a task switcher, motor-temperature colouring (paper Fig. 1 scale) and
// the four ladder reference iterations of paper Fig. 3 side by side. Data: tools/export_sim.py.
import * as THREE from "three";
import { OrbitControls } from "./vendor/OrbitControls.js";
import { mergeGeometries, toCreasedNormals } from "./vendor/BufferGeometryUtils.js";
import { RoomEnvironment } from "./vendor/RoomEnvironment.js";

const SIM = new URL("../sim/", import.meta.url);
const DEG = Math.PI / 180;

// camera: azimuth from +x (walking direction) counter-clockwise, as in the Blender shots
const TASKS = {
  barbell: { clips: ["barbell"], cam: { az: 150, el: 9, dist: 4.6, z: 0.95, follow: false, at: [-0.05, 0.14] } },
  ladder: { clips: ["ladder"], cam: { az: -32, el: 10, dist: 5.7, z: 1.05, follow: true, offx: 0.1 } },
  dolly: { clips: ["dolly"], cam: { az: -72, el: 9, dist: 4.2, z: 0.7, follow: true, offx: 0.45 } },
  pallet: { clips: ["pallet"], cam: { az: -60, el: 12, dist: 5.2, z: 0.6, follow: true, offx: 0.9 } },
  refine: { clips: ["ref_v0", "ref_v1", "ref_v2", "ref_v3"], cam: { az: -24, el: 13, dist: 8.2, z: 0.85, follow: true, offx: 0.3 } },
};
const ITER = {
  ref_v0: { name: "v0 seed", torque: "5.4×", temp: "242 °C", note: "17 thermal trips" },
  ref_v1: { name: "v1", torque: "1.72×", temp: "113 °C", note: "4 motors over limit" },
  ref_v2: { name: "v2", torque: "1.29×", temp: "82 °C", note: "2 motors over limit" },
  ref_v3: { name: "v3 refined", torque: "0.98×", temp: "72 °C", note: "No motor over limit" },
};
const ITER_COLORS = { ref_v0: "#b0102a", ref_v1: "#dd6a7a", ref_v2: "#8b6fb5", ref_v3: "#3d7f6a" };
const SPACING = 1.7; // m between side-by-side reference iterations

// paper Fig. 1 temperature scale: 40 C neutral grey -> each motor's shutdown (body 130 C, Dex3 hand 90 C) crimson
const STOPS = [[0, [0xc4, 0xc7, 0xce]], [0.25, [0xca, 0xc3, 0xc8]], [0.6, [0xdd, 0x6a, 0x7a]], [1, [0xb0, 0x10, 0x2a]]];
function heatRGB(T, lim, out) {
  const t = Math.min(Math.max((T - 40) / (lim - 40), 0), 1);
  for (let i = 1; i < STOPS.length; i++) {
    if (t <= STOPS[i][0] || i === STOPS.length - 1) {
      const [t0, c0] = STOPS[i - 1], [t1, c1] = STOPS[i];
      const a = (t - t0) / (t1 - t0);
      out.setRGB((c0[0] + a * (c1[0] - c0[0])) / 255, (c0[1] + a * (c1[1] - c0[1])) / 255,
        (c0[2] + a * (c1[2] - c0[2])) / 255, THREE.SRGBColorSpace);
      return out;
    }
  }
  return out;
}
const heatCSS = (T, lim) => "#" + heatRGB(T, lim, new THREE.Color()).getHexString(THREE.SRGBColorSpace);

function prettyJoint(j) {
  return j.replace(/_joint$/, "").replace(/^left_/, "L ").replace(/^right_/, "R ").replace(/^hand_/, "")
    .replace(/_hand_/, " ").replace(/_/g, " ");
}

// ---------------------------------------------------------------------------------------------------------------------
// asset loading (shared by all viewer instances on the page)

let assetsPromise = null;
function loadAssets() {
  if (!assetsPromise) {
    assetsPromise = (async () => {
      const [manifest, meshBuf] = await Promise.all([
        fetch(new URL("manifest.json", SIM)).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
        fetch(new URL("g1.bin", SIM)).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }),
      ]);
      const geoms = {};
      for (const [stem, m] of Object.entries(manifest.meshes)) {
        const q = new Uint16Array(meshBuf, m.o, m.nv * 3);
        const pos = new Float32Array(m.nv * 3);
        for (let i = 0; i < m.nv; i++) {
          for (let k = 0; k < 3; k++) pos[3 * i + k] = m.lo[k] + (q[3 * i + k] / 65535) * m.span[k];
        }
        const ioff = m.o + m.nv * 6;
        const idx = new Uint16Array(meshBuf, ioff, m.nf * 3);
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1));
        geoms[stem] = toCreasedNormals(g, 35 * DEG);
        geoms[stem].userData.shared = true;
      }
      return { manifest, geoms, clips: {} };
    })();
  }
  return assetsPromise;
}

async function loadClip(assets, key) {
  if (!assets.clips[key]) {
    const info = assets.manifest.clips[key];
    assets.clips[key] = fetch(new URL(info.file, SIM)).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then((buf) => {
        const L = assets.manifest.robot.links.length, B = info.bodies.length, J = info.joints.length, T = info.frames;
        return {
          key, info, T, L, B, J,
          lp: new Int16Array(buf, info.off.lp, T * L * 3), lq: new Int16Array(buf, info.off.lq, T * L * 4),
          bp: new Int16Array(buf, info.off.bp, T * B * 3), bq: new Int16Array(buf, info.off.bq, T * B * 4),
          temp: new Uint16Array(buf, info.off.temp, T * J),
          handMask: info.hand.map(Boolean),
          pelvis: assets.manifest.robot.links.indexOf("pelvis"),
        };
      });
  }
  return assets.clips[key];
}

// ---------------------------------------------------------------------------------------------------------------------
// scene pieces

function makeMaterial(p) {
  return new THREE.MeshStandardMaterial({ color: new THREE.Color(p.c), metalness: p.metal, roughness: p.rough });
}

function primitiveGeometry(p) {
  let g;
  if (p.k === "capsule") g = new THREE.CapsuleGeometry(p.r, p.h, 6, 18).rotateX(Math.PI / 2);
  else if (p.k === "cylinder") g = new THREE.CylinderGeometry(p.r, p.r, p.h, p.r > 0.05 ? 36 : 18).rotateX(Math.PI / 2);
  else if (p.k === "sphere") g = new THREE.SphereGeometry(p.r, 18, 12);
  else if (p.k === "cube") g = new THREE.BoxGeometry(p.size, p.size, p.size);
  else if (p.k === "mesh") {
    const tri = [];
    for (const f of p.faces) for (let i = 1; i + 1 < f.length; i++) tri.push(f[0], f[i], f[i + 1]);
    g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(p.pts.flat()), 3));
    g.setIndex(tri);
    g = toCreasedNormals(g, 40 * DEG);
  } else return null;
  g.deleteAttribute("uv");
  if (g.index) g = g.toNonIndexed();
  if (!g.getAttribute("normal")) g.computeVertexNormals();
  const axis = new THREE.Matrix4();
  if (p.ax === "X") axis.makeRotationY(Math.PI / 2);
  else if (p.ax === "Y") axis.makeRotationX(-Math.PI / 2);
  const m = new THREE.Matrix4().compose(new THREE.Vector3(...p.p), new THREE.Quaternion(p.q[1], p.q[2], p.q[3], p.q[0]),
    new THREE.Vector3(...p.s));
  g.applyMatrix4(m.multiply(axis));
  return g;
}

class Actor {
  constructor(assets, clip, offsetY, materials) {
    const { manifest, geoms } = assets;
    this.clip = clip;
    this.offsetY = offsetY;
    this.group = new THREE.Group();
    this.group.position.y = offsetY;
    this.origin = clip.info.origin;
    this.scale = 1 / manifest.pos_scale;
    // robot: one group per link, one material per link (so each can carry its motor's temperature colour)
    this.links = [];
    manifest.robot.visuals.forEach((visuals, li) => {
      const g = new THREE.Group();
      g.matrixAutoUpdate = true;
      const mat = visuals[0].mat === "dark" ? materials.dark.clone() : materials.white.clone();
      const heat = clip.info.heat[li];
      for (const v of visuals) {
        const mesh = new THREE.Mesh(geoms[v.mesh], mat);
        mesh.position.set(...v.xyz);
        mesh.rotation.set(v.rpy[0], v.rpy[1], v.rpy[2], "XYZ");
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        g.add(mesh);
      }
      this.group.add(g);
      this.links.push({ obj: g, mat, base: mat.color.clone(), heat, lim: heat >= 0 && clip.handMask[heat] ? 90 : 130 });
    });
    // object: primitives merged per (body, material)
    this.bodies = clip.info.bodies.map(() => {
      const g = new THREE.Group();
      this.group.add(g);
      return g;
    });
    const groups = new Map();
    for (const p of clip.info.prims) {
      const geo = primitiveGeometry(p);
      if (!geo) continue;
      const k = `${p.b}|${p.m}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(geo);
    }
    for (const [k, list] of groups) {
      const [b, m] = k.split("|");
      const mesh = new THREE.Mesh(mergeGeometries(list), materials.object(m));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.bodies[+b].add(mesh);
      list.forEach((g) => g.dispose());
    }
    this.temps = new Float32Array(clip.J);
    this._qa = new THREE.Quaternion();
    this._qb = new THREE.Quaternion();
  }

  setTime(t, heatOn) {
    const c = this.clip, fps = c.info.fps;
    const f = Math.min(Math.max(t * fps, 0), c.T - 1);
    const i0 = Math.floor(f), i1 = Math.min(i0 + 1, c.T - 1), w = f - i0;
    const s = this.scale, o = this.origin;
    const place = (obj, P, Q, n, idx) => {
      const a = (i0 * n + idx) * 3, b = (i1 * n + idx) * 3;
      obj.position.set(
        (P[a] + w * (P[b] - P[a])) * s + o[0], (P[a + 1] + w * (P[b + 1] - P[a + 1])) * s + o[1],
        (P[a + 2] + w * (P[b + 2] - P[a + 2])) * s + o[2]);
      const qa = (i0 * n + idx) * 4, qb = (i1 * n + idx) * 4;
      this._qa.set(Q[qa + 1], Q[qa + 2], Q[qa + 3], Q[qa]);
      this._qb.set(Q[qb + 1], Q[qb + 2], Q[qb + 3], Q[qb]);
      if (this._qa.dot(this._qb) < 0) this._qb.set(-this._qb.x, -this._qb.y, -this._qb.z, -this._qb.w);
      obj.quaternion.set(this._qa.x + w * (this._qb.x - this._qa.x), this._qa.y + w * (this._qb.y - this._qa.y),
        this._qa.z + w * (this._qb.z - this._qa.z), this._qa.w + w * (this._qb.w - this._qa.w)).normalize();
    };
    for (let l = 0; l < c.L; l++) place(this.links[l].obj, c.lp, c.lq, c.L, l);
    for (let b = 0; b < c.B; b++) place(this.bodies[b], c.bp, c.bq, c.B, b);
    for (let j = 0; j < c.J; j++) {
      const a = c.temp[i0 * c.J + j], b = c.temp[i1 * c.J + j];
      this.temps[j] = (a + w * (b - a)) / 10;
    }
    for (const L of this.links) {
      if (heatOn && L.heat >= 0) {
        const T = this.temps[L.heat];
        heatRGB(T, L.lim, L.mat.color);
        L.mat.emissive.setRGB(T >= L.lim ? 0.35 : 0, 0, 0);
      } else {
        L.mat.color.copy(L.base);
        L.mat.emissive.setRGB(0, 0, 0);
      }
    }
  }

  hottest(hand) {
    let best = -1, T = -Infinity;
    for (let j = 0; j < this.clip.J; j++) {
      if (this.clip.handMask[j] === hand && this.temps[j] > T) { T = this.temps[j]; best = j; }
    }
    return { T, joint: this.clip.info.joints[best] };
  }

  pelvisWorld(out) {
    const p = this.links[this.clip.pelvis].obj.position;
    return out.set(p.x, p.y + this.offsetY, p.z);
  }

  dispose() {
    this.group.traverse((o) => { if (o.isMesh && o.geometry && !o.geometry.userData.shared) o.geometry.dispose(); });
    this.links.forEach((L) => L.mat.dispose());
  }
}

function tileTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  const shades = ["#1c1d22", "#202127", "#1e1f24", "#22232a"];
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
    g.fillStyle = shades[i * 2 + j];
    g.fillRect(i * 128, j * 128, 128, 128);
  }
  g.strokeStyle = "#0f1013";
  g.lineWidth = 3;
  for (let k = 0; k <= 256; k += 128) {
    g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 256); g.stroke();
    g.beginPath(); g.moveTo(0, k); g.lineTo(256, k); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

// ---------------------------------------------------------------------------------------------------------------------
// the viewer

export class SimViewer {
  constructor(root) {
    this.root = root;
    this.stage = root.querySelector(".sim-stage");
    this.canvas = root.querySelector(".sim-canvas");
    this.chart = root.querySelector(".sim-chart");
    this.hud = root.querySelector(".sim-hud");
    this.labels = root.querySelector(".sim-labels");
    this.status = root.querySelector(".sim-status");
    this.playBtn = root.querySelector("[data-act=play]");
    this.timeEl = root.querySelector(".sim-time");
    this.itersEl = root.querySelector(".sim-iters");
    this.actors = [];
    this.time = 0;
    this.speed = 1;
    this.playing = false;
    this.heat = true;
    this.follow = true;
    this.task = null;
    this.visible = false;
    this.iterOn = new Set((root.dataset.iters || "ref_v0,ref_v3").split(",")); // data-iters picks the iterations shown first
    this.reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this._v = new THREE.Vector3();
    this._initThree();
    this._bindUI();
  }

  _initThree() {
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: "high-performance" }));
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    const scene = (this.scene = new THREE.Scene());
    const bg = new THREE.Color("#0e0f13");
    scene.background = bg;
    scene.fog = new THREE.Fog(bg, 7, 22);
    const pmrem = new THREE.PMREMGenerator(r);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.32;
    pmrem.dispose();

    const cam = (this.camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.05, 80));
    cam.up.set(0, 0, 1);
    this.controls = new OrbitControls(cam, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 16;
    this.controls.maxPolarAngle = 89 * DEG;
    this.controls.target.set(0, 0, 0.9);

    scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x121216, 0.55));
    const key = (this.key = new THREE.DirectionalLight(0xffffff, 2.6));
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = key.shadow.camera.bottom = -4;
    key.shadow.camera.right = key.shadow.camera.top = 4;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 20;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4;
    scene.add(key, key.target);
    const rim = (this.rim = new THREE.DirectionalLight(0xb7c6ff, 1.6));
    scene.add(rim, rim.target);
    const fill = (this.fill = new THREE.DirectionalLight(0xffe6d0, 0.5));
    scene.add(fill, fill.target);

    const tex = tileTexture();
    tex.repeat.set(80 / 1.2, 80 / 1.2);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80),
      new THREE.MeshLambertMaterial({ map: tex, color: new THREE.Color(2.1, 2.1, 2.1) })); // diffuse only: no glancing-angle sheen toward the horizon
    floor.receiveShadow = true;
    floor.position.z = -0.001;
    scene.add(floor);
    // start / finish line of the 3 m transport route is not drawn: the rollouts are shown as logged

    this.world = new THREE.Group();
    scene.add(this.world);
  }

  async _materials() {
    if (this._mats) return this._mats;
    const { manifest } = await loadAssets();
    const P = manifest.palette;
    const cache = {};
    this._mats = {
      white: makeMaterial(P.g1_white),
      dark: makeMaterial(P.g1_dark),
      object: (k) => (cache[k] ||= makeMaterial(P[k] || { c: "#888888", metal: 0, rough: 0.5 })),
    };
    return this._mats;
  }

  _bindUI() {
    const root = this.root;
    root.querySelectorAll("[data-task]").forEach((b) => b.addEventListener("click", () => this.setTask(b.dataset.task)));
    this.playBtn.addEventListener("click", () => this.toggle());
    root.querySelector("[data-act=restart]").addEventListener("click", () => { this.seek(this._start()); this.play(); });
    root.querySelectorAll("[data-speed]").forEach((b) => b.addEventListener("click", () => {
      this.speed = +b.dataset.speed;
      root.querySelectorAll("[data-speed]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    }));
    const heatBtn = root.querySelector("[data-act=heat]");
    heatBtn.addEventListener("click", () => {
      this.heat = !this.heat;
      heatBtn.setAttribute("aria-pressed", String(this.heat));
      this.root.classList.toggle("heat-off", !this.heat);
      this._dirty = true;
    });
    const followBtn = root.querySelector("[data-act=follow]");
    followBtn.addEventListener("click", () => {
      this.follow = !this.follow;
      followBtn.setAttribute("aria-pressed", String(this.follow));
    });
    root.querySelector("[data-act=view]").addEventListener("click", () => this._placeCamera());
    this.itersEl?.querySelectorAll("[data-iter]").forEach((b) => b.addEventListener("click", () => {
      const k = b.dataset.iter;
      if (this.iterOn.has(k) && this.iterOn.size > 1) this.iterOn.delete(k);
      else this.iterOn.add(k);
      this._syncIterButtons();
      this._layoutRefine();
    }));
    this._syncIterButtons();

    // scrubbing on the chart
    const seekFromEvent = (e) => {
      const r = this.chart.getBoundingClientRect();
      const x = (e.clientX - r.left - this._chartPad.l) / (r.width - this._chartPad.l - this._chartPad.r);
      this.seek(Math.min(Math.max(x, 0), 1) * this._duration());
    };
    this._chartPad = { l: 40, r: 12, t: 22, b: 20 };
    this.chart.addEventListener("pointerdown", (e) => {
      this.chart.setPointerCapture(e.pointerId);
      this._scrubbing = true;
      this._wasPlaying = this.playing;
      this.pause();
      seekFromEvent(e);
    });
    this.chart.addEventListener("pointermove", (e) => { if (this._scrubbing) seekFromEvent(e); });
    const end = () => { if (this._scrubbing) { this._scrubbing = false; if (this._wasPlaying) this.play(); } };
    this.chart.addEventListener("pointerup", end);
    this.chart.addEventListener("pointercancel", end);
    this.chart.addEventListener("keydown", (e) => this._key(e));
    this.stage.addEventListener("keydown", (e) => this._key(e));

    // touch screens: orbiting is opt-in so a swipe over the canvas still scrolls the page
    const touchBtn = root.querySelector(".sim-touch");
    if (matchMedia("(pointer: coarse)").matches) {
      this.controls.enabled = false;
      this.canvas.style.touchAction = "pan-y";
      touchBtn.hidden = false;
      touchBtn.addEventListener("click", () => {
        this.controls.enabled = true;
        this.canvas.style.touchAction = "none";
        touchBtn.hidden = true;
      });
      this._touchBtn = touchBtn;
    }

    new ResizeObserver(() => this._resize()).observe(this.stage);
    new IntersectionObserver(([e]) => {
      this.visible = e.isIntersecting;
      if (this.visible) {
        // a fixed-task instance names its task on the root (data-task); the tabbed one uses its selected tab
        if (!this.task) this.setTask(root.dataset.task || root.querySelector("[data-task][aria-selected=true]")?.dataset.task || "ladder", !this.reduceMotion);
        this._loop();
      } else if (this._touchBtn && this.controls.enabled) {
        this.controls.enabled = false;
        this.canvas.style.touchAction = "pan-y";
        this._touchBtn.hidden = false;
      }
    }, { threshold: 0.05 }).observe(this.stage);
    document.addEventListener("visibilitychange", () => { if (!document.hidden && this.visible) this._loop(); });
  }

  _key(e) {
    if (e.key === " " || e.key === "k") { e.preventDefault(); this.toggle(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); this.seek(this.time + (e.shiftKey ? 5 : 1)); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); this.seek(this.time - (e.shiftKey ? 5 : 1)); }
  }

  _syncIterButtons() {
    this.itersEl?.querySelectorAll("[data-iter]").forEach((b) => b.setAttribute("aria-pressed", String(this.iterOn.has(b.dataset.iter))));
  }

  _duration() {
    return Math.max(0, ...this.actors.map((a) => a.clip.info.duration));
  }

  _start() {
    return this.task === "refine" ? 0 : (this.actors[0]?.clip.info.start || 0);
  }

  async setTask(task, autoplay = true) {
    if (task === this.task) return;
    this.task = task;
    const token = (this._token = Symbol(task));
    this.root.querySelectorAll("[data-task]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.task === task)));
    this.root.dataset.mode = task === "refine" ? "refine" : "task";
    if (this.itersEl) this.itersEl.hidden = task !== "refine";
    this.status.hidden = false;
    this.status.textContent = "Loading rollout…";
    try {
      const assets = await loadAssets();
      const mats = await this._materials();
      const keys = TASKS[task].clips;
      const clips = await Promise.all(keys.map((k) => loadClip(assets, k)));
      if (token !== this._token) return;
      this.actors.forEach((a) => { this.world.remove(a.group); a.dispose(); });
      this.actors = clips.map((c) => new Actor(assets, c, 0, mats));
      this.actors.forEach((a) => this.world.add(a.group));
      this.status.hidden = true;
      if (task === "refine") this._layoutRefine(); else this._buildLabels();
      this.time = this._start();
      this._followPt = null;
      this._applyTime();
      this._placeCamera();
      this._drawChart();
      if (autoplay) this.play(); else this.pause();
      this._dirty = true;
    } catch (err) {
      console.error(err);
      if (token === this._token) this.status.textContent = "The rollout data could not be loaded.";
    }
  }

  _layoutRefine() {
    if (this.task !== "refine") return;
    const on = this.actors.filter((a) => this.iterOn.has(a.clip.key));
    this.actors.forEach((a) => { a.group.visible = this.iterOn.has(a.clip.key); });
    on.forEach((a, i) => {
      a.offsetY = (i - (on.length - 1) / 2) * SPACING; // v0 on the left as seen from the default camera
      a.group.position.y = a.offsetY;
    });
    this._buildLabels();
    this._drawChart();
    this._dirty = true;
  }

  _buildLabels() {
    this.labels.textContent = "";
    this._labelEls = [];
    if (this.task !== "refine") return;
    for (const a of this.actors) {
      if (!a.group.visible) continue;
      const el = document.createElement("div");
      el.className = "sim-label";
      const it = ITER[a.clip.key];
      el.innerHTML = `<b style="--c:${ITER_COLORS[a.clip.key]}">${it.name}</b><span></span>`;
      this.labels.appendChild(el);
      this._labelEls.push({ el, a, span: el.querySelector("span") });
    }
  }

  _placeCamera() {
    const c = TASKS[this.task].cam;
    const p = this._targetPoint(true);
    const tgt = new THREE.Vector3(p.x + (c.offx || 0), p.y, c.z);
    if (!c.follow && c.at) tgt.set(c.at[0], c.at[1], c.z);
    const az = c.az * DEG, el = c.el * DEG;
    const aspect = this.camera.aspect;
    const dist = c.dist * (aspect < 1.2 ? 1.25 + (1.2 - aspect) * 0.9 : 1);
    this.controls.target.copy(tgt);
    this.camera.position.set(tgt.x + dist * Math.cos(el) * Math.cos(az), tgt.y + dist * Math.cos(el) * Math.sin(az), tgt.z + dist * Math.sin(el));
    this.controls.update();
    this._followPt = this._targetPoint(true).clone();
    this._dirty = true;
  }

  _targetPoint(raw) {
    const vis = this.actors.filter((a) => a.group.visible);
    const out = new THREE.Vector3();
    if (!vis.length) return out.set(0, 0, 0.9);
    let x = 0, y = 0;
    for (const a of vis) { a.pelvisWorld(this._v); x += this._v.x; y += this._v.y; }
    out.set(x / vis.length, this.task === "refine" ? 0 : y / vis.length, 0);
    if (raw) return out;
    return out;
  }

  play() {
    if (!this.actors.length) return;
    if (this.time >= this._duration() - 1e-3) this.time = this._start();
    this.playing = true;
    this.playBtn.setAttribute("aria-label", "Pause");
    this.playBtn.dataset.state = "playing";
    this._loop();
  }

  pause() {
    this.playing = false;
    this.playBtn.setAttribute("aria-label", "Play");
    this.playBtn.dataset.state = "paused";
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  seek(t) {
    this.time = Math.min(Math.max(t, 0), this._duration());
    this._applyTime();
    this._dirty = true;
    this._loop();
  }

  _applyTime() {
    for (const a of this.actors) a.setTime(this.time, this.heat);
    this._updateHud();
  }

  _updateHud() {
    const d = this._duration();
    this.timeEl.textContent = `${this.time.toFixed(1)} / ${d.toFixed(1)} s`;
    if (this.task === "refine") {
      for (const L of this._labelEls || []) {
        const h = L.a.hottest(false);
        L.span.textContent = `${Math.round(h.T)} °C`;
        L.span.style.color = heatCSS(h.T, 130);
      }
      this.hud.innerHTML = "";
    } else if (this.actors[0]) {
      const a = this.actors[0];
      const b = a.hottest(false), h = a.hottest(true);
      const row = (label, x, lim) => `<div class="hud-row"><span class="hud-k">${label}</span>` +
        `<span class="hud-dot" style="background:${heatCSS(x.T, lim)}"></span>` +
        `<span class="hud-v">${Math.round(x.T)}<small> °C</small></span><span class="hud-j">${prettyJoint(x.joint)} · cutoff ${lim} °C</span></div>`;
      this.hud.innerHTML = row("Hottest body motor", b, 130) + row("Hottest finger motor", h, 90);
    }
    this._drawPlayhead();
  }

  _resize() {
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._drawChart();
    this._dirty = true;
  }

  _loop() {
    if (this._raf || !this.visible || document.hidden) return;
    let last = performance.now();
    const step = (now) => {
      this._raf = 0;
      if (!this.visible || document.hidden) return;
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      if (this.playing && this.actors.length) {
        this.time += dt * this.speed;
        const d = this._duration();
        if (this.time > d) this.time = this._start() + ((this.time - d) % Math.max(d - this._start(), 1));
        this._applyTime();
        this._dirty = true;
      }
      if (this.actors.length) this._frame(dt);
      this._raf = requestAnimationFrame(step);
    };
    this._raf = requestAnimationFrame(step);
  }

  _frame(dt) {
    const c = TASKS[this.task].cam;
    const p = this._targetPoint(true);
    if (!this._followPt) this._followPt = p.clone();
    const k = 1 - Math.exp(-dt / 0.6);
    const prev = this._followPt.clone();
    this._followPt.lerp(p, k);
    if (this.follow && c.follow) {
      const d = this._followPt.clone().sub(prev);
      d.z = 0;
      if (d.lengthSq() > 1e-12) {
        this.controls.target.add(d);
        this.camera.position.add(d);
        this._dirty = true;
      }
    }
    const moved = this.controls.update();
    // lights ride along with the subject so its shadow stays inside the shadow map
    const f = this._followPt;
    this.key.position.set(f.x - 2.6, f.y - 3.4, 6.2);
    this.key.target.position.set(f.x, f.y, 0.6);
    this.rim.position.set(f.x + 4, f.y + 3, 3.5);
    this.rim.target.position.set(f.x, f.y, 0.9);
    this.fill.position.set(f.x + 1, f.y - 5, 1.6);
    this.fill.target.position.set(f.x, f.y, 0.9);
    if (this.task === "refine") {
      const w = this.stage.clientWidth, h = this.stage.clientHeight;
      for (const L of this._labelEls || []) {
        L.a.pelvisWorld(this._v);
        this._v.z = 1.75;
        this._v.project(this.camera);
        L.el.style.transform = `translate(${((this._v.x + 1) / 2) * w}px, ${((1 - this._v.y) / 2) * h}px) translate(-50%, -100%)`;
        L.el.style.opacity = this._v.z < 1 ? 1 : 0;
      }
    }
    if (this._dirty || moved || this.playing) {
      this.renderer.render(this.scene, this.camera);
      this._dirty = false;
    }
  }

  // ---- temperature chart: hottest body / finger motor over the rollout (paper Fig. 2, stage 3), phase markers
  _drawChart() {
    const cv = this.chart;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h || !this.actors.length) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const pad = this._chartPad, D = this._duration();
    const refine = this.task === "refine";
    const vis = this.actors.filter((a) => a.group.visible);
    let top = 160; // headroom so the cutoff labels clear the phase labels
    for (const a of vis) top = Math.max(top, a.clip.info.peak_body + 10, refine ? 0 : a.clip.info.peak_hand + 10);
    top = Math.ceil(top / 20) * 20;
    const lo = 30;
    const X = (t) => pad.l + (t / D) * (w - pad.l - pad.r);
    const Y = (T) => pad.t + (1 - (T - lo) / (top - lo)) * (h - pad.t - pad.b);
    const css = getComputedStyle(this.root);
    const ink = css.getPropertyValue("--sim-ink").trim() || "#c9ccd3";
    const faint = css.getPropertyValue("--sim-faint").trim() || "#3a3d46";
    g.font = "11px Inter, system-ui, sans-serif";
    g.textBaseline = "middle";
    // grid + axis labels
    g.strokeStyle = faint;
    g.fillStyle = ink;
    g.lineWidth = 1;
    const stepT = top > 200 ? 50 : 25;
    for (let T = 50; T <= top; T += stepT) {
      g.globalAlpha = 0.5;
      g.beginPath(); g.moveTo(pad.l, Y(T)); g.lineTo(w - pad.r, Y(T)); g.stroke();
      g.globalAlpha = 0.75;
      g.textAlign = "right";
      g.fillText(`${T}`, pad.l - 6, Y(T));
    }
    g.globalAlpha = 1;
    g.textAlign = "left";
    g.fillText("°C", 4, pad.t - 10);
    // cutoffs
    const cut = (T, label, color) => {
      g.setLineDash([5, 4]); g.strokeStyle = color; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(pad.l, Y(T)); g.lineTo(w - pad.r, Y(T)); g.stroke();
      g.setLineDash([]); g.fillStyle = color; g.textAlign = "right";
      g.fillText(label, w - pad.r - 2, Y(T) - 8);
    };
    cut(130, "body cutoff 130 °C", "#e0566a");
    if (!refine) cut(90, "finger cutoff 90 °C", "#e39a55");
    // phase markers (task mode)
    if (!refine) {
      g.textAlign = "left";
      g.fillStyle = ink;
      let lastX = -1e9;
      for (const [name, t] of vis[0].clip.info.phases) {
        if (name === "Start") continue;
        const x = X(t);
        g.strokeStyle = faint; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x, pad.t - 4); g.lineTo(x, h - pad.b); g.stroke();
        if (x - lastX > 58) { g.globalAlpha = 0.85; g.fillText(name, x + 3, pad.t - 10); g.globalAlpha = 1; lastX = x; }
      }
    }
    // series
    const line = (arr, fps, color, width) => {
      g.strokeStyle = color; g.lineWidth = width; g.beginPath();
      const n = arr.length, stride = Math.max(1, Math.floor(n / (w * 1.5)));
      for (let i = 0; i < n; i += stride) {
        const x = X(i / fps), y = Y(Math.min(arr[i], top));
        i ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.stroke();
    };
    if (refine) {
      for (const a of vis) line(a.clip.info.body_max, a.clip.info.fps, ITER_COLORS[a.clip.key], 2);
      // legend
      g.textAlign = "left";
      let lx = pad.l + 4;
      for (const a of vis) {
        g.fillStyle = ITER_COLORS[a.clip.key];
        g.fillRect(lx, pad.t - 14, 10, 3);
        g.fillStyle = ink;
        const t = `${ITER[a.clip.key].name}`;
        g.fillText(t, lx + 14, pad.t - 12);
        lx += g.measureText(t).width + 30;
      }
      g.fillStyle = ink;
      g.textAlign = "right";
      g.fillText("hottest body motor", w - pad.r - 2, pad.t - 12);
    } else {
      const a = vis[0];
      line(a.clip.info.hand_max, a.clip.info.fps, "#e39a55", 1.8);
      line(a.clip.info.body_max, a.clip.info.fps, "#e0566a", 2);
    }
    // keep the static chart in an offscreen canvas; the playhead redraws on top of it every frame
    const bgc = (this._chartBg ||= document.createElement("canvas"));
    bgc.width = cv.width; bgc.height = cv.height;
    bgc.getContext("2d").drawImage(cv, 0, 0);
    this._chartReady = true;
    this._drawPlayhead();
  }

  _drawPlayhead() {
    if (!this._chartReady) return;
    const cv = this.chart, g = cv.getContext("2d");
    const dpr = cv.width / Math.max(cv.clientWidth, 1);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(this._chartBg, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pad = this._chartPad, w = cv.clientWidth, h = cv.clientHeight, D = this._duration() || 1;
    const x = pad.l + (this.time / D) * (w - pad.l - pad.r);
    g.fillStyle = "rgba(255,255,255,.06)";
    g.fillRect(pad.l, pad.t - 4, x - pad.l, h - pad.b - pad.t + 4);
    g.strokeStyle = "#ffffff";
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x, pad.t - 4); g.lineTo(x, h - pad.b); g.stroke();
    g.fillStyle = "#ffffff";
    g.beginPath(); g.arc(x, h - pad.b, 4, 0, Math.PI * 2); g.fill();
    // time axis
    g.fillStyle = getComputedStyle(this.root).getPropertyValue("--sim-ink").trim() || "#c9ccd3";
    g.globalAlpha = 0.75;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "11px Inter, system-ui, sans-serif";
    const step = D > 40 ? 10 : 5;
    for (let t = 0; t <= D + 1e-6; t += step) g.fillText(`${t}s`, pad.l + (t / D) * (w - pad.l - pad.r), h - 8);
    g.globalAlpha = 1;
  }
}

for (const el of document.querySelectorAll("[data-sim]")) {
  try {
    el.viewer = new SimViewer(el);
  } catch (err) {
    console.error(err);
    const s = el.querySelector(".sim-status");
    if (s) { s.hidden = false; s.textContent = "This browser could not start WebGL, so the interactive viewer is unavailable."; }
  }
}
