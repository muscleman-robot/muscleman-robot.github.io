# MuscleMan: Safe Humanoid Whole-Body Dexterous Loco-Manipulation of Heavy Objects

Project page for MuscleMan, served by GitHub Pages at https://muscleman-robot.github.io/.
Plain HTML, CSS and JavaScript with no build step. Every claim, number and figure follows the RSS 2027 paper draft.

| File | What it is |
|---|---|
| `index.html` | the page: full-screen hero (the four hardware takes as chapters), authors and links (arXiv, Code, 3D replay, BibTeX), teaser, interactive viewer, method, results, development trials, BibTeX |
| `static/css/style.css` | all styles (light page, dark viewer; breakpoints at 980 and 720 px) |
| `static/js/main.js` | hero chapter player, teaser source choice, lazy gallery videos, "Replay together", results Tables I and II (data arrays), BibTeX copy |
| `static/js/sim-viewer.js` | the interactive rollout viewer (three.js, ES module) |
| `static/js/vendor/` | three.js r169 and the three add-ons the viewer imports, vendored so the page has no CDN dependency |
| `static/sim/` | viewer data written by `tools/export_sim.py` (about 6.4 MB) |
| `tools/export_sim.py` | exports the logged Isaac Lab rollouts, scenes and motor temperatures for the viewer |

## Preview locally

```
python3 serve.py 8770
```

then open http://127.0.0.1:8770/ (default port 8000). Unlike `python3 -m http.server`, it answers HTTP range requests,
which browsers use to seek in videos and which GitHub Pages supports. It binds to 127.0.0.1 only.

## Cache busting

`index.html` loads `style.css`, `main.js` and `sim-viewer.js` with a `?v=` query. GitHub Pages lets browsers reuse those
files for 10 minutes, so after changing any of them, bump the `?v=` value in `index.html` in the same commit (the teaser video and poster URLs carry one too);
otherwise a returning visitor can get the new page with the old stylesheet or script.

## Interactive viewer

Each `<div class="sim" data-sim>` in `index.html` is one viewer. The one in "Play with the simulated rollouts" replays one
clip per tab (clean and jerk, ladder, two-wheel dolly, pallet truck); the one under "242 °C → 72 °C in four iterations"
(`data-task="refine"`, `data-iters` = the iterations shown first) puts the four ladder reference iterations of paper
Fig. 3 side by side. Links are
coloured by each motor's estimated temperature on the paper Fig. 1 scale (40 °C grey up to the 130 °C body / 90 °C
finger cutoff, crimson). Camera presets per tab are in `TASKS` at the top of `sim-viewer.js`.

To regenerate the data (on the lab machine, which has the rollout logs and thermal passes): `python3 tools/export_sim.py`.
Each clip is a small binary file (int16 poses at 25 Hz, uint16 temperatures at 0.1 °C) described by `manifest.json`.

## How it works (animated step cards)

Step 1 cycles the four `static/videos/refine/` clips with meters set from the paper Fig. 3 numbers (`ITERS` in
`main.js`). Step 2 is an inline SVG with CSS / SMIL flow animation. Step 3 draws the hottest body and finger motor
temperatures of the viewer's ladder clip (`body_max` / `hand_max` in `static/sim/manifest.json`, max-pooled to 120
points and inlined as `data-v` and path data in `index.html`); regenerate them if the ladder export changes. Hovering the
chart scrubs it. All of it stops off screen and under `prefers-reduced-motion`.

## Hero and teaser video

The first screen plays the four headline hardware takes (`static/videos/hw/`, 1080p, real time, with the teaser's per-take
levels / saturation grade from its `prep_cam.sh`, since the camera originals are flat log-style) one after another as
chapters, like the previous site's hero; each `.chapter` button in `index.html` carries its clip, poster, kg and labels.

`static/videos/teaser/teaser_16x9.mp4` (v11) plays on wide screens and `teaser_1x1.mp4` on portrait
phones in the Teaser section, muted and without controls (a click toggles it). To swap in a new
cut, re-encode it to the same two file names (H.264, CRF about 24, `-movflags +faststart`, no audio) and replace the
posters `static/img/posters/teaser_16x9.jpg` and `teaser_1x1.jpg`. If the names change, edit the `data-wide` /
`data-square` attributes at the "TEASER VIDEO: swap point" comment in `index.html`.

## Other media

- `static/videos/hw/`: hardware takes. `barbell_20.4kg`, `ladder_14.2kg`, `dolly_19.5kg` and `pallet_315kg` are the four
  headline results (real time); `full_*` are earlier barbell development trials.
- `static/videos/cmp/`: paper Fig. 4 baseline failures next to MuscleMan, same camera and speed.
- `static/videos/refine/`: the four ladder reference iterations of paper Fig. 3.
- `static/img/posters/`: each video's first frame; `static/img/paper/`: paper Fig. 2 (jpg shown, png on click);
  `static/img/og.jpg`: the 1200×630 link-preview image.

Gallery videos load when scrolled near and play only while visible; clicking one toggles play.

## Authors and anonymity

The draft is anonymous. `<html data-anonymous="false">` shows the author list; set it to `"true"` to hide authors,
affiliations and the named BibTeX entry during review.

## arXiv and code links

The title block has four buttons: arXiv and Code, each disabled ("soon") until the arXiv entry / code release exists,
then "Try the 3D replay" (jumps to the viewer) and BibTeX.
Replace each of the two `<span class="btn is-disabled">` in `index.html` with an `<a class="btn" href="...">` link.
