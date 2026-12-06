(() => {
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---- teaser: the 1:1 cut on portrait / narrow screens, the 16:9 cut elsewhere (sources in index.html data-*)
  const teaser = document.getElementById("teaser");
  if (teaser) {
    const square = matchMedia("(max-width: 640px) and (orientation: portrait)").matches;
    teaser.poster = square ? teaser.dataset.squarePoster : teaser.dataset.widePoster;
    teaser.src = square ? teaser.dataset.square : teaser.dataset.wide;
    teaser.classList.toggle("is-square", square);
    if (!reduceMotion) {
      new IntersectionObserver(([e]) => {
        if (e.isIntersecting) teaser.play().catch(() => {});
        else teaser.pause();
      }, { threshold: 0.25 }).observe(teaser);
    }
  }

  // ---- gallery videos load when near the viewport and play only while visible
  const lazy = new IntersectionObserver((entries) => {
    for (const { target: v, isIntersecting } of entries) {
      if (isIntersecting) {
        if (!v.src && v.dataset.src) { v.src = v.dataset.src; v.load(); }
        if (!reduceMotion && !v.dataset.userPaused) v.play().catch(() => {});
      } else if (v.src) {
        v.pause();
      }
    }
  }, { rootMargin: "200px 0px", threshold: 0.15 });
  document.querySelectorAll("video.lazy").forEach((v) => {
    lazy.observe(v);
    if (reduceMotion) v.controls = true;
    // click toggles play / pause on gallery clips
    v.addEventListener("click", () => {
      if (v.paused) { delete v.dataset.userPaused; v.play().catch(() => {}); }
      else { v.dataset.userPaused = "1"; v.pause(); }
    });
  });

  // ---- "Replay together": restart every clip in a grid from frame 0 at the same moment
  document.querySelectorAll("[data-sync]").forEach((btn) => btn.addEventListener("click", async () => {
    const vids = [...document.getElementById(btn.dataset.sync).querySelectorAll("video")];
    vids.forEach((v) => { if (!v.src) { v.src = v.dataset.src; v.load(); } v.pause(); delete v.dataset.userPaused; });
    await Promise.all(vids.map((v) => (v.readyState >= 3 ? null : new Promise((r) => v.addEventListener("canplay", r, { once: true })))));
    vids.forEach((v) => { v.currentTime = 0; });
    vids.forEach((v) => v.play().catch(() => {}));
  }));

  // ---- jump links into a viewer tab
  document.querySelectorAll("[data-goto-task]").forEach((a) => a.addEventListener("click", () => {
    const btn = document.querySelector(`[data-sim] [data-task="${a.dataset.gotoTask}"]`);
    if (btn) setTimeout(() => btn.click(), 400);
  }));

  // ---- results tables (paper Tables I and II): [task success, constraint satisfaction] in %
  const TASKS = [
    { name: "Barbell", loads: ["0.5", "6.8", "20.4"] },
    { name: "Ladder", loads: ["0.5", "6.8", "14.2"] },
    { name: "Dolly", loads: ["10.5", "19.5", "25.0"] },
    { name: "Pallet truck", loads: ["62.1", "130.2", "243.6"] },
  ];
  const r = (...v) => { const out = []; for (let i = 0; i < v.length; i += 2) out.push([v[i], v[i + 1]]); return out; };
  const T1 = [
    { block: "Simulation, averaged over 3 seeds" },
    { name: "MLP", cells: r(0, 60, 0, 39, 0, 36, 0, 100, 0, 100, 0, 100, 0, 76, 0, 56, 0, 61, 0, 100, 0, 100, 0, 100) },
    { name: "SONIC + binary grasp", cells: r(46.4, 69, 0, 99, 0, 100, 0, 97, 0, 99, 0, 100, 53.6, 63, 0, 31, 0, 31, 0, 70, 0, 64, 0, 88) },
    { name: "GRAIL (finetuned)", cells: r(0, 99, 0, 100, 0, 100, 0, 100, 0, 100, 0, 100, 0, 90, 0, 86, 0, 93, 0, 100, 0, 94, 0, 100) },
    { name: "GRAIL (from scratch)", cells: r(49, 97, 0, 100, 0, 100, 0, 74, 0, 99, 0, 100, 4.2, 73, 0, 38, 0, 33, 0, 94, 0, 96, 0, 88) },
    { name: "MuscleMan", ours: true, cells: r(93.2, 99, 87, 100, 65.6, 100, 98.6, 100, 98.6, 100, 98.6, 100, 91.1, 99, 59.9, 100, 17.7, 100, 83.3, 100, 18.3, 100, 0, 100) },
    { block: "Hardware, % of five trials*" },
    { name: "MuscleMan", ours: true, hw: [[60, 80, "15.9 kg"], [100, 100, "14.2 kg"], [80, 100, "19.5 kg"], [80, 100, "186.5 kg"]] },
    { name: "Max. MuscleMan success", text: ["20.4 kg", "14.2 kg", "19.5 kg", "315 kg"] },
  ];
  const T2 = [
    { block: "Simulation, constraint-aware variants, averaged over 3 seeds" },
    { name: "MuscleMan-Base", cells: r(85.4, 98, 67.7, 74, 0, 99, 91.7, 94, 79.9, 81, 27.8, 50, 91.1, 96, 44.8, 89, 9.4, 70, 46.7, 68, 0, 78, 0, 95), group: "sim" },
    { name: "MuscleMan-Lagrangian", cells: r(93.2, 99, 72.9, 85, 46.4, 82, 74.3, 81, 67.4, 75, 34, 90, 91.1, 99, 26.6, 95, 13, 65, 71.7, 80, 16.7, 80, 0, 90), group: "sim" },
    { name: "MuscleMan-CBF", cells: r(91.7, 100, 87, 100, 65.6, 100, 98.6, 100, 98.6, 100, 98.6, 100, 90.6, 100, 59.9, 100, 17.7, 100, 83.3, 100, 18.3, 100, 0, 100), group: "sim" },
    { block: "Ablations of MuscleMan-Base" },
    { name: "(−) task pretraining", abl: true, cells: r(0, 38, 0, 88, 0, 88, 89.6, 100, 0, 100, 0, 100, 0, 84, 0, 69, 0, 83, 0, 100, 0, 100, 0, 100) },
    { name: "(−) refinement", abl: true, cells: r(2.8, 100, 0, 100, 0, 100, 0, 99, 0, 98, 0, 99, 1.6, 94, 0, 45, 0, 33, 0, 100, 0, 95, 0, 100) },
    { block: "Hardware, % of five trials" },
    { name: "MuscleMan-Base", hw: [[0, 20, "15.9 kg"], [0, 0, "14.2 kg"], [0, 0, "19.5 kg"], [0, 60, "186.5 kg"]], group: "hw" },
    { name: "MuscleMan-Lagrangian", hw: [[60, 80, "15.9 kg"], [40, 80, "14.2 kg"], [20, 40, "19.5 kg"], [20, 80, "186.5 kg"]], group: "hw" },
    { name: "MuscleMan-CBF", hw: [[0, 100, "15.9 kg"], [100, 100, "14.2 kg"], [80, 100, "19.5 kg"], [80, 100, "186.5 kg"]], group: "hw" },
  ];

  // highest task success per column within a group, constraint satisfaction breaks ties, nothing when all fail
  function bestOf(rows, group, key) {
    const best = new Map();
    const members = rows.filter((x) => x.group === group);
    if (!members.length) return best;
    for (let c = 0; c < members[0][key].length; c++) {
      let top = null;
      for (const m of members) {
        const [s, k] = m[key][c];
        if (s > 0 && (!top || s > top.s || (s === top.s && k > top.k))) top = { s, k, m };
      }
      if (top) best.set(c, top.m);
    }
    return best;
  }

  const fmt = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  function cell(s, c, extra, isBest) {
    const td = document.createElement("td");
    td.className = "v" + (isBest ? " best" : "") + (s > 0 ? " pos" : "");
    td.style.setProperty("--s", s / 100);
    td.style.setProperty("--c", c / 100);
    td.innerHTML = `<span class="s">${fmt(s)}</span><span class="sep">|</span><span class="c">${fmt(c)}</span>` +
      (extra ? `<span class="x">(${extra})</span>` : "");
    td.title = `task success ${fmt(s)}%, constraint satisfaction ${fmt(c)}%`;
    return td;
  }

  function build(table, rows) {
    const head = document.createElement("thead");
    head.innerHTML = `<tr><th rowspan="2" class="m">Method</th>${TASKS.map((t) => `<th colspan="3" class="task first">${t.name}</th>`).join("")}</tr>` +
      `<tr>${TASKS.map((t) => t.loads.map((l, i) => `<th class="kg${i === 0 ? " first" : ""}">${l}</th>`).join("")).join("")}</tr>`;
    table.appendChild(head);
    const body = document.createElement("tbody");
    const bestSim = bestOf(rows, "sim", "cells");
    const bestHw = bestOf(rows, "hw", "hw");
    for (const row of rows) {
      const tr = document.createElement("tr");
      if (row.block) {
        tr.className = "block";
        tr.innerHTML = `<td colspan="13">${row.block}</td>`;
        body.appendChild(tr);
        continue;
      }
      tr.className = [row.ours && "ours", row.abl && "abl"].filter(Boolean).join(" ");
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = row.name;
      tr.appendChild(th);
      if (row.cells) {
        row.cells.forEach(([s, c], i) => {
          const td = cell(s, c, null, bestSim.get(i) === row);
          if (i % 3 === 0) td.classList.add("first");
          tr.appendChild(td);
        });
      } else if (row.hw) {
        row.hw.forEach(([s, c, kg], i) => {
          const td = cell(s, c, kg, bestHw.get(i) === row);
          td.colSpan = 3;
          td.classList.add("hwcell", "first");
          tr.appendChild(td);
        });
      } else if (row.text) {
        row.text.forEach((t) => {
          const td = document.createElement("td");
          td.colSpan = 3;
          td.className = "first txt";
          td.textContent = t;
          tr.appendChild(td);
        });
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
  }
  const t1 = document.getElementById("table1"), t2 = document.getElementById("table2");
  if (t1) build(t1, T1);
  if (t2) build(t2, T2);
  document.querySelectorAll("[data-metric]").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("[data-metric]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    document.querySelectorAll("table.results").forEach((t) => { t.dataset.metric = b.dataset.metric; });
  }));

  // ---- BibTeX copy
  document.querySelectorAll(".copy").forEach((btn) => btn.addEventListener("click", async () => {
    const text = document.getElementById(btn.dataset.target).textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = "Copied";
    } catch {
      btn.textContent = "Select and copy";
    }
    setTimeout(() => { btn.textContent = "Copy"; }, 1600);
  }));

  // ---- top bar: dark while it sits over the hero, light (with a shadow) over the page
  const bar = document.querySelector(".topbar");
  const hero = document.getElementById("hero");
  const onScroll = () => {
    const overHero = hero && hero.getBoundingClientRect().bottom > bar.offsetHeight;
    bar.classList.toggle("on-dark", !!overHero);
    bar.classList.toggle("is-scrolled", !overHero && scrollY > 8);
  };
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // ---- kg ticker: repeat the items once so the CSS loop (translateX -50%) is seamless
  const track = document.querySelector(".ticker-track");
  if (track) track.innerHTML += track.innerHTML;

  // ---- count-up numbers ([data-count]) when they first appear
  function countUp(el) {
    const target = parseFloat(el.dataset.count);
    const dec = (el.dataset.count.split(".")[1] || "").length;
    if (reduceMotion || !isFinite(target)) return;
    const t0 = performance.now(), dur = 1300;
    const step = (t) => {
      const k = Math.min((t - t0) / dur, 1), e = 1 - Math.pow(1 - k, 3);
      el.textContent = (target * e).toFixed(dec);
      if (k < 1) requestAnimationFrame(step);
    };
    el.textContent = (0).toFixed(dec);
    requestAnimationFrame(step);
  }

  // ---- scroll reveal: fade / rise in once; siblings stagger
  const reveals = [...document.querySelectorAll(".reveal")];
  reveals.forEach((el) => {
    const sibs = [...el.parentElement.children].filter((x) => x.classList.contains("reveal"));
    el.style.setProperty("--d", Math.min(sibs.indexOf(el), 4));
  });
  const revealIO = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      target.classList.add("in");
      target.querySelectorAll("[data-count]").forEach(countUp);
      revealIO.unobserve(target);
    }
  }, { rootMargin: "0px 0px -8% 0px", threshold: 0.12 });
  reveals.forEach((el) => revealIO.observe(el));

  // ---- the road to 20.4 kg: one player, five loads, auto-advances through the progression
  const road = document.getElementById("road");
  if (road) {
    const vid = road.querySelector("video");
    const steps = [...road.querySelectorAll(".road-steps button")];
    const kg = road.querySelector(".road-kg b");
    const prog = road.querySelector(".road-progress i");
    let idx = 0, visible = false, started = false;
    const select = (i, play) => {
      idx = (i + steps.length) % steps.length;
      steps.forEach((b, j) => { b.setAttribute("aria-selected", String(j === idx)); b.classList.toggle("done", j < idx); });
      const b = steps[idx];
      kg.textContent = b.dataset.kg;
      vid.poster = b.dataset.poster;
      vid.src = b.dataset.src;
      prog.style.width = "0";
      if (play && visible && !reduceMotion) vid.play().catch(() => {});
    };
    steps.forEach((b, i) => b.addEventListener("click", () => { started = true; select(i, true); }));
    vid.addEventListener("ended", () => select(idx + 1, true));
    vid.addEventListener("timeupdate", () => { if (vid.duration) prog.style.width = (100 * vid.currentTime / vid.duration) + "%"; });
    vid.addEventListener("click", () => (vid.paused ? vid.play().catch(() => {}) : vid.pause()));
    if (reduceMotion) vid.controls = true;
    new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) {
        if (!started) { started = true; select(0, true); } else if (!reduceMotion) vid.play().catch(() => {});
      } else vid.pause();
    }, { threshold: 0.3 }).observe(vid);
  }
})();
