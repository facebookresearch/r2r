(function () {
  "use strict";

  const COLORS = { ref: "#4A72E8", same: "#2e9e5b", diff: "#d64545", gt: "#8A919B", sigmaSame: "#F0965A", sigmaDiff: "#ff7a7a" };
  const OUTLIER_MODES = [
    { key: "unfiltered_ff", label: "Without filtering", row: "R2R · all 40 frames" },
    { key: "filtered_ff", label: "With same-scene filter", row: "R2R + same-scene filter" },
    { key: "filtered_ba", label: "Filter + guided BA", row: "R2R + same-scene filter + BA" },
  ];

  // ---------- helpers ----------

  function $(id) { return document.getElementById(id); }

  function el(tag, className, html) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (html !== undefined) node.innerHTML = html;
    return node;
  }

  function b64bytes(text) {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function gunzip(text) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser cannot decompress the data (DecompressionStream missing). Please use a current Chrome, Edge, Firefox or Safari.");
    }
    const stream = new Blob([b64bytes(text)]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function lut(stops) {
    const out = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = (i / 255) * (stops.length - 1);
      const k = Math.min(Math.floor(t), stops.length - 2);
      const f = t - k;
      for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(stops[k][c] * (1 - f) + stops[k + 1][c] * f);
    }
    return out;
  }

  const INFERNO = lut([[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]]);

  function lutColor(table, value) {
    const i = Math.max(0, Math.min(255, Math.round(value * 255))) * 3;
    return `rgb(${table[i]},${table[i + 1]},${table[i + 2]})`;
  }

  function fmt(value, digits) { return Number(value).toFixed(digits === undefined ? 1 : digits); }

  function segmented(container, modes, onSelect, initial) {
    container.innerHTML = "";
    const buttons = modes.map((mode, i) => {
      const button = el("button", i === (initial || 0) ? "active" : "", mode.label);
      button.addEventListener("click", () => {
        buttons.forEach((b) => b.classList.toggle("active", b === button));
        onSelect(mode);
      });
      container.appendChild(button);
      return button;
    });
    return buttons;
  }

  const tooltip = $("tooltip");
  function showTip(event, html) {
    tooltip.innerHTML = html;
    tooltip.style.display = "block";
    const x = Math.min(event.clientX + 14, window.innerWidth - tooltip.offsetWidth - 8);
    tooltip.style.left = x + "px";
    tooltip.style.top = event.clientY + 16 + "px";
  }
  function hideTip() { tooltip.style.display = "none"; }

  async function decodeWebp(text) {
    const blob = new Blob([b64bytes(text)], { type: "image/webp" });
    return { blob, bitmap: await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" }) };
  }

  function bitmapPixels(bitmap) {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
  }

  async function loadPhotos(list) {
    return Promise.all(list.map(async (text) => {
      const { blob, bitmap } = await decodeWebp(text);
      return { bitmap, url: URL.createObjectURL(blob), pixels: null };
    }));
  }

  function photoPixels(photo) {
    if (!photo.pixels) photo.pixels = bitmapPixels(photo.bitmap);
    return photo.pixels;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("cannot load " + src));
      document.body.appendChild(s);
    });
  }

  // Unprojects a variant's depth codes through its cameras; colours come from the photos.
  async function decodeCloud(view, photos) {
    const depth = view.depth;
    if (depth._decoded) return depth._decoded;
    const codes = new Uint16Array((await gunzip(depth.data)).buffer);
    const [frameCount, rows, cols] = depth.shape;
    const s = depth.stride;
    const offset = Math.floor(s / 2);
    const range = depth.hi - depth.lo;
    const points = new Float32Array(depth.count * 3);
    const colors = new Uint8Array(depth.count * 3);
    const frames = new Uint8Array(depth.count);
    let n = 0;
    for (let f = 0; f < frameCount; f++) {
      const p = view.cameras[f];
      const k = view.intrinsics[f];
      const photo = photos[view.photos[f]];
      const pixels = photoPixels(photo);
      const width = photo.bitmap.width;
      for (let y = 0; y < rows; y++) {
        let code = 0;
        const v = offset + y * s;
        for (let x = 0; x < cols; x++) {
          code = (code + codes[(f * rows + y) * cols + x]) & 0xffff;
          if (code === 0) continue;
          const d = Math.exp(depth.lo + ((code - 1) / 65534) * range);
          const u = offset + x * s;
          const cx = ((u - k[0][2]) / k[0][0]) * d;
          const cy = ((v - k[1][2]) / k[1][1]) * d;
          points[n * 3] = p[0][0] * cx + p[0][1] * cy + p[0][2] * d + p[0][3];
          points[n * 3 + 1] = p[1][0] * cx + p[1][1] * cy + p[1][2] * d + p[1][3];
          points[n * 3 + 2] = p[2][0] * cx + p[2][1] * cy + p[2][2] * d + p[2][3];
          const i = (v * width + u) * 4;
          colors[n * 3] = pixels[i];
          colors[n * 3 + 1] = pixels[i + 1];
          colors[n * 3 + 2] = pixels[i + 2];
          frames[n] = f;
          n++;
        }
      }
    }
    depth._decoded = { points, colors, frames };
    return depth._decoded;
  }

  function cameraColor(globalFrame, frames) {
    if (globalFrame === 0) return COLORS.ref;
    return frames[globalFrame].same_scene ? COLORS.same : COLORS.diff;
  }

  function buildCameras(view, frames, size) {
    const cameras = [];
    view.frames.forEach((g, local) => {
      cameras.push({ pose: view.cameras[local], K: view.intrinsics[local], size, color: cameraColor(g, frames), dashed: g !== 0 && !frames[g].same_scene, gt: false, frame: g });
      if (view.gt_cameras[local]) cameras.push({ pose: view.gt_cameras[local], K: view.intrinsics[local], size, color: COLORS.gt, gt: true, frame: g });
    });
    return cameras;
  }

  function buildEllipsoids(view, frames) {
    if (!view.translation_sigma) return [];
    const out = [];
    view.translation_sigma.forEach((sigma, local) => {
      if (!sigma) return;
      const pose = view.cameras[local];
      const g = view.frames[local];
      out.push({ center: [pose[0][3], pose[1][3], pose[2][3]], axes: sigma.axes, half: sigma.half, frame: g, color: frames[g].same_scene ? COLORS.sigmaSame : COLORS.sigmaDiff });
    });
    return out;
  }

  function frustumSize(view) { return Math.max(0.035, Math.min(0.18, view.camera_scale * 0.45)); }

  // ---------- pose errors ----------

  // Rows of a 3x4 pose as a 4x4 row-major array.
  function mat4(pose) { return [...pose[0], ...pose[1], ...pose[2], 0, 0, 0, 1]; }

  function mul4(a, b) {
    const out = new Array(16).fill(0);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
    return out;
  }

  // Inverse of an affine 4x4 [A t; 0 1]: [A^-1, -A^-1 t].
  function inv4(m) {
    const [a, b, c, d, e, f, g, h, i] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
    const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    const A = [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
      (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
      (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
    const t = [m[3], m[7], m[11]];
    const u = [0, 1, 2].map((r) => -(A[r * 3] * t[0] + A[r * 3 + 1] * t[1] + A[r * 3 + 2] * t[2]));
    return [A[0], A[1], A[2], u[0], A[3], A[4], A[5], u[1], A[6], A[7], A[8], u[2], 0, 0, 0, 1];
  }

  const degrees = (cos) => (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;

  // Errors of every pair of same-scene frames, computed as in the evaluation: poses are stored camera-to-world, the
  // relative pose of pair (i, j) is world-to-camera_j times camera-to-world_i, and it is compared with the ground
  // truth's by rotation angle and by the angle between the translation directions.
  function pairErrors(view, frames) {
    const local = view.frames.map((g, l) => (frames[g].same_scene && view.gt_cameras[l] ? l : -1)).filter((l) => l >= 0);
    const rotation_deg = [], translation_deg = [];
    for (let x = 0; x < local.length; x++) {
      for (let y = x + 1; y < local.length; y++) {
        const i = local[x], j = local[y];
        const p = mul4(inv4(mat4(view.cameras[j])), mat4(view.cameras[i]));
        const q = mul4(inv4(mat4(view.gt_cameras[j])), mat4(view.gt_cameras[i]));
        let trace = 0;
        for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) trace += p[r * 4 + c] * q[r * 4 + c];
        rotation_deg.push(degrees((trace - 1) / 2));
        const tp = [p[3], p[7], p[11]], tq = [q[3], q[7], q[11]];
        const norm = Math.hypot(...tp) * Math.hypot(...tq);
        translation_deg.push(norm > 1e-12 ? degrees((tp[0] * tq[0] + tp[1] * tq[1] + tp[2] * tq[2]) / norm) : 0);
      }
    }
    return { rotation_deg, translation_deg };
  }

  function median(values) {
    const v = values.slice().sort((x, y) => x - y);
    return v.length % 2 ? v[(v.length - 1) / 2] : 0.5 * (v[v.length / 2 - 1] + v[v.length / 2]);
  }

  // ---------- section 1: same-scene filtering and guided BA ----------

  class OutlierSection {
    constructor() {
      this.viewer = new window.R2RViewer($("out-viewer"));
      this.viewer.onSigmaToggle = () => this.render();
      this.mode = OUTLIER_MODES[2];
      this.modeButtons = segmented($("out-mode"), OUTLIER_MODES, (mode) => { this.mode = mode; this.render(); }, 2);
      $("out-tint").addEventListener("change", () => this.render());
      $("out-size").addEventListener("input", (e) => this.viewer.setPointSize(parseFloat(e.target.value)));
      this.viewer.setPointSize(parseFloat($("out-size").value));
    }

    async setSample(sample, photos) {
      this.sample = sample;
      this.photos = photos;
      this.data = sample.outliers;
      this.buildGrid();
      this.buildChart();
      this.buildTable();
      await this.render();
    }

    kept(frame) { return this.data.kept.indexOf(frame) >= 0; }

    async render() {
      const data = this.data;
      this.rows.forEach((row, i) => row.classList.toggle("active", OUTLIER_MODES[i] === this.mode));
      const view = data.variants[this.mode.key];
      const cloud = await decodeCloud(view, this.photos);
      let colors = cloud.colors;
      if ($("out-tint").checked) {
        colors = new Uint8Array(cloud.colors);
        for (let i = 0; i < cloud.frames.length; i++) {
          const g = view.frames[cloud.frames[i]];
          if (!data.frames[g].same_scene) {
            colors[i * 3] = Math.round(colors[i * 3] * 0.35 + 214 * 0.65);
            colors[i * 3 + 1] = Math.round(colors[i * 3 + 1] * 0.35 + 69 * 0.65);
            colors[i * 3 + 2] = Math.round(colors[i * 3 + 2] * 0.35 + 69 * 0.65);
          }
        }
      }
      this.viewer.setScene({
        points: cloud.points,
        colors,
        cameras: buildCameras(view, data.frames, data.image_size),
        ellipsoids: buildEllipsoids(view, data.frames),
        frustumSize: frustumSize(view),
      });
      this.viewer.setBadge(`${view.frames.length} frames reconstructed` + (view.translation_sigma && this.viewer.showSigma ? " · 1σ translation uncertainty" : ""));
      this.updateGrid();
    }

    // One row per step. The filtered steps reconstruct exactly the frames of the sample's 10-frame set, so their
    // per-pair errors are the stored ones; the unfiltered step's are computed from its poses.
    buildTable() {
      const data = this.data;
      const stored = { filtered_ff: "ff", filtered_ba: "ba" };
      const inliers = data.frames.filter((f) => f.same_scene).length;
      const values = OUTLIER_MODES.map((mode) => {
        const view = data.variants[mode.key];
        const ten = this.sample.ten && this.sample.ten.variants[stored[mode.key]];
        const errors = ten && ten.errors ? ten.errors : pairErrors(view, data.frames);
        const filtered = mode.key !== "unfiltered_ff";
        const precision = filtered ? data.precision : (inliers - 1) / (data.frames.length - 1);
        return [`${filtered ? data.kept.length : data.frames.length}/${data.frames.length}`, precision, view.auc.auc3,
          view.auc.auc30, median(errors.rotation_deg), median(errors.translation_deg)];
      });
      // Digits, unit, and whether higher is better (null: no ranking). The best value of a column is highlighted
      // like the paper's tables when it is unique.
      const columns = [[0, "", null], [2, "", true], [1, "", true], [1, "", true], [2, "°", false], [2, "°", false]];
      const shown = (v, c) => (columns[c][2] === null ? v : Number(fmt(v, columns[c][0])));
      const body = values.map((row, r) => {
        const cells = row.map((v, c) => {
          const [digits, unit, higher] = columns[c];
          let cls = "";
          if (higher !== null) {
            const all = values.map((other) => shown(other[c], c));
            const best = higher ? Math.max(...all) : Math.min(...all);
            if (all.filter((x) => x === best).length === 1 && shown(v, c) === best) cls = ' class="best"';
          }
          return `<td${cls}>${higher === null ? v : fmt(v, digits) + unit}</td>`;
        });
        return `<tr class="step" tabindex="0"><td>${OUTLIER_MODES[r].row}</td>${cells.join("")}</tr>`;
      });
      const table = $("out-table");
      table.innerHTML = "<thead><tr><th>step</th><th>frames used</th><th>precision</th><th>AUC@3</th><th>AUC@30</th>" +
        "<th>median rot.</th><th>median transl.</th></tr></thead><tbody>" + body.join("") + "</tbody>";
      this.rows = [...table.querySelectorAll("tbody tr")];
      this.rows.forEach((row, i) => {
        row.addEventListener("click", () => this.modeButtons[i].click());
        row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.modeButtons[i].click(); } });
      });
    }

    buildGrid() {
      const grid = $("out-grid");
      grid.innerHTML = "";
      const [w, h] = this.data.image_size;
      grid.style.setProperty("--aspect", `${w} / ${h}`);
      this.tiles = this.data.frames.map((frame, g) => {
        const tile = el("div", "frame " + (g === 0 ? "ref" : frame.same_scene ? "same" : "diff"));
        tile.style.setProperty("--aspect", `${w} / ${h}`);
        const img = el("img");
        img.src = this.photos[g].url;
        img.alt = `frame ${g}`;
        img.loading = "lazy";
        tile.appendChild(img);
        tile.appendChild(el("span", "idx", g === 0 ? "query" : String(g)));
        if (g > 0) {
          const bar = el("div", "score");
          const fill = el("span");
          fill.style.width = `${Math.round(this.data.scores[g - 1] * 100)}%`;
          bar.appendChild(fill);
          tile.appendChild(bar);
        }
        tile.appendChild(el("span", "mark"));
        tile.addEventListener("mouseenter", () => this.viewer.setHighlight(g));
        tile.addEventListener("mouseleave", () => { this.viewer.setHighlight(null); hideTip(); });
        tile.addEventListener("mousemove", (e) => showTip(e, this.tipText(g)));
        grid.appendChild(tile);
        return tile;
      });
    }

    tipText(g) {
      const f = this.data.frames[g];
      if (g === 0) return `query frame · ${f.dataset} / ${f.scene}`;
      const score = this.data.scores[g - 1];
      const verdict = this.kept(g) ? "kept" : "rejected";
      return `frame ${g} · ${f.dataset} / ${f.scene}<br>${f.same_scene ? "same scene" : "different scene"} · score ${fmt(score, 3)} · ${verdict}`;
    }

    updateGrid() {
      const filtered = this.mode.key !== "unfiltered_ff";
      this.tiles.forEach((tile, g) => {
        const mark = tile.querySelector(".mark");
        const kept = g === 0 || this.kept(g);
        mark.className = "mark" + (filtered && g > 0 ? (kept ? " keep" : " drop") : "");
        mark.textContent = filtered && g > 0 ? (kept ? "✓" : "✕") : "";
        tile.classList.toggle("dim", filtered && !kept);
      });
    }

    buildChart() {
      const data = this.data;
      const n = data.scores.length;
      const W = 1000, H = 190, L = 44, R = 12, T = 14, B = 34;
      const bw = (W - L - R) / n;
      const y = (v) => T + (1 - v) * (H - T - B);
      let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Same-scene score of every frame">`;
      [0, 0.25, 0.5, 0.75, 1].forEach((v) => {
        svg += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#eef1f5"/>`;
        svg += `<text x="${L - 8}" y="${y(v) + 4}" font-size="11" text-anchor="end" fill="#5B636E">${v}</text>`;
      });
      data.scores.forEach((s, i) => {
        const g = i + 1;
        const color = data.frames[g].same_scene ? COLORS.same : COLORS.diff;
        svg += `<rect x="${L + i * bw + 1.5}" y="${y(s)}" width="${bw - 3}" height="${Math.max(0.5, y(0) - y(s))}" fill="${color}" rx="2"><title>frame ${g}: ${fmt(s, 3)}</title></rect>`;
        if (g % 5 === 0 || g === 1) svg += `<text x="${L + i * bw + bw / 2}" y="${H - B + 16}" font-size="10" text-anchor="middle" fill="#5B636E">${g}</text>`;
      });
      const ty = y(data.threshold);
      svg += `<line x1="${L}" x2="${W - R}" y1="${ty}" y2="${ty}" stroke="#1d2433" stroke-dasharray="6 4" stroke-width="1.5"/>`;
      svg += `<text x="${W - R}" y="${ty - 6}" font-size="12" text-anchor="end" fill="#1d2433">global threshold ${data.threshold}</text>`;
      svg += `<text x="${(W + L) / 2}" y="${H - 4}" font-size="11" text-anchor="middle" fill="#5B636E">frame</text>`;
      svg += "</svg>";
      $("out-chart").innerHTML = svg + `<div class="caption">Same-scene probability of every frame against the query, from one 40-frame forward pass (green: same scene, red: different scene).</div>`;
    }
  }

  // ---------- section 2: dense matching ----------

  class MatchingSection {
    constructor() {
      this.normalize = "probability";
      segmented($("m-norm"), [{ key: "probability", label: "match probability" }, { key: "relative", label: "relative to best match" }], (m) => {
        this.normalize = m.key;
        $("m-colorbar-max").textContent = m.key === "probability" ? "match probability 1" : "exp(logit − max logit) 1";
        this.drawTargets();
      });
      $("m-opacity").addEventListener("input", () => this.drawTargets());
      $("m-show-ba").addEventListener("change", () => this.drawTargets());
      ["p-a", "p-b", "p-n", "p-min", "p-accepted"].forEach((id) => $(id).addEventListener("input", () => this.drawPair()));
      const bar = $("m-colorbar");
      const ctx = bar.getContext("2d");
      for (let i = 0; i < 256; i++) {
        ctx.fillStyle = lutColor(INFERNO, i / 255);
        ctx.fillRect(i, 0, 1, 1);
      }
    }

    async setSample(sample, photos, entry) {
      const ten = sample.ten;
      this.id = entry.id;
      this.base = entry.base;
      this.ten = ten;
      this.frames = ten.frames.length;
      [this.w, this.h] = ten.image_size;
      const photoIndex = ten.variants.ff.photos;
      this.photos = photoIndex.map((i) => photos[i]);
      this.images = this.photos.map((photo) => photo.bitmap);
      const dense = ten.dense;
      this.dense = dense;
      this.offscreen = null;
      this.pairCanvas = null;
      $("p-canvas").innerHTML = "";
      this.views = {};
      this.pending = {};
      this.na = dense.anchor_shape[0] * dense.anchor_shape[1];
      this.nq = dense.query_shape[0] * dense.query_shape[1];
      const m = ten.matches;
      this.matches = {
        a: await gunzip(m.frame_a),
        b: await gunzip(m.frame_b),
        uvA: new Uint16Array((await gunzip(m.uv_a)).buffer),
        uvB: new Uint16Array((await gunzip(m.uv_b)).buffer),
        prob: await gunzip(m.prob),
        flags: await gunzip(m.flags),
        scale: m.uv_scale,
      };
      this.pairIndex = new Map();
      for (let i = 0; i < this.matches.a.length; i++) {
        const key = this.matches.a[i] * 64 + this.matches.b[i];
        if (!this.pairIndex.has(key)) this.pairIndex.set(key, []);
        this.pairIndex.get(key).push(i);
      }
      this.anchorView = 0;
      this.anchor = this.pinned = this.bestAnchor(0);
      this.focus = null;
      this.buildAnchor();
      this.buildFocus();
      this.buildStrip();
      this.buildTargets();
      this.buildPairControls();
      this.setFocus(this.defaultFocus());
      this.drawAll();
      this.prefetch();
    }

    // Logits of one anchor view: its script is loaded on first use, each target view's lossless
    // WebP mosaic decoded to bytes, and the base64 text released.
    ensureView(a) {
      if (this.views[a]) return Promise.resolve(this.views[a]);
      if (!this.pending[a]) {
        const id = this.id;
        this.pending[a] = (async () => {
          const store = window.R2R_LOGITS && window.R2R_LOGITS[id];
          if (!store || !store[a]) await loadScript(this.base + this.dense.files[a]);
          // The sample may have been switched while the script loaded; its logits are then already released.
          const payload = window.R2R_LOGITS && window.R2R_LOGITS[id] && window.R2R_LOGITS[id][a];
          if (!payload) return null;
          const mosaics = {};
          await Promise.all(Object.keys(payload.mosaics).map(async (b) => {
            const { bitmap } = await decodeWebp(payload.mosaics[b]);
            const rgba = bitmapPixels(bitmap);
            const bytes = new Uint8Array(rgba.length / 4);
            for (let i = 0; i < bytes.length; i++) bytes[i] = rgba[i * 4];
            mosaics[b] = bytes;
          }));
          const argmax = new Uint16Array((await gunzip(payload.argmax)).buffer);
          if (window.R2R_LOGITS[id]) delete window.R2R_LOGITS[id][a];
          if (this.id === id) this.views[a] = { mosaics, argmax };
          return { mosaics, argmax };
        })();
      }
      return this.pending[a];
    }

    prefetch() {
      const id = this.id;
      const next = () => {
        if (this.id !== id) return;
        for (let a = 0; a < this.frames; a++) {
          if (!this.views[a] && !this.pending[a]) {
            this.ensureView(a).then(() => setTimeout(next, 30));
            return;
          }
        }
      };
      setTimeout(next, 300);
    }

    snap(x, y) {
      const g = this.dense.anchor_grid;
      const [rows, cols] = this.dense.anchor_shape;
      const col = Math.max(0, Math.min(cols - 1, Math.round((x - g / 2) / g)));
      const row = Math.max(0, Math.min(rows - 1, Math.round((y - g / 2) / g)));
      return { row, col, index: row * cols + col, x: g / 2 + col * g, y: g / 2 + row * g };
    }

    // The anchor-grid point of view ``a`` with an accepted guided-BA match in the most views.
    bestAnchor(a) {
      const g = this.dense.anchor_grid;
      const [rows, cols] = this.dense.anchor_shape;
      const counts = new Float32Array(rows * cols);
      const m = this.matches;
      for (let b = 0; b < this.frames; b++) {
        const list = this.pairIndex.get(a * 64 + b);
        if (!list) continue;
        const seen = new Uint8Array(rows * cols);
        for (const i of list) {
          if (m.flags[i] !== 1) continue;
          const x = m.uvA[i * 2] / m.scale, y = m.uvA[i * 2 + 1] / m.scale;
          const col = Math.round((x - g / 2) / g), row = Math.round((y - g / 2) / g);
          if (col < 0 || row < 0 || col >= cols || row >= rows) continue;
          if (Math.hypot(x - (g / 2 + col * g), y - (g / 2 + row * g)) > 6.5) continue;
          const k = row * cols + col;
          if (!seen[k]) { seen[k] = 1; counts[k] += 1 + m.prob[i] / 2550; }
        }
      }
      let best = 0;
      for (let k = 1; k < counts.length; k++) if (counts[k] > counts[best]) best = k;
      const row = Math.floor(best / cols), col = best % cols;
      return { row, col, index: best, x: g / 2 + col * g, y: g / 2 + row * g };
    }

    buildAnchor() {
      const box = $("m-anchor");
      box.innerHTML = "";
      this.anchorCanvas = el("canvas");
      this.anchorCanvas.width = this.w;
      this.anchorCanvas.height = this.h;
      box.appendChild(this.anchorCanvas);
      const pointAt = (e) => {
        const r = this.anchorCanvas.getBoundingClientRect();
        return this.snap(((e.clientX - r.left) / r.width) * this.w, ((e.clientY - r.top) / r.height) * this.h);
      };
      // Hovering moves the point and redraws every heatmap; a click keeps it; leaving returns to the kept point.
      this.anchorCanvas.addEventListener("mousemove", (e) => this.moveAnchor(pointAt(e)));
      this.anchorCanvas.addEventListener("mouseleave", () => this.moveAnchor(this.pinned));
      this.anchorCanvas.addEventListener("click", (e) => {
        this.pinned = pointAt(e);
        this.anchor = null;
        this.moveAnchor(this.pinned);
      });
    }

    moveAnchor(point) {
      if (this.anchor && point.index === this.anchor.index) return;
      this.anchor = point;
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.drawAnchor();
        this.drawTargets();
      });
    }

    buildFocus() {
      const box = $("m-focus");
      box.innerHTML = "";
      this.focusCanvas = el("canvas", "focus");
      this.focusCanvas.width = this.w;
      this.focusCanvas.height = this.h;
      box.appendChild(this.focusCanvas);
    }

    // First view (in index order) with an accepted guided-BA match for the current anchor.
    defaultFocus() {
      for (let b = 0; b < this.frames; b++) {
        if (b === this.anchorView) continue;
        const match = this.baMatch(this.anchorView, b);
        if (match && match.accepted) return b;
      }
      return this.anchorView === 0 ? 1 : 0;
    }

    setFocus(b) {
      this.focus = b;
      $("p-a").value = String(this.anchorView);
      $("p-b").value = String(b);
    }

    buildStrip() {
      const strip = $("m-strip");
      strip.innerHTML = "";
      this.stripTiles = this.images.map((img, i) => {
        const tile = el("div", "frame" + (i === 0 ? " ref" : " same"));
        tile.style.setProperty("--aspect", `${this.w} / ${this.h}`);
        const im = el("img");
        im.src = this.photos[i].url;
        im.alt = `view ${i}`;
        tile.appendChild(im);
        tile.appendChild(el("span", "idx", String(i)));
        tile.title = `use view ${i} as the anchor view`;
        tile.addEventListener("click", () => {
          this.anchorView = i;
          this.anchor = this.pinned = this.bestAnchor(i);
          this.setFocus(this.defaultFocus());
          this.buildTargets();
          this.drawAll();
        });
        strip.appendChild(tile);
        return tile;
      });
    }

    buildTargets() {
      const grid = $("m-targets");
      grid.innerHTML = "";
      grid.onmouseleave = () => this.preview(null);
      this.hover = null;
      this.targets = [];
      for (let b = 0; b < this.frames; b++) {
        if (b === this.anchorView) continue;
        const tile = el("div", "target");
        const canvas = el("canvas");
        canvas.width = this.w;
        canvas.height = this.h;
        tile.appendChild(canvas);
        const label = el("span", "label");
        tile.appendChild(label);
        tile.addEventListener("mouseenter", () => this.preview(b));
        tile.addEventListener("click", () => {
          this.setFocus(b);
          this.hover = null;
          this.drawFocus();
          this.drawPair();
        });
        grid.appendChild(tile);
        this.targets.push({ b, canvas, label, tile });
      }
    }

    buildPairControls() {
      ["p-a", "p-b"].forEach((id, k) => {
        const select = $(id);
        select.innerHTML = "";
        for (let i = 0; i < this.frames; i++) select.appendChild(new Option(`view ${i}`, String(i)));
        select.value = String(k === 0 ? 0 : 1);
      });
    }

    drawAll() {
      this.stripTiles.forEach((t, i) => t.classList.toggle("selected", i === this.anchorView));
      $("m-anchor-title").textContent = `anchor view ${this.anchorView} · hover to move the point, click to keep it`;
      this.drawAnchor();
      this.drawTargets();
      this.drawPair();
    }

    drawAnchor() {
      const ctx = this.anchorCanvas.getContext("2d");
      ctx.drawImage(this.images[this.anchorView], 0, 0);
      const g = this.dense.anchor_grid;
      const [rows, cols] = this.dense.anchor_shape;
      ctx.fillStyle = "rgba(255,255,255,0.28)";
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) ctx.fillRect(g / 2 + c * g - 1, g / 2 + r * g - 1, 2, 2);
      const scale = this.displayScale(this.anchorCanvas);
      if (this.pinned && this.pinned.index !== this.anchor.index) {
        ctx.globalAlpha = 0.45;
        this.marker(ctx, this.pinned.x, this.pinned.y, "#ffffff", "anchor", true, scale);
        ctx.globalAlpha = 1;
      }
      this.marker(ctx, this.anchor.x, this.anchor.y, COLORS.ref, "anchor", false, scale);
    }

    displayScale(canvas) {
      return canvas.clientWidth ? Math.min(2.6, Math.max(1, canvas.width / canvas.clientWidth)) : 1;
    }

    marker(ctx, x, y, color, kind, dashed, scale) {
      const s = scale || 1;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(s, s);
      ctx.translate(-x, -y);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(0,0,0,0.75)";
      const shape = () => {
        ctx.beginPath();
        if (kind === "diamond") {
          ctx.moveTo(x, y - 11); ctx.lineTo(x + 11, y); ctx.lineTo(x, y + 11); ctx.lineTo(x - 11, y); ctx.closePath();
        } else if (kind === "circle") {
          ctx.arc(x, y, 12, 0, Math.PI * 2);
        } else {
          ctx.arc(x, y, 10, 0, Math.PI * 2);
          ctx.moveTo(x - 18, y); ctx.lineTo(x - 5, y);
          ctx.moveTo(x + 5, y); ctx.lineTo(x + 18, y);
          ctx.moveTo(x, y - 18); ctx.lineTo(x, y - 5);
          ctx.moveTo(x, y + 5); ctx.lineTo(x, y + 18);
        }
      };
      shape();
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = color;
      if (dashed) ctx.setLineDash([4, 3]);
      shape();
      ctx.stroke();
      ctx.restore();
    }

    logitRow(a, b, anchorIndex) {
      const mosaic = this.views[a].mosaics[b];
      const [, acols] = this.dense.anchor_shape;
      const [qrows, qcols] = this.dense.query_shape;
      const ar = Math.floor(anchorIndex / acols), ac = anchorIndex % acols;
      const stride = acols * qcols;
      const range = this.dense.logit_range;
      const out = new Float32Array(this.nq);
      for (let r = 0; r < qrows; r++) {
        const row = (ar * qrows + r) * stride + ac * qcols;
        for (let c = 0; c < qcols; c++) out[r * qcols + c] = (mosaic[row + c] + 0.5) * (range / 128) - range;
      }
      return out;
    }

    baMatch(a, b) {
      const list = this.pairIndex.get(a * 64 + b);
      if (!list) return null;
      const m = this.matches;
      let best = null;
      let bestCost = Infinity;
      for (const i of list) {
        const d = Math.hypot(m.uvA[i * 2] / m.scale - this.anchor.x, m.uvA[i * 2 + 1] / m.scale - this.anchor.y);
        if (d > 6.5) continue;
        const cost = d - (m.flags[i] === 1 ? 100 : 0);
        if (cost < bestCost) { bestCost = cost; best = i; }
      }
      if (best === null) return null;
      return { x: m.uvB[best * 2] / m.scale, y: m.uvB[best * 2 + 1] / m.scale, prob: m.prob[best] / 255, accepted: m.flags[best] === 1 };
    }

    // Draws view ``b``'s heatmap for the current anchor; returns the peak probability and BA match.
    drawHeat(canvas, b, markerScale) {
      const opacity = parseFloat($("m-opacity").value);
      const [qrows, qcols] = this.dense.query_shape;
      if (!this.offscreen) {
        this.offscreen = document.createElement("canvas");
        this.offscreen.width = qcols;
        this.offscreen.height = qrows;
      }
      const offCtx = this.offscreen.getContext("2d");
      const logits = this.logitRow(this.anchorView, b, this.anchor.index);
      let maxLogit = -Infinity;
      for (let i = 0; i < logits.length; i++) if (logits[i] > maxLogit) maxLogit = logits[i];
      const image = offCtx.createImageData(qcols, qrows);
      for (let i = 0; i < logits.length; i++) {
        const raw = this.normalize === "probability" ? 1 / (1 + Math.exp(-logits[i])) : Math.exp(logits[i] - maxLogit);
        const v = Math.max(0, Math.min(1, raw));
        const k = Math.round(v * 255) * 3;
        image.data[i * 4] = INFERNO[k];
        image.data[i * 4 + 1] = INFERNO[k + 1];
        image.data[i * 4 + 2] = INFERNO[k + 2];
        image.data[i * 4 + 3] = Math.round(Math.min(1, v * 1.4) * 255 * opacity);
      }
      offCtx.putImageData(image, 0, 0);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(this.images[b], 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(this.offscreen, 0, 0, this.w, this.h);
      const argmax = this.views[this.anchorView].argmax;
      const k = (b * this.na + this.anchor.index) * 2;
      this.marker(ctx, argmax[k], argmax[k + 1], "#ffffff", "diamond", false, markerScale);
      const match = $("m-show-ba").checked ? this.baMatch(this.anchorView, b) : null;
      if (match) this.marker(ctx, match.x, match.y, match.accepted ? "#5be38f" : "#d0d4dc", "circle", !match.accepted, markerScale);
      return { peak: 1 / (1 + Math.exp(-maxLogit)), match };
    }

    drawTargets() {
      if (!this.targets) return;
      const a = this.anchorView;
      if (!this.views[a]) {
        this.targets.forEach((t) => { t.canvas.getContext("2d").drawImage(this.images[t.b], 0, 0); t.label.textContent = `${t.b} · loading…`; });
        this.focusCanvas.getContext("2d").drawImage(this.images[this.focus], 0, 0);
        $("m-focus-title").textContent = `view ${this.focus} · loading heatmaps…`;
        this.ensureView(a).then(() => { if (this.anchorView === a) this.drawTargets(); });
        return;
      }
      const showBA = $("m-show-ba").checked;
      const status = (match) => (!showBA ? "" : match ? (match.accepted ? " ✓" : " ✕") : " –");
      this.targets.forEach((t) => {
        const result = this.drawHeat(t.canvas, t.b, this.displayScale(t.canvas));
        t.label.textContent = `${t.b} · ${fmt(result.peak, 2)}${status(result.match)}`;
      });
      this.drawFocus();
    }

    // Large panel: the hovered view if any, else the pinned (clicked) one.
    preview(b) {
      if (this.hover === b) return;
      this.hover = b;
      if (this.views[this.anchorView]) this.drawFocus();
    }

    drawFocus() {
      const b = this.hover === null ? this.focus : this.hover;
      const showBA = $("m-show-ba").checked;
      const focus = this.drawHeat(this.focusCanvas, b, this.displayScale(this.focusCanvas));
      const verdict = !showBA ? "" : focus.match ? (focus.match.accepted ? " · guided-BA match accepted" : " · guided-BA match rejected") : " · no guided-BA match";
      $("m-focus-title").textContent = `view ${b} · peak probability ${fmt(focus.peak, 2)}${verdict}`;
      this.updateActive();
    }

    updateActive() {
      (this.targets || []).forEach((t) => {
        t.tile.classList.toggle("active", t.b === this.focus);
        t.tile.classList.toggle("previewing", this.hover !== null && t.b === this.hover && t.b !== this.focus);
      });
    }

    drawPair() {
      if (!this.images) return;
      const a = parseInt($("p-a").value, 10);
      const b = parseInt($("p-b").value, 10);
      const n = parseInt($("p-n").value, 10);
      const minP = parseFloat($("p-min").value);
      const acceptedOnly = $("p-accepted").checked;
      const box = $("p-canvas");
      if (!this.pairCanvas) {
        this.pairCanvas = el("canvas");
        box.appendChild(this.pairCanvas);
      }
      const gap = 12;
      const canvas = this.pairCanvas;
      canvas.width = this.w * 2 + gap;
      canvas.height = this.h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(this.images[a], 0, 0);
      ctx.drawImage(this.images[b], this.w + gap, 0);
      ctx.font = "14px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillStyle = "#fff";
      ctx.fillText(`view ${a}`, 10, 20);
      ctx.fillText(`view ${b}`, this.w + gap + 10, 20);
      if (a === b) {
        $("p-note").textContent = "Pick two different views.";
        return;
      }
      const m = this.matches;
      const list = (this.pairIndex.get(a * 64 + b) || []).filter((i) => m.prob[i] / 255 >= minP && (!acceptedOnly || m.flags[i] === 1));
      const total = (this.pairIndex.get(a * 64 + b) || []).length;
      const accepted = (this.pairIndex.get(a * 64 + b) || []).filter((i) => m.flags[i] === 1).length;
      const limit = n >= parseInt($("p-n").max, 10) ? list.length : n;
      const step = Math.max(1, list.length / limit);
      ctx.lineWidth = 1.3;
      ctx.globalAlpha = 0.85;
      let drawn = 0;
      for (let k = 0; k < list.length && drawn < limit; k = Math.floor(++drawn * step)) {
        const i = list[k];
        const x1 = m.uvA[i * 2] / m.scale, y1 = m.uvA[i * 2 + 1] / m.scale;
        const x2 = m.uvB[i * 2] / m.scale + this.w + gap, y2 = m.uvB[i * 2 + 1] / m.scale;
        const color = lutColor(INFERNO, 0.25 + 0.75 * (x1 / this.w));
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillRect(x1 - 1.5, y1 - 1.5, 3, 3);
        ctx.fillRect(x2 - 1.5, y2 - 1.5, 3, 3);
      }
      ctx.globalAlpha = 1;
      $("p-note").textContent = total
        ? `${drawn} of ${list.length} matches shown. ${total} points of view ${a} were searched on an 8 px grid from the final geometry; ${accepted} passed the BA tests. Colour shows position in view ${a}.`
        : `Views ${a} and ${b} do not overlap in the final geometry, so no matches were searched.`;
      this.updateActive();
    }
  }

  // ---------- page ----------

  async function main() {
    const manifest = window.R2R_MANIFEST || [];
    const outliers = new OutlierSection();
    const matching = new MatchingSection();
    let current = null;
    let token = 0;
    const setLoading = (text) => outliers.viewer.setLoading(text);
    const show = async (entry) => {
      const mine = ++token;
      setLoading(`Loading ${entry.label}…`);
      try {
        if (!(window.R2R_SAMPLES && window.R2R_SAMPLES[entry.id])) await loadScript(entry.script);
        const sample = window.R2R_SAMPLES[entry.id];
        const photos = await loadPhotos(sample.photos);
        if (mine !== token) return;
        if (current && current.entry.id !== entry.id) {
          current.photos.forEach((p) => URL.revokeObjectURL(p.url));
          delete window.R2R_SAMPLES[current.entry.id];
          if (window.R2R_LOGITS) delete window.R2R_LOGITS[current.entry.id];
        }
        current = { entry, photos };
        await outliers.setSample(sample, photos);
        await matching.setSample(sample, photos, entry);
        setLoading(null);
      } catch (error) {
        setLoading(String(error.message || error));
        throw error;
      }
    };
    segmented($("sample-tabs"), manifest, show);
    if (manifest.length) await show(manifest[0]);
  }

  main();
})();
