#!/usr/bin/env python3
"""Export the logged simulation rollouts for the in-browser viewer (static/sim/).

Run locally (it reads the rollout logs, scenes and thermal passes from the lab machine):

    python3 tools/export_sim.py

Writes
  static/sim/g1.bin          decimated Unitree G1 + Dex3-1 link meshes (uint16 positions, uint16 indices)
  static/sim/<clip>.bin      one file per clip: int16 link / object poses at 25 Hz, uint16 motor temperatures (0.1 C)
  static/sim/manifest.json   names, offsets, scales, object primitives and per-clip facts

Sources are the same ones the Blender renders use (paper Fig. 1 / teaser pipeline): the rollouts and scenes in
~/blendfig/fig, the per-motor temperatures of each rollout's light state dump (~/blendfig/passes/*_temps), and, for the
ladder refinement iterations of paper Fig. 3, each reference clip with its own thermal replay.
Poses get the render pipeline's 40 ms gaussian low-pass (display only) before they are resampled to 25 Hz.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import fast_simplification
import numpy as np
import trimesh

H = Path.home()
OUT = Path(__file__).resolve().parent.parent / "static" / "sim"
OUT_HZ = 25.0
POS_SCALE = 4000.0          # int16 positions: 0.25 mm steps, +-8.2 m around the clip origin
FIG23 = H / "mm/paper/scripts/fig23_claude/tasks/ladder"

LADDER_MATS = ([["tread", "alu_tread"], ["foot|wheel", "rubber"], ["ear|hinge|topcap", "plastic_dark"]], "alu")
CLIPS = {
    "barbell": dict(scene=H / "mm/paper/.fig1_build/v3/bb_scene.json", traj=H / "blendfig/fig/teaser/bb/traj_env037.npz",
                    temps=("pass", H / "blendfig/passes/barbell_pl021_35000_temps", 37),
                    mats=([["shaft", "steel"], ["plate", "bumper"]], "steel")),
    "ladder": dict(scene=H / "blendfig/fig/ladder/scene.json", traj=H / "blendfig/fig/teaser/lad/traj_env056.npz",
                   temps=("pass", H / "blendfig/passes/ladder_u042_19200_temps", 56), mats=LADDER_MATS),
    "dolly": dict(scene=H / "blendfig/fig/dolly/scene.json", traj=H / "blendfig/fig/dolly/trajs/traj_env034.npz",
                  temps=("pass", H / "blendfig/passes/dolly_dwc02_2600_temps", 34),
                  mats=([["tire", "rubber"], ["handle_pad", "rubber"], ["^plate", "zinc"]], "powder_black"),
                  payload_material="cardboard"),
    "pallet": dict(scene=H / "blendfig/fig/pallet/scene.json", traj=H / "blendfig/fig/pallet/trajs/traj_env033.npz",
                   temps=("pass", H / "blendfig/passes/pallet_pdh01_2900_temps_r3", 33),
                   mats=([["tire", "rubber"], ["handle_grip", "rubber"], ["payload", "concrete"],
                          ["fork|crossmember|bracket", "powder_black"], ["pump|bearing|axle|pivot", "steel"]], "powder_black")),
    # paper Fig. 3: the four ladder reference iterations (kinematic clips), heat from each clip's thermal replay
    "ref_v0": dict(scene=H / "blendfig/fig/ladder/scene.json", traj=FIG23 / "tl6/data/traj_v0_seed.npz",
                   temps=("score", FIG23 / "tl6/data/v0_seed.npz"), mats=LADDER_MATS),
    "ref_v1": dict(scene=H / "blendfig/fig/ladder/scene.json", traj=FIG23 / "tl6/data/traj_v1_inside.npz",
                   temps=("score", FIG23 / "tl6/data/v1_inside.npz"), mats=LADDER_MATS),
    "ref_v2": dict(scene=H / "blendfig/fig/ladder/scene.json", traj=FIG23 / "tl7/data/traj_it_b.npz",
                   temps=("score", FIG23 / "tl7/data/it_b.npz"), mats=LADDER_MATS),
    "ref_v3": dict(scene=H / "blendfig/fig/ladder/scene.json", traj=H / "blendfig/fig/ladder/traj_ref.npz",
                   temps=("score", FIG23 / "renders/score_refined.npz"), mats=LADDER_MATS),
}

# render_figure_v3.PALETTE + the teaser shots' overrides, converted to sRGB hex for three.js
PALETTE_LIN = {
    "g1_white": [0.40, 0.405, 0.42], "g1_dark": [0.018, 0.018, 0.02],
    "alu": [0.78, 0.79, 0.80], "alu_tread": [0.60, 0.61, 0.62], "rubber": [0.018, 0.018, 0.02],
    "plastic_dark": [0.035, 0.035, 0.04], "steel": [0.82, 0.83, 0.85], "bumper": [0.022, 0.022, 0.025],
    "concrete": [0.17, 0.168, 0.16], "powder_black": [0.025, 0.026, 0.03], "hub": [0.55, 0.56, 0.58],
    "zinc": [0.70, 0.71, 0.73], "cardboard": [0.56, 0.40, 0.25],
}
METAL = {"alu": (0.55, 0.30), "alu_tread": (0.5, 0.45), "steel": (0.7, 0.22), "zinc": (0.8, 0.32), "hub": (0.8, 0.35),
         "rubber": (0.0, 0.82), "plastic_dark": (0.0, 0.42), "bumper": (0.0, 0.58), "concrete": (0.0, 0.9),
         "powder_black": (0.1, 0.5), "cardboard": (0.0, 0.85), "g1_white": (0.35, 0.38), "g1_dark": (0.0, 0.42)}


def lin_to_hex(c):
    s = [12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055 for v in c]
    return "#" + "".join(f"{int(round(min(max(v, 0), 1) * 255)):02x}" for v in s)


def link_of(joint):
    return "torso_link" if joint == "waist_pitch_joint" else joint.replace("_joint", "_link")


def lowpass(x, sigma, quat=False):
    """Gaussian low-pass along axis 0 (edge padded); quaternions sign-aligned to their predecessor first."""
    x = np.asarray(x, np.float64).copy()
    if quat:
        for i in range(1, x.shape[0]):
            flip = np.sum(x[i] * x[i - 1], axis=-1) < 0
            x[i][flip] *= -1
    if sigma <= 0.05:
        return x
    r = int(3 * sigma) + 1
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    xp = np.concatenate([np.repeat(x[:1], r, 0), x, np.repeat(x[-1:], r, 0)], 0)
    out = np.zeros_like(x)
    for j, w in enumerate(k):
        out += w * xp[j:j + x.shape[0]]
    if quat:
        out /= np.linalg.norm(out, axis=-1, keepdims=True)
    return out


# ---------------------------------------------------------------------------------------------------------------------
# robot meshes


def export_meshes(scene):
    """Decimate every link STL (shared by all scenes) into one binary: per mesh uint16 positions in its bbox + indices."""
    blobs, info, total = [], {}, 0
    offset = 0
    for name, visuals in scene["links"].items():
        for vis in visuals:
            stem = Path(vis["mesh"]).stem
            if stem in info:
                continue
            m = trimesh.load(vis["mesh"], process=True)
            m.merge_vertices()
            v, f = np.asarray(m.vertices, np.float64), np.asarray(m.faces, np.int64)
            n = len(f)
            target = int(np.clip(n * 0.11, 500, 5200)) if n > 900 else n
            if target < n:
                v, f = fast_simplification.simplify(v.astype(np.float32), f.astype(np.int32), target_count=target)
            lo, hi = v.min(0), v.max(0)
            span = np.maximum(hi - lo, 1e-6)
            q = np.round((v - lo) / span * 65535).astype("<u2")
            idx = f.astype("<u2")
            assert len(v) < 65535
            pb, ib = q.tobytes(), idx.tobytes()
            info[stem] = {"o": offset, "nv": int(len(v)), "nf": int(len(f)), "lo": lo.round(6).tolist(), "span": span.round(6).tolist()}
            blobs += [pb, ib]
            offset += len(pb) + len(ib)
            if offset % 4:
                pad = 4 - offset % 4
                blobs.append(b"\0" * pad)
                offset += pad
            total += len(f)
    (OUT / "g1.bin").write_bytes(b"".join(blobs))
    print(f"g1.bin {offset / 1e6:.2f} MB, {total} faces, {len(info)} meshes")
    return info


# ---------------------------------------------------------------------------------------------------------------------
# temperatures


def pass_temps(pass_dir, env, traj):
    sd = Path(pass_dir) / "state_dump"
    dump = np.load(sd / "state_dump.npz", allow_pickle=True)
    static = json.loads((sd / "state_dump.json").read_text())
    names = list(static["body_temp_joint_names"]) + list(static["hand_temp_joint_names"])
    T = np.concatenate([dump["body_temp_degC"][:, env], dump["hand_temp_degC"][:, env]], 1)
    lnames = [str(n) for n in traj["link_names"]]
    tp = traj["link_pos"][:, lnames.index("pelvis")]
    rp = dump["robot_root_pos_w"][:, env]
    best = None
    for off in range(0, max(1, rp.shape[0] - tp.shape[0] + 1)):
        seg = rp[off:off + tp.shape[0]]
        if seg.shape[0] < tp.shape[0]:
            break
        err = np.abs((seg - seg[0]) - (tp - tp[0])).max()
        if best is None or err < best[1]:
            best = (off, err)
    off, err = best
    idx = np.minimum(np.arange(tp.shape[0]) + off, T.shape[0] - 1)
    hand = np.array([False] * len(static["body_temp_joint_names"]) + [True] * len(static["hand_temp_joint_names"]))
    return names, T[idx], hand, f"state dump offset {off}, align err {err:.2e} m"


def score_temps(score, traj):
    S = np.load(score)
    names = [str(n) for n in S["names"]]
    hz = float(traj["fps"])
    T = traj["link_pos"].shape[0]
    idx = np.clip(np.searchsorted(S["time"], np.arange(T) / hz), 0, len(S["time"]) - 1)
    hand = np.array(["_hand_" in n for n in names])
    return names, S["temperature"][idx], hand, "thermal replay"


# ---------------------------------------------------------------------------------------------------------------------
# clips


def classify(name, rules, default):
    import re
    for pattern, key in rules:
        if re.search(pattern, name):
            return key
    return default


def phase_marks(key, t, link_pos, names, obj_pos):
    """Phase markers for the timeline (labels of paper Fig. 1), found from the logged motion: the hands leaving their
    standing pose (grab), the object leaving the ground / moving / settling."""
    hand = 0.5 * (link_pos[:, names.index("left_hand_palm_link"), 2] + link_pos[:, names.index("right_hand_palm_link"), 2])
    h0 = np.median(hand[: max(5, int(2 * OUT_HZ))])
    first = lambda m: float(t[np.argmax(m)]) if m.any() else None            # noqa: E731
    last = lambda m: float(t[len(m) - 1 - np.argmax(m[::-1])]) if m.any() else None  # noqa: E731
    grab = first(hand < h0 - 0.12) if key == "barbell" else first(np.abs(hand - h0) > 0.12)
    oz, ox = obj_pos[:, 2], obj_pos[:, 0]
    dx = np.abs(ox - ox[0])
    if key == "barbell":
        marks = [("Grab", grab), ("Catch", first(oz > 1.0)), ("Front rack", first(oz > 1.12)),
                 ("Jerk", first(oz > 1.30)), ("Hold", first(oz > 1.43))]
    elif key == "pallet":
        v = np.abs(np.gradient(ox, t))
        marks = [("Grab", grab), ("Push", first(dx > 0.05)), ("Stop", last(v > 0.05))]
    elif key == "dolly":
        up = oz > oz[0] + 0.02
        marks = [("Grab & tilt", grab), ("Roll", first(dx > 0.8)), ("Set down", last(up))]
    else:   # ladder and its reference iterations
        up = oz > oz[0] + 0.05
        marks = [("Grab", grab), ("Lift", first(up)), ("Carry", first(dx > 0.1)), ("Set down", last(up))]
    return [["Start", 0.0]] + [[n, round(v, 2)] for n, v in marks if v is not None]


def export_clip(key, spec, mesh_info, robot_ref):
    scene = json.loads(Path(spec["scene"]).read_text())
    traj = dict(np.load(spec["traj"], allow_pickle=False))
    hz = float(traj["fps"]) if "fps" in traj else 50.0
    meta = json.loads(str(traj["meta"])) if "meta" in traj else {}
    names = [str(n) for n in traj["link_names"]]
    assert names == robot_ref["links"], key

    if spec["temps"][0] == "pass":
        jn, temps, hand, tnote = pass_temps(spec["temps"][1], spec["temps"][2], traj)
    else:
        jn, temps, hand, tnote = score_temps(spec["temps"][1], traj)

    # object bodies: rigid object -> one body; articulated -> object_body_*; dolly payload boxes appended
    rules, default = spec["mats"]
    articulated = bool(scene["object"].get("bodies")) and "object_body_pos" in traj
    if articulated:
        bnames = [str(b) for b in traj["object_body_names"]]
        bpos, bquat = traj["object_body_pos"], traj["object_body_quat"]
    else:
        bnames = ["root"]
        bpos, bquat = traj["object_pos"][:, None], traj["object_quat"][:, None]
    prims = []
    for p in scene["object"]["primitives"]:
        body = p.get("body") if articulated else "root"
        q = {"k": p["kind"], "b": bnames.index(body), "m": classify(p["name"], rules, default),
             "p": [round(v, 6) for v in p["pos"]], "q": [round(v, 7) for v in p["quat"]],
             "s": [round(v, 6) for v in p["scale"]], "ax": p.get("axis") or "Z"}
        if p["kind"] in ("capsule", "cylinder"):
            q["r"], q["h"] = p["radius"], p["height"]
        elif p["kind"] == "sphere":
            q["r"] = p["radius"]
        elif p["kind"] == "cube":
            q["size"] = p["size"]
        elif p["kind"] == "mesh":
            q["pts"] = np.round(np.asarray(p["points"], float), 5).tolist()
            q["faces"] = p["faces"]
        prims.append(q)
    if "payload_pos" in traj and scene.get("payload"):
        pp, pq = traj["payload_pos"], traj["payload_quat"]
        near = (np.linalg.norm(pp[:, :, :2] - traj["object_pos"][:, None, :2], axis=-1) < 2.0) & (pp[:, :, 2] > -0.2) & (pp[:, :, 2] < 3.0)
        for ni, (sx, sy, sz) in enumerate(scene["payload"]["sizes"]):
            if near[:, ni].mean() < 0.5:
                continue
            bnames.append(f"payload_{ni}")
            bpos = np.concatenate([bpos, pp[:, ni:ni + 1]], 1)
            bquat = np.concatenate([bquat, pq[:, ni:ni + 1]], 1)
            prims.append({"k": "cube", "b": len(bnames) - 1, "m": spec.get("payload_material", "concrete"),
                          "p": [0, 0, 0], "q": [1, 0, 0, 0], "s": [sx, sy, sz], "ax": "Z", "size": 1.0})

    # display low-pass (the render pipeline's 40 ms) then resample to OUT_HZ
    sig = 0.040 * hz
    lp, lq = lowpass(traj["link_pos"], sig), lowpass(traj["link_quat"], sig, True)
    bp, bq = lowpass(bpos, sig), lowpass(bquat, sig, True)
    n_in = lp.shape[0]
    t_out = np.arange(0, (n_in - 1) / hz + 1e-9, 1.0 / OUT_HZ)
    src = t_out * hz
    i0 = np.floor(src).astype(int)
    i1 = np.minimum(i0 + 1, n_in - 1)
    w = (src - i0)[:, None, None]

    def rs(a, quat=False):
        out = (1 - w) * a[i0] + w * a[i1]
        if quat:
            out /= np.linalg.norm(out, axis=-1, keepdims=True)
        return out

    lp, lq, bp, bq = rs(lp), rs(lq, True), rs(bp), rs(bq, True)
    tr = temps[np.round(src).astype(int).clip(0, n_in - 1)]
    T = len(t_out)
    origin = np.array([np.round(lp[:, 0, 0].mean(), 2), np.round(lp[:, 0, 1].mean(), 2), 0.0])
    allpos = np.concatenate([lp.reshape(-1, 3), bp.reshape(-1, 3)]) - origin
    assert np.abs(allpos).max() * POS_SCALE < 32767, (key, np.abs(allpos).max())

    def qpos(a):
        return np.round((a - origin) * POS_SCALE).astype("<i2")

    def qquat(a):
        a = a.copy()
        a[a[..., 0] < 0] *= -1          # canonical hemisphere (w >= 0); the viewer interpolates with a sign check
        return np.round(a * 32767).astype("<i2")

    parts = [qpos(lp), qquat(lq), qpos(bp), qquat(bq), np.clip(np.round(tr * 10), 0, 65535).astype("<u2")]
    offs, o = [], 0
    blob = b""
    for p in parts:
        b = p.tobytes()
        offs.append(o)
        blob += b
        o += len(b)
        if o % 4:
            blob += b"\0" * (4 - o % 4)
            o += 4 - o % 4
    (OUT / f"{key}.bin").write_bytes(blob)

    bmax, hmax = tr[:, ~hand].max(1), tr[:, hand].max(1)
    marks = phase_marks(key, t_out, lp, names, rs(lowpass(traj["object_pos"], sig)[:, None])[:, 0])
    grab = next((v for n, v in marks if n.startswith("Grab")), 0.0)
    start = round(max(0.0, grab - 2.5), 2) if spec["temps"][0] == "pass" else 0.0
    info = {"file": f"{key}.bin", "bytes": o, "fps": OUT_HZ, "frames": int(T), "duration": round((T - 1) / OUT_HZ, 3),
            "origin": origin.tolist(), "bodies": bnames, "prims": prims,
            "off": {"lp": offs[0], "lq": offs[1], "bp": offs[2], "bq": offs[3], "temp": offs[4]},
            "joints": jn, "hand": hand.astype(int).tolist(),
            "peak_body": round(float(bmax.max()), 1), "peak_hand": round(float(hmax.max()), 1),
            "body_max": np.round(bmax, 1).tolist(), "hand_max": np.round(hmax, 1).tolist(),
            "source_hz": hz, "phases": marks, "start": start, "meta": {k: meta[k] for k in ("source", "success", "pin_kg", "env") if k in meta}}
    print(f"{key:8s} {T:5d} frames ({info['duration']:.1f} s) {o / 1e6:.2f} MB  bodies={len(bnames)} prims={len(prims)} "
          f"peak body {info['peak_body']} C hand {info['peak_hand']} C  [{tnote}]  meta={info['meta']}\n    start {start} phases {marks}")
    return info


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    scene0 = json.loads(CLIPS["ladder"]["scene"].read_text())
    links = list(scene0["links"].keys())
    mesh_info = export_meshes(scene0)
    robot = {"links": links, "visuals": []}
    # which motor colours each link in the temperature view (render_shot.py's rule: white links and the Dex3 fingers;
    # the palm takes the wrist-yaw motor, the head and logo the waist-pitch motor)
    for name in links:
        vs = []
        for vis in scene0["links"][name]:
            vs.append({"mesh": Path(vis["mesh"]).stem, "mat": vis["material"], "xyz": vis["xyz"], "rpy": vis["rpy"]})
        robot["visuals"].append(vs)
    clips = {k: export_clip(k, s, mesh_info, robot) for k, s in CLIPS.items()}

    def heat_joint(link, mat, joints):
        if mat == "dark" and not ("hand_" in link and "palm" not in link):
            return -1
        side = link.split("_")[0]
        target = {"left_hand_palm_link": "left_wrist_yaw_joint", "right_hand_palm_link": "right_wrist_yaw_joint",
                  "logo_link": "waist_pitch_joint", "head_link": "waist_pitch_joint"}.get(link)
        for j, jn in enumerate(joints):
            if (target and jn == target) or (not target and link_of(jn) == link):
                return j
        return -1

    for c in clips.values():
        c["heat"] = [heat_joint(n, robot["visuals"][i][0]["mat"], c["joints"]) for i, n in enumerate(links)]
    palette = {k: {"c": lin_to_hex(v), "metal": METAL.get(k, (0, 0.5))[0], "rough": METAL.get(k, (0, 0.5))[1]}
               for k, v in PALETTE_LIN.items()}
    manifest = {"pos_scale": POS_SCALE, "meshes": mesh_info, "robot": robot, "palette": palette, "clips": clips,
                "temp_limits": {"body": 130.0, "hand": 90.0, "lo": 40.0}}
    (OUT / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")))
    print("manifest.json", round((OUT / "manifest.json").stat().st_size / 1e3), "kB")


if __name__ == "__main__":
    main()
