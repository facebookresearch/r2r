(function () {
  "use strict";

  const POINT_VS = `
    attribute vec3 aPosition;
    attribute vec3 aColor;
    uniform mat4 uViewProj;
    uniform float uPointScale;
    varying vec3 vColor;
    void main() {
      gl_Position = uViewProj * vec4(aPosition, 1.0);
      gl_PointSize = clamp(uPointScale / gl_Position.w, 1.0, 12.0);
      vColor = aColor;
    }`;

  const POINT_FS = `
    precision mediump float;
    varying vec3 vColor;
    void main() {
      vec2 c = gl_PointCoord - 0.5;
      if (dot(c, c) > 0.25) discard;
      gl_FragColor = vec4(vColor, 1.0);
    }`;

  const LINE_VS = `
    attribute vec3 aPosition;
    attribute vec3 aColor;
    uniform mat4 uViewProj;
    varying vec3 vColor;
    void main() {
      gl_Position = uViewProj * vec4(aPosition, 1.0);
      vColor = aColor;
    }`;

  const LINE_FS = `
    precision mediump float;
    varying vec3 vColor;
    void main() { gl_FragColor = vec4(vColor, 1.0); }`;

  // Scenes use the first camera's frame: x right, y down, z forward.
  const UP = [0, -1, 0];
  const FORWARD = [0, 0, 1];
  const RIGHT = [1, 0, 0];
  const FOV = (50 * Math.PI) / 180;

  const ICONS = {
    cameras: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7h4l2-2h6l2 2h4v12H3z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    gt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 18 12 4l8 14z"/><path d="M8 18l4-7 4 7"/></svg>',
    reset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v5h5"/></svg>',
    sigma: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><ellipse cx="12" cy="12" rx="9" ry="5.5"/><ellipse cx="12" cy="12" rx="3.5" ry="8.5"/></svg>',
    full: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  };

  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

  function perspective(fov, aspect, near, far) {
    const f = 1 / Math.tan(fov / 2);
    const nf = 1 / (near - far);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  }

  function lookAt(eye, target, up) {
    const z = norm(sub(eye, target));
    const x = norm(cross(up, z));
    const y = cross(z, x);
    return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
  }

  function multiply(a, b) {
    const out = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        out[c * 4 + r] = s;
      }
    }
    return out;
  }

  function compile(gl, vs, fs) {
    const program = gl.createProgram();
    [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([type, src]) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    });
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    return program;
  }

  function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  }

  class Viewer {
    constructor(container, options) {
      this.options = Object.assign({ hint: "drag to orbit · right-drag to pan · scroll to zoom · double-click to reset" }, options || {});
      this.container = container;
      this.canvas = document.createElement("canvas");
      container.appendChild(this.canvas);
      this.gl = this.canvas.getContext("webgl", { antialias: true, preserveDrawingBuffer: false });
      if (!this.gl) {
        // Without WebGL, show a note and hand back a stand-in so the rest of the page keeps working.
        container.removeChild(this.canvas);
        const note = document.createElement("div");
        note.className = "loading";
        note.textContent = "The 3D view needs WebGL, which is turned off in this browser. The rest of the page still works.";
        container.appendChild(note);
        const stub = { showSigma: false, onSigmaToggle: null };
        Object.getOwnPropertyNames(Viewer.prototype).forEach((name) => { if (name !== "constructor") stub[name] = () => {}; });
        return stub;
      }
      this.ext = this.gl.getExtension("OES_element_index_uint");
      this.pointProgram = compile(this.gl, POINT_VS, POINT_FS);
      this.lineProgram = compile(this.gl, LINE_VS, LINE_FS);
      this.buffers = {};
      this.cameras = [];
      this.showCameras = true;
      this.showGT = true;
      this.showSigma = this.options.showSigma !== false;
      this.ellipsoids = [];
      this.highlight = null;
      this.pointSize = 1.0;
      this.pointCount = 0;
      this.lineCount = 0;
      this.frustumSize = 0.08;
      this.addChrome();
      this.resetView();
      this.bindControls();
      new ResizeObserver(() => this.requestRender()).observe(container);
    }

    addChrome() {
      const bar = document.createElement("div");
      bar.className = "toolbar";
      const make = (key, title, onClick, toggled) => {
        const button = document.createElement("button");
        button.title = title;
        button.setAttribute("aria-label", title);
        button.innerHTML = ICONS[key];
        if (toggled) button.classList.add("on");
        button.addEventListener("click", () => onClick(button));
        bar.appendChild(button);
        return button;
      };
      make("cameras", "Show cameras", (b) => { this.showCameras = !this.showCameras; b.classList.toggle("on", this.showCameras); this.rebuildLines(); }, true);
      make("gt", "Show ground-truth cameras", (b) => { this.showGT = !this.showGT; b.classList.toggle("on", this.showGT); this.rebuildLines(); }, true);
      this.sigmaButton = make("sigma", "Show 1-sigma translation uncertainty (feed-forward)", () => { this.setShowSigma(!this.showSigma); }, this.showSigma);
      make("reset", "Reset view", () => this.resetView());
      make("full", "Full screen", () => {
        if (document.fullscreenElement) document.exitFullscreen();
        else if (this.container.requestFullscreen) this.container.requestFullscreen();
      });
      this.container.appendChild(bar);
      const hint = document.createElement("div");
      hint.className = "hint";
      hint.textContent = this.options.hint;
      this.container.appendChild(hint);
      this.badge = document.createElement("div");
      this.badge.className = "badge";
      this.container.appendChild(this.badge);
      this.loading = document.createElement("div");
      this.loading.className = "loading";
      this.loading.textContent = "Loading 3D…";
      this.container.appendChild(this.loading);
    }

    setLoading(text) {
      this.loading.textContent = text || "";
      this.loading.style.display = text ? "grid" : "none";
    }

    setBadge(text) { this.badge.textContent = text; this.badge.style.display = text ? "" : "none"; }

    resetView() {
      this.target = [0, 0, 0];
      this.yaw = 0;
      this.pitch = 0.42;
      this.distance = 2.4;
      this.requestRender();
    }

    eye() {
      const cp = Math.cos(this.pitch);
      const dir = add(add(scale(RIGHT, cp * Math.sin(this.yaw)), scale(UP, Math.sin(this.pitch))), scale(FORWARD, -cp * Math.cos(this.yaw)));
      return add(this.target, scale(dir, this.distance));
    }

    bindControls() {
      const canvas = this.canvas;
      let drag = null;
      canvas.addEventListener("contextmenu", (e) => e.preventDefault());
      canvas.addEventListener("pointerdown", (e) => {
        canvas.setPointerCapture(e.pointerId);
        drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey || e.ctrlKey };
      });
      canvas.addEventListener("pointermove", (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        drag.x = e.clientX;
        drag.y = e.clientY;
        if (drag.pan) this.pan(dx, dy);
        else {
          this.yaw -= dx * 0.008;
          this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dy * 0.008));
        }
        this.requestRender();
      });
      const end = () => { drag = null; };
      canvas.addEventListener("pointerup", end);
      canvas.addEventListener("pointercancel", end);
      canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        this.distance = Math.max(0.05, Math.min(40, this.distance * Math.exp(e.deltaY * 0.0012)));
        this.requestRender();
      }, { passive: false });
      canvas.addEventListener("dblclick", () => this.resetView());
      let pinch = null;
      canvas.addEventListener("touchstart", (e) => {
        if (e.touches.length === 2) {
          pinch = { d: Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY), distance: this.distance };
          drag = null;
        }
      }, { passive: true });
      canvas.addEventListener("touchmove", (e) => {
        if (pinch && e.touches.length === 2) {
          const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
          this.distance = Math.max(0.05, Math.min(40, (pinch.distance * pinch.d) / Math.max(d, 1)));
          this.requestRender();
        }
      }, { passive: true });
      canvas.addEventListener("touchend", () => { pinch = null; }, { passive: true });
    }

    pan(dx, dy) {
      const eye = this.eye();
      const forward = norm(sub(this.target, eye));
      const right = norm(cross(forward, UP));
      const up = cross(right, forward);
      const k = (this.distance * Math.tan(FOV / 2) * 2) / Math.max(this.canvas.clientHeight, 1);
      this.target = add(this.target, add(scale(right, -dx * k), scale(up, dy * k)));
    }

    upload(name, data) {
      const gl = this.gl;
      if (!this.buffers[name]) this.buffers[name] = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[name]);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    }

    // points: Float32Array [N*3]; colors: Uint8Array [N*3]; cameras: [{pose, K, size, color, gt, frame}]
    setScene(scene) {
      this.upload("points", scene.points);
      this.upload("colors", scene.colors);
      this.pointCount = scene.points.length / 3;
      this.cameras = scene.cameras;
      this.ellipsoids = scene.ellipsoids || [];
      this.sigmaButton.style.display = this.ellipsoids.length ? "" : "none";
      this.frustumSize = scene.frustumSize || 0.08;
      this.rebuildLines();
    }

    setShowSigma(value) {
      this.showSigma = value;
      this.sigmaButton.classList.toggle("on", value);
      this.rebuildLines();
      if (this.onSigmaToggle) this.onSigmaToggle(value);
    }

    setColors(colors) {
      this.upload("colors", colors);
      this.requestRender();
    }

    setHighlight(frame) {
      if (this.highlight === frame) return;
      this.highlight = frame;
      this.rebuildLines();
    }

    setPointSize(value) {
      this.pointSize = value;
      this.requestRender();
    }

    rebuildLines() {
      const positions = [];
      const colors = [];
      const push = (a, b, color) => {
        positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
        colors.push(color[0], color[1], color[2], color[0], color[1], color[2]);
      };
      // Different-scene cameras are drawn dashed, so they don't rely on red vs. green alone.
      const pushDashed = (a, b, color) => {
        const pieces = 9;
        for (let i = 0; i < pieces; i += 2) push(add(a, scale(sub(b, a), i / pieces)), add(a, scale(sub(b, a), (i + 1) / pieces)), color);
      };
      this.cameras.forEach((cam) => {
        if (!cam.pose) return;
        if (cam.gt ? !this.showGT : !this.showCameras) return;
        const highlighted = this.highlight !== null && cam.frame === this.highlight;
        const color = highlighted ? hexToRgb("#FFFFFF") : hexToRgb(cam.color);
        const size = this.frustumSize * (highlighted ? 1.6 : 1);
        const [w, h] = cam.size;
        const k = cam.K;
        const p = cam.pose;
        const toWorld = (x, y, z) => [
          p[0][0] * x + p[0][1] * y + p[0][2] * z + p[0][3],
          p[1][0] * x + p[1][1] * y + p[1][2] * z + p[1][3],
          p[2][0] * x + p[2][1] * y + p[2][2] * z + p[2][3],
        ];
        const corner = (u, v) => toWorld(((u - k[0][2]) / k[0][0]) * size, ((v - k[1][2]) / k[1][1]) * size, size);
        const c = toWorld(0, 0, 0);
        const corners = [corner(0, 0), corner(w, 0), corner(w, h), corner(0, h)];
        const edge = cam.dashed ? pushDashed : push;
        corners.forEach((q, i) => {
          edge(c, q, color);
          edge(q, corners[(i + 1) % 4], color);
        });
        const top = toWorld(0, (-k[1][2] / k[1][1]) * size * 1.35, size);
        edge(corners[0], top, color);
        edge(top, corners[1], color);
      });
      if (this.showSigma) {
        this.ellipsoids.forEach((e) => {
          const highlighted = this.highlight !== null && e.frame === this.highlight;
          const color = hexToRgb(highlighted ? "#FFFFFF" : e.color);
          const [u, v, w] = e.axes.map((axis, k) => scale(axis, e.half[k]));
          [[u, v], [u, w], [v, w]].forEach(([p, q]) => {
            let prev = null;
            for (let k = 0; k <= 64; k++) {
              const t = (k / 64) * Math.PI * 2;
              const point = add(e.center, add(scale(p, Math.cos(t)), scale(q, Math.sin(t))));
              if (prev) push(prev, point, color);
              prev = point;
            }
          });
        });
      }
      this.upload("linePositions", new Float32Array(positions));
      this.upload("lineColors", new Float32Array(colors));
      this.lineCount = positions.length / 3;
      this.requestRender();
    }

    requestRender() {
      if (this.pending) return;
      this.pending = true;
      requestAnimationFrame(() => {
        this.pending = false;
        this.render();
      });
    }

    bindAttribute(program, name, buffer, size, type, normalized) {
      const gl = this.gl;
      const loc = gl.getAttribLocation(program, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
      return loc;
    }

    render() {
      const gl = this.gl;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
      const height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      const view = lookAt(this.eye(), this.target, UP);
      const proj = perspective(FOV, width / height, 0.01, 100);
      const viewProj = multiply(proj, view);
      if (this.pointCount) {
        gl.useProgram(this.pointProgram);
        gl.uniformMatrix4fv(gl.getUniformLocation(this.pointProgram, "uViewProj"), false, new Float32Array(viewProj));
        const pointScale = (height / (2 * Math.tan(FOV / 2))) * 0.006 * this.pointSize;
        gl.uniform1f(gl.getUniformLocation(this.pointProgram, "uPointScale"), pointScale);
        const a = this.bindAttribute(this.pointProgram, "aPosition", this.buffers.points, 3, gl.FLOAT, false);
        const b = this.bindAttribute(this.pointProgram, "aColor", this.buffers.colors, 3, gl.UNSIGNED_BYTE, true);
        gl.drawArrays(gl.POINTS, 0, this.pointCount);
        gl.disableVertexAttribArray(a);
        gl.disableVertexAttribArray(b);
      }
      if (this.lineCount) {
        gl.useProgram(this.lineProgram);
        gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProgram, "uViewProj"), false, new Float32Array(viewProj));
        const a = this.bindAttribute(this.lineProgram, "aPosition", this.buffers.linePositions, 3, gl.FLOAT, false);
        const b = this.bindAttribute(this.lineProgram, "aColor", this.buffers.lineColors, 3, gl.FLOAT, false);
        gl.drawArrays(gl.LINES, 0, this.lineCount);
        gl.disableVertexAttribArray(a);
        gl.disableVertexAttribArray(b);
      }
    }
  }

  window.R2RViewer = Viewer;
})();
