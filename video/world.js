(() => {
  // Everything here is a pure function of t (seconds into the film).
  const cv = document.querySelector("#world-canvas"), host = document.getElementById("world");
  const R = new THREE.WebGLRenderer({ canvas: cv, alpha: true, antialias: true, preserveDrawingBuffer: true });
  R.setPixelRatio(1); R.setSize(1920, 1080, false);
  const S = new THREE.Scene(), cam = new THREE.PerspectiveCamera(35, 16 / 9, 0.1, 200);
  cam.position.set(0, 0, 20);
  S.add(new THREE.HemisphereLight(0xffffff, 0x8f9bd8, 2.1));
  const key = new THREE.DirectionalLight(0xfff2dc, 2.6); key.position.set(6, 9, 12); S.add(key);
  const rim = new THREE.DirectionalLight(0x8fa8ff, 1.2); rim.position.set(-9, 2, 4); S.add(rim);
  const C = { ink: "#14182b", blue: "#3b5bdb", amber: "#ffc04d", white: "#ffffff", red: "#ff5a3c", lilac: "#b9a4ff" };
  const mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0, ...o });
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const seg = (t, a, b) => clamp((t - a) / (b - a));
  const lerp = (a, b, k) => a + (b - a) * k;
  const out = (k) => 1 - (1 - k) ** 4, inn = (k) => k ** 3, io = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
  const back = (k) => 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2;
  const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const tex = (w, h, draw) => { const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h); const x = new THREE.CanvasTexture(c); x.colorSpace = THREE.SRGBColorSpace; x.anisotropy = 4; return x; };
  const rr = (w, h, r) => { const s = new THREE.Shape(), x = -w / 2, y = -h / 2; s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h); s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r); s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y); return s; };
  const slab = (w, h, r, d, m) => { const g = new THREE.ExtrudeGeometry(rr(w, h, r), { depth: d, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 2, curveSegments: 8 }); g.translate(0, 0, -d / 2); return new THREE.Mesh(g, m); };
  const face = (w, h, t, z) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, transparent: true, toneMapped: false })); m.position.z = z; return m; };
  const group = (...xs) => { const g = new THREE.Group(); xs.forEach((x) => g.add(x)); g.visible = false; S.add(g); return g; };
  const put = (o, x, y, z, s = 1, rx = 0, ry = 0, rz = 0) => { o.visible = true; o.position.set(x, y, z); o.scale.setScalar(Math.max(s, 1e-4)); o.rotation.set(rx, ry, rz); };
  const F = "800 180px Inter, sans-serif";

  /* ---------- clock: four odometer drums ---------- */
  const digits = tex(2560, 256, (c, w, h) => { for (let d = 0; d < 10; d++) { c.fillStyle = d % 2 ? "#f3f5fb" : "#ffffff"; c.fillRect(d * 256, 0, 256, h); c.fillStyle = "#d5dbea"; c.fillRect(d * 256, 0, 5, h); c.save(); c.translate(d * 256 + 128, 128); c.rotate(Math.PI / 2); c.fillStyle = C.ink; c.font = "800 236px Inter, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(d, 0, 12); c.restore(); } });
  const dg = new THREE.CylinderGeometry(3.1, 3.1, 1.86, 10, 1); dg.rotateZ(Math.PI / 2);
  const drums = [0, 1, 2, 3].map((i) => { const m = new THREE.Mesh(dg, [mat("#fff", { map: digits, flatShading: true, roughness: 0.4 }), mat(C.amber), mat(C.amber)]); m.position.x = [-3.35, -1.35, 1.35, 3.35][i]; return m; });
  const dots = [0.55, -0.55].map((y) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.24, 20, 14), mat(C.amber)); m.position.set(0, y, 3); return m; });
  const clock = group(...drums, ...dots);
  const roll = (v, n) => { const f = v % n; return f; };
  const CLOCK = [[0, 350], [0.15, 350], [0.75, 360, 1], [1.75, 360], [2.15, 480, 1], [2.95, 480], [3.45, 600, 1], [18, 600], [18.3, 605, 1], [37.3, 605], [38.5, 690, 1], [63, 690], [64.1, 780, 1], [66.8, 780], [67.9, 850, 1], [85.2, 850], [86.3, 1005, 1], [103.2, 1005], [104.2, 1090, 1], [107.8, 1090], [108.9, 1140, 1], [200, 1140]];
  const minutes = (t) => { let i = 0; while (i < CLOCK.length - 2 && CLOCK[i + 1][0] <= t) i++; const [a, b] = [CLOCK[i], CLOCK[i + 1]]; return lerp(a[1], b[1], out(seg(t, a[0], b[0]))); };
  const setClock = (t) => { const m = minutes(t), M = m % 60, H = m / 60, turn = (v) => Math.floor(v) + clamp((v % 1) * 10 - 9);
    const v = [turn(H / 10 + 1e-6), (Math.floor(H) + clamp((M - 59))) % 10, turn(M / 10 + 1e-6), M % 10];
    drums.forEach((d, i) => (d.rotation.x = ((18 + 36 * v[i]) * Math.PI) / 180)); };

  /* ---------- wall of tiles that flips over a cut ---------- */
  const NX = 12, NY = 7, tiles = new THREE.InstancedMesh(new THREE.BoxGeometry(2.02, 2.02, 0.18), new THREE.MeshLambertMaterial({ color: "#fff" }), NX * NY); tiles.visible = false; tiles.frustumCulled = false; S.add(tiles);
  const D = new THREE.Object3D(), col = new THREE.Color();
  const CUTS = [[18, "#ffc04d", "#ffd27a"], [38.3, "#3b5bdb", "#5470e6"], [63.8, "#ff7043", "#ff8a63"], [67.7, "#7048e8", "#8763f0"], [86, "#14182b", "#232a4d"], [104, "#ffc04d", "#ffd27a"], [113.5, "#3b5bdb", "#4a68e4"]];
  const wall = (t) => { const c = CUTS.find((c) => t > c[0] - 0.62 && t < c[0] + 0.62); tiles.visible = !!c; if (!c) return;
    const k = (t - c[0]) / 0.62;
    for (let i = 0; i < NX * NY; i++) { const x = i % NX, y = (i / NX) | 0, d = (x / (NX - 1) + y / (NY - 1)) / 2 - 0.5;
      const lag = (d + 0.5) * 0.5, p = k < 0 ? -1 + clamp((k + 1 - lag) / 0.4) : clamp((k - 0.1 - lag) / 0.4); // -1 edge on, 0 flat, 1 edge on
      D.position.set((x - (NX - 1) / 2) * 2, (y - (NY - 1) / 2) * 2, Math.abs(p) * -3 + 0); D.rotation.set(p * Math.PI * 0.5, 0, 0); D.scale.setScalar(Math.abs(p) > 0.985 ? 0 : 1); D.updateMatrix(); tiles.setMatrixAt(i, D.matrix); tiles.setColorAt(i, col.set((x + y) % 2 ? c[1] : c[2])); }
    tiles.instanceMatrix.needsUpdate = true; tiles.instanceColor.needsUpdate = true; };

  /* ---------- coffee ---------- */
  const lathe = (pts, m) => new THREE.Mesh(new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(...p)), 48), m);
  const cupBody = lathe([[0, -1.5], [1.1, -1.5], [1.25, -1.35], [1.62, 1.3], [1.68, 1.45], [1.56, 1.45], [1.48, 1.2], [1.15, -1.2], [0, -1.2]], mat("#fff", { side: THREE.DoubleSide, roughness: 0.35 }));
  const band = lathe([[1.39, -0.5], [1.545, 0.5]], mat(C.blue, { side: THREE.DoubleSide }));
  const coffee = new THREE.Mesh(new THREE.CircleGeometry(1.5, 48), mat("#2a1510", { roughness: 0.25 })); coffee.rotation.x = -Math.PI / 2; coffee.position.y = 1.15;
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.17, 14, 30, Math.PI * 1.15), mat("#fff", { roughness: 0.35 })); handle.position.set(1.5, 0.05, 0); handle.rotation.z = -Math.PI * 0.58;
  const steam = [0, 1, 2].map((i) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 2.6, 1, 16), new THREE.MeshBasicMaterial({ color: "#fff", transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })); m.userData.base = m.geometry.attributes.position.array.slice(); m.position.set((i - 1) * 0.62, 3, 0); return m; });
  const cup = group(cupBody, band, coffee, handle, ...steam);
  const steamAt = (t, o) => steam.forEach((m, i) => { const p = m.geometry.attributes.position, b = m.userData.base; for (let j = 0; j < p.count; j++) { const y = b[j * 3 + 1], u = (y + 1.3) / 2.6; p.setX(j, b[j * 3] * Math.sin(Math.PI * u) + Math.sin(y * 2.6 - t * 5 + i * 2) * 0.17 * u); } p.needsUpdate = true; m.material.opacity = o; });

  /* ---------- seven projects ---------- */
  const P = [["SR", "Slowglass reverb", "~/code/slowglass", "#3b5bdb"], ["CR", "Crumb", "~/ios/crumb-2", "#e8590c"], ["NB", "Night bus", "~/games/bus-FINAL", "#2b8a3e"], ["IG", "Invoice gremlin", "~/work/gremlin", "#c2255c"], ["MR", "Moth radio", "~/code/moth", "#0b7285"], ["PP", "Plant pager", "~/pi/basil", "#7048e8"], ["TM", "Tiny museum", "~/new-idea-3", "#a61e4d"]];
  const cards = P.map(([s, n, path, c]) => { const t = tex(768, 460, (x) => { x.fillStyle = c; x.beginPath(); x.roundRect(44, 44, 128, 128, 26); x.fill(); x.fillStyle = "#fff"; x.font = "800 62px Inter, sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText(s, 108, 112); x.textAlign = "left"; x.fillStyle = C.ink; x.font = "800 74px Inter, sans-serif"; x.fillText(n, 44, 268); x.fillStyle = "#5e6673"; x.font = "400 42px 'Film Mono', monospace"; x.fillText(path, 44, 364); });
    const g = group(slab(5, 3, 0.3, 0.16, mat("#fff", { roughness: 0.7 })), face(5, 3, t, 0.125));
    const tail = slab(5, 0.22, 0.05, 0.18, mat(c)); tail.position.y = -1.42; tail.scale.x = 0.93; g.add(tail);
    const b = new THREE.Mesh(new THREE.CircleGeometry(0.52, 32), new THREE.MeshBasicMaterial({ color: "#ff5a1f" })); b.position.set(2.35, 1.4, 0.2); const one = face(0.8, 0.8, tex(128, 128, (x) => { x.fillStyle = "#fff"; x.font = "800 96px Inter, sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText("1", 62, 70); }), 0.02); b.add(one); g.add(b); g.userData.badge = b; return g; });

  /* ---------- the name tag (logo.ts) ---------- */
  const tagTex = tex(840, 540, (x) => { x.fillStyle = "#fff"; x.beginPath(); x.roundRect(0, 0, 840, 540, 40); x.fill(); x.save(); x.translate(420, 270); x.scale(40 * 0.4, 40 * 0.4); x.translate(-16, -16); x.strokeStyle = C.ink; x.lineWidth = 6; x.lineCap = "round"; x.stroke(new Path2D("M21.5 10.5A5.5 5.5 0 1 0 16 16A5.5 5.5 0 1 1 10.5 21.5")); x.restore(); });
  const plate = face(5.25, 3.375, tagTex, 0.29); plate.position.y = -0.3125;
  const tag = group(slab(6.25, 5.5, 0.87, 0.5, mat(C.amber, { roughness: 0.42 })), plate);
  const rear = face(5.25, 3.375, tagTex, -0.29); rear.rotation.y = Math.PI; rear.position.y = -0.3125; tag.add(rear);

  /* ---------- headphones ---------- */
  const arc = new THREE.Mesh(new THREE.TorusGeometry(2.5, 0.24, 16, 48, Math.PI), mat(C.ink, { roughness: 0.4 }));
  const pads = [-1, 1].flatMap((s) => { const a = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 0.5, 40), mat(C.blue)), b = new THREE.Mesh(new THREE.TorusGeometry(0.78, 0.3, 14, 36), mat(C.ink)), c = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.1, 36), mat(C.amber)); a.rotation.z = b.rotation.y = c.rotation.z = Math.PI / 2; a.position.set(s * 2.5, -0.5, 0); b.position.set(s * 2.12, -0.5, 0); c.position.set(s * 2.8, -0.5, 0); return [a, b, c]; });
  const phones = group(arc, ...pads);

  /* ---------- waveforms ---------- */
  const NB = 96, bars = new THREE.InstancedMesh(new THREE.BoxGeometry(0.13, 1, 0.13), new THREE.MeshLambertMaterial({ color: "#fff" }), NB); bars.visible = false; bars.frustumCulled = false; S.add(bars);
  const wave = (x0, y0, w, n, off, h, c) => { for (let i = 0; i < n; i++) { D.position.set(x0 + (i / (n - 1)) * w, y0, 5); D.rotation.set(0, 0, 0); D.scale.set(1, Math.max(0.07, h(i / (n - 1), i)), 1); D.updateMatrix(); bars.setMatrixAt(off + i, D.matrix); bars.setColorAt(off + i, col.set(typeof c === "function" ? c(i / (n - 1)) : c)); } };
  const label = (s, c) => face(1.7, 1.7, tex(256, 256, (x) => { x.fillStyle = c; x.beginPath(); x.arc(128, 128, 124, 0, 7); x.fill(); x.fillStyle = "#fff"; x.font = F; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText(s, 128, 138); }), 0);
  const LA = group(label("A", "#0b2a6b")), LB = group(label("B", "#7048e8"));

  /* ---------- lunch ---------- */
  const bowl = group(lathe([[0, -1.7], [1.1, -1.7], [1.2, -1.45], [2.5, -0.4], [3, 0.9], [2.85, 0.9], [2.3, -0.2], [0, -0.9]], mat("#e03131", { side: THREE.DoubleSide, roughness: 0.35 })), ...Array.from({ length: 9 }, (_, i) => { const m = new THREE.Mesh(new THREE.TorusGeometry(0.7 + hash(i) * 1.5, 0.13, 10, 40), mat("#ffe08a")); m.rotation.set(Math.PI / 2 + (hash(i + 20) - 0.5) * 0.5, (hash(i + 30) - 0.5) * 0.5, 0); m.position.set((hash(i + 40) - 0.5) * 1, 0.45 + hash(i + 50) * 0.35, (hash(i + 60) - 0.5) * 1); return m; }), ...[-0.25, 0.25].map((x) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, 6.5, 12), mat(C.ink)); m.position.set(1.5 + x, 2.5, 0.4); m.rotation.z = -0.55 + x * 0.25; return m; }), ...[[-1.1, 0.95, 0.7]].flatMap(([x, y, z]) => { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 0.22, 32), mat("#fff")), k = new THREE.Mesh(new THREE.SphereGeometry(0.36, 24, 14), mat("#ff922b")); w.position.set(x, y, z); w.rotation.x = 0.35; k.position.set(x, y + 0.1, z + 0.05); return [w, k]; }));

  /* ---------- confetti ---------- */
  const NC = 130, conf = new THREE.InstancedMesh(new THREE.BoxGeometry(0.26, 0.16, 0.02), new THREE.MeshLambertMaterial({ color: "#fff" }), NC); conf.visible = false; conf.frustumCulled = false; S.add(conf);
  const PAL = [C.amber, C.blue, C.red, "#2f9e44", C.lilac, "#fff"];
  for (let i = 0; i < NC; i++) conf.setColorAt(i, col.set(PAL[i % PAL.length]));
  const BURST = [[59.8, 0, 0], [100.5, 3.4, 1.5]];
  const confetti = (t) => { const b = BURST.find((b) => t > b[0] && t < b[0] + 2.6); conf.visible = !!b; if (!b) return; const u = t - b[0];
    for (let i = 0; i < NC; i++) { const a = hash(i) * Math.PI * 2, v = 5 + hash(i + 200) * 13, dr = (1 - Math.exp(-u * 2.6)) / 2.6; D.position.set(b[1] + Math.cos(a) * v * dr * 1.7, b[2] + (Math.sin(a) * v + 5) * dr - 3.4 * u * u, 6 + hash(i + 90) * 4); D.rotation.set(u * 9 * hash(i + 5), u * 8 * hash(i + 6), a + u * 3); D.scale.setScalar(1 - seg(u, 1.9, 2.6)); D.updateMatrix(); conf.setMatrixAt(i, D.matrix); } conf.instanceMatrix.needsUpdate = true; };

  /* ---------- seven o'clock ---------- */
  const grid = (() => { const p = []; for (let i = -24; i <= 24; i++) p.push(i * 2, 0, -90, i * 2, 0, 18); const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: "#ff8ad6" })); })();
  const rows = Array.from({ length: 26 }, () => { const m = new THREE.Mesh(new THREE.PlaneGeometry(110, 0.09), new THREE.MeshBasicMaterial({ color: "#ff8ad6" })); m.rotation.x = -Math.PI / 2; return m; });
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(220, 110), new THREE.MeshBasicMaterial({ color: "#1c0636" })); sea.rotation.x = -Math.PI / 2; sea.position.set(0, -0.05, -36);
  const floor = group(sea, grid, ...rows);
  const leaf = (() => { const s = new THREE.Shape(); s.moveTo(0, 0); s.quadraticCurveTo(1.6, 1.25, 3.6, -0.9); s.quadraticCurveTo(1.7, 0.45, 0, 0); return new THREE.ShapeGeometry(s, 10); })();
  const dark = new THREE.MeshBasicMaterial({ color: "#12021f", side: THREE.DoubleSide });
  const palm = (h, bend) => { const c = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(bend * 0.2, h * 0.5, 0), new THREE.Vector3(bend, h, 0)); const g = group(new THREE.Mesh(new THREE.TubeGeometry(c, 20, 0.19, 8), dark)); for (let i = 0; i < 9; i++) { const l = new THREE.Mesh(leaf, dark); l.position.set(bend, h, 0); const right = i % 2; l.scale.set(right ? 1 : -1, 1, 1); l.rotation.z = (right ? 1 : -1) * (-0.75 + (i / 8) * 1.6); l.userData.r = l.rotation.z; g.add(l); } return g; };
  const palms = [[-9.4, 9.5, 1.6], [-7.2, 6.8, -1], [9.2, 9, -1.8], [7.4, 6.2, 0.9]].map(([x, h, b]) => ({ x, g: palm(h, b) }));
  const lid = new THREE.Group(), lp = slab(6.4, 4.1, 0.2, 0.14, mat("#c9ced9", { metalness: 0.3 })); lp.position.y = 2.05; lid.add(lp); const scr = face(6, 3.7, tex(960, 592, (x) => { x.fillStyle = "#3b5bdb"; x.fillRect(0, 0, 960, 592); x.fillStyle = "#fff"; x.font = "800 96px Inter, sans-serif"; x.textAlign = "center"; x.fillText("All done.", 480, 330); }), 0.115); scr.position.y = 2.05; lid.add(scr);
  const deck = slab(6.4, 4.1, 0.2, 0.18, mat("#b4bac8", { metalness: 0.3 })); deck.rotation.x = -Math.PI / 2; deck.position.set(0, -0.1, 2.05); const keysM = face(5.5, 1.9, tex(1100, 380, (x) => { x.fillStyle = "#2b3040"; for (let r = 0; r < 4; r++) for (let k = 0; k < 12; k++) { x.beginPath(); x.roundRect(k * 92, r * 95, 80, 82, 12); x.fill(); } }), 0); keysM.rotation.x = -Math.PI / 2; keysM.position.set(0, 0.04, 1.5);
  const laptop = group(lid, deck, keysM);
  const pm = mat("#f4f5fb", { roughness: 0.4 }), pd = mat(C.ink, { roughness: 0.5 });
  const cyl = (r, h, m, x, y, z) => { const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 28), m); c.rotation.x = Math.PI / 2; c.position.set(x, y, z); return c; };
  const grip = (s) => { const g = new THREE.Mesh(new THREE.CapsuleGeometry(0.86, 1.7, 8, 24), pm); g.position.set(s * 2.35, -0.85, 0); g.rotation.z = s * 0.36; g.scale.z = 0.8; return g; };
  const pad = group(slab(4.6, 2.3, 0.8, 0.9, pm), grip(-1), grip(1), cyl(0.5, 0.5, pd, -1.05, -0.6, 0.65), cyl(0.5, 0.5, pd, 1.05, -0.6, 0.65), ...[[0, 0.36, "#ffc04d"], [0.36, 0, "#ff5a3c"], [0, -0.36, "#3b5bdb"], [-0.36, 0, "#2f9e44"]].map(([x, y, c]) => cyl(0.19, 0.3, mat(c), 2.05 + x, 0.35 + y, 0.62)), ...[[0.95, 0.3], [0.3, 0.95]].map(([w, h]) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.25), pd); m.position.set(-2.05, 0.35, 0.62); return m; }));

  const all = [clock, cup, tag, phones, bowl, LA, LB, floor, laptop, pad, ...cards, ...palms.map((p) => p.g)];
  // Above the screens during these; otherwise behind them.
  const TOP = [[17.3, 18.75], [35, 37.4], [37.4, 39.1], [55, 58.6], [59.7, 62.5], [63.1, 68.6], [78.8, 83.1], [85.3, 89.4], [100.4, 103.2], [103.3, 104.8], [107.9, 108.7], [112.8, 114.3]];
  let blank = false;

  function draw(t) {
    all.forEach((o) => (o.visible = false)); bars.visible = false;
    cam.position.set(0, 0, 20); cam.rotation.set(0, 0, 0);
    if (host) host.style.zIndex = TOP.some(([a, b]) => t >= a && t < b) ? 40 : 5;

    /* opening: the clock refuses, then slams on ten */
    if (t < 7.95) { const slam = [0.75, 2.15, 3.45].reduce((s, a) => s + (t > a ? Math.exp(-(t - a) * 7) * Math.sin((t - a) * 46) : 0), 0), go = io(seg(t, 3.9, 4.6)); setClock(t);
      put(clock, lerp(0, -4.7, go) - inn(seg(t, 6.35, 6.95)) * 18, 0.9 + slam * 0.35 + (1 - out(seg(t, 0, 0.5))) * 9, lerp(4.4, 1, go), 1, 0.06 + slam * 0.1, lerp(0, 0.32, go) + slam * 0.05, slam * 0.02);
      if (t > 3.9) { const k = seg(t, 3.9, 4.5), b = t < 4.5 ? 1 - k * k : Math.abs(Math.sin((t - 4.5) * 8)) * 0.12 * Math.exp(-(t - 4.5) * 4), dive = inn(seg(t, 6.9, 7.95)); steamAt(t, 0.5 * seg(t, 4.6, 5.2) * (1 - seg(t, 6.6, 6.9)));
        put(cup, lerp(5, 0, io(seg(t, 6.7, 7.4))), lerp(-0.6 + b * 11, -1.2 * (1 - dive) - 1.15 * 7 * 0, io(seg(t, 6.7, 7.4))), dive * 14.5, 1.75, lerp(0.42, Math.PI / 2, io(seg(t, 6.7, 7.5))), -0.35 + (t - 4) * 0.12, 0); } }
    /* inside the coffee: seven projects, then a name tag */
    if (t > 7.85 && t < 18.3) { const snap = io(seg(t, 15, 15.7)), hit = seg(t, 13.05, 13.4), leave = inn(seg(t, 17.3, 18.1));
      cards.forEach((c, i) => { const a = i / 7 * Math.PI * 2 + (t - 8) * 1.55 + inn(seg(t, 12.4, 13.2)) * 3, push = t > 13.25 ? out(seg(t, 13.25, 13.9)) * 3.5 : 0, r = 7.2 + Math.sin(i * 2.1) * 1.3 + push, inK = out(seg(t, 7.82 + i * 0.07, 8.6 + i * 0.07));
        const x = Math.cos(a) * r, z = Math.sin(a) * r - 3, y = Math.sin(a * 1.7 + i * 1.9) * 2.8 + (1 - inK) * -14, row = (i - 3) * 3.02;
        put(c, lerp(x, row, snap), lerp(y, -2.5, snap) - leave * 9 * (1 + i * 0.12), lerp(z, 0, snap), lerp(1, 0.56, snap), lerp(Math.sin(t * 2 + i) * 0.25, 0, snap), lerp(Math.PI * 0.5 - a, 0, snap) % (Math.PI * 2), lerp(Math.sin(t * 1.6 + i * 2) * 0.22, 0, snap)); c.userData.badge.visible = false; c.rotation.y = lerp(Math.sin(a) * -0.5, 0, snap); });
      if (t > 13) { const sh = t > 13.4 ? Math.exp(-(t - 13.4) * 6) * Math.sin((t - 13.4) * 40) * 0.12 : 0; put(tag, lerp(0, -4.6, io(seg(t, 14.0, 14.6))), 1.7 + leave * 12, lerp(17, 1.5, inn(hit)) , 0.92, sh, (1 - out(seg(t, 13.05, 13.9))) * 5 + Math.sin(t * 1.3) * 0.12, sh); } }
    /* chapter changes: the tiles flip, the clock whirrs */
    wall(t);
    for (const [a] of CUTS) if (a < 110 && t > a - 0.75 && t < a + 0.8) { setClock(t); const k = (t - a) / 0.75; const up = out(seg(t, a - 0.75, a - 0.25)), go = inn(seg(t, a + 0.35, a + 0.8)); put(clock, 0, (1 - up) * -13 + go * 13, 5.4 + go * 2, 1, 0.05 - go * 0.6, k * -0.18, 0); }
    if (t > 107.9 && t < 109.9) { setClock(t); const up = out(seg(t, 107.9, 108.4)), go = inn(seg(t, 109.3, 109.9)); put(clock, 0, (1 - up) * -13 + 2.2 * io(seg(t, 108.6, 109)) + go * 10, 4, lerp(1, 0.75, io(seg(t, 108.6, 109))), 0.05, 0, 0); }
    /* coffee again */
    if (t > 35 && t < 37.9) { const k = back(seg(t, 35.05, 35.6)); steamAt(t, 0.6); put(cup, 7, -9 + k * 6.6 - inn(seg(t, 37.2, 37.8)) * 9, 3, 1.15, 0.4, -0.5 + (t - 35) * 0.25, Math.sin((t - 35) * 6) * 0.05 * (1 - seg(t, 35, 36.5))); }
    /* headphones and a very flat line */
    if (t > 55 && t < 60.2) { const k = back(seg(t, 55.05, 55.7)), g = inn(seg(t, 58, 58.55)); put(phones, 0, 11 - k * 10.2 + g * 12, 4, 1.25, 0.12, Math.sin((t - 55) * 2.2) * 0.38, 0); bars.count = 64; if (t > 55.5 && t < 58.5) { bars.visible = true; const w = (t - 55.8) * 3; wave(-7.5, -2.0, 15, 64, 0, (u, i) => (t < 55.9 ? 0.07 : (0.12 + 1.5 * Math.abs(Math.sin(i * 0.55 + t * 9)) * Math.exp(-(((u - 0.5) * 3) ** 2))) * Math.max(0, 1 - seg(t, 56.8, 57.25))), (u) => (u < 0.5 ? C.amber : C.white)); bars.scale.setScalar(1 - g); } else bars.scale.setScalar(1); }
    /* lunch */
    if (t > 63.9 && t < 67.9) { const k = back(seg(t, 64.15, 64.75)), g = inn(seg(t, 67.0, 67.6)); put(bowl, 0, -12 + k * 12.2 - g * 12, 3, 1.22, 0.42, (t - 64) * 1.9, Math.sin(t * 5) * 0.04); }
    /* A, then B */
    if (t > 78.8 && t < 83.1) { const inK = back(seg(t, 78.85, 79.3)), g = inn(seg(t, 82.6, 83)), pa = seg(t, 79.2, 80.1), pb = seg(t, 80.2, 81.7); bars.visible = true; bars.count = 96; bars.scale.setScalar(1);
      const s = inK * (1 - g);
      wave(-5.2, 2.5, 13, 48, 0, (u, i) => s * 2.6 * Math.exp(-u * 7) * (0.45 + 0.55 * Math.abs(Math.sin(i * 1.9))) * (pa > u ? 1 + 0.25 * Math.sin(t * 40 + i) * (pa < 1) : 0.5), (u) => (pa > u ? "#6ea0ff" : "#5b6690"));
      wave(-5.2, -0.9, 13, 48, 48, (u, i) => s * 2.6 * Math.exp(-u * 1.3) * (0.5 + 0.5 * Math.abs(Math.sin(i * 0.8))) * (pb > u ? 1 + 0.2 * Math.sin(t * 34 + i) * (pb < 1) : 0.5), (u) => (pb > u ? "#cbb8ff" : "#5b6690"));
      const pick = back(seg(t, 81.4, 81.75)); put(LA, -6.8, 2.5, 5, s * (1 - 0.35 * pick)); put(LB, -6.8, -0.9, 5, s * (1 + 0.35 * pick)); }
    if (bars.visible) { bars.instanceMatrix.needsUpdate = true; bars.instanceColor.needsUpdate = true; }
    /* fly past all seven, then into one list */
    if (t > 86.1 && t < 89.4) { const go = t - 86.1; cards.forEach((c, i) => { const s = i % 2 ? 1 : -1, z = -34 + go * 21 - i * 5.2 + 8, suck = inn(seg(t, 88.3, 89.05)); const x = s * (4.1 + (i % 3) * 0.7), y = [1.8, -1.2, -2.6, 2.4, 0.6, -0.4, 2][i], zz = Math.min(z, 24); const kz = zz > 17 ? 1e-4 : 1; put(c, lerp(x, 2.5, suck), lerp(y, 0.5, suck), lerp(zz, 6, suck), kz * lerp(1.05, 0.02, suck), Math.sin(t * 3 + i) * 0.12, -s * 0.42 * (1 - suck) + suck * 4, Math.sin(t * 2.3 + i * 2) * 0.1); const b = c.userData.badge; b.visible = i < 4; b.scale.setScalar(1 + 0.22 * Math.max(0, Math.sin(t * 11 + i))); }); }
    confetti(t);
    /* seven o'clock */
    if (t > 108.3 && t < 113.5) { const T = t - 108.3; floor.visible = true; floor.position.set(0, -3.6, 0); rows.forEach((r, i) => (r.position.z = -90 + ((i * 4.2 + T * 13) % 109.2))); palms.forEach(({ x, g }, i) => { put(g, x, -4.4 - (1 - out(seg(t, 108.7 + i * 0.1, 109.5 + i * 0.1))) * 14, -1 + (i % 2) * -2, 1.05); g.children.forEach((l) => l.userData.r !== undefined && (l.rotation.z = l.userData.r + Math.sin(t * 2.4 + i + l.userData.r) * 0.05)); });
      if (t < 111.4) { const shut = inn(seg(t, 109.6, 110.15)), kick = t > 110.15 ? Math.exp(-(t - 110.15) * 8) * 0.25 : 0; put(laptop, 0, -13 + out(seg(t, 108.8, 109.4)) * 10.9 - inn(seg(t, 110.6, 111.2)) * 12 - kick, 4, 0.95, 0.28, Math.sin(T) * 0.1, 0); lid.rotation.x = lerp(-0.32, Math.PI / 2, shut); }
      if (t > 110.7) { const k = back(seg(t, 110.75, 111.35)); put(pad, 0, -13 + k * 11 - inn(seg(t, 112.75, 113.15)) * 13, 5, 1.12, -0.35 + Math.sin(T * 3) * 0.08, Math.sin(T * 2.2) * 0.35, Math.sin(T * 2.6) * 0.09); } }
    /* end card */
    if (t > 113.6) { const k = seg(t, 113.8, 114.9), l = out(k); put(tag, -5.7, 0.75 + (1 - out(seg(t, 113.8, 114.4))) * 13, 1, 1.02, 0, (1 - l) * 9.4 + Math.sin((t - 114.9) * 1.1) * 0.16 * seg(t, 114.9, 115.6), 0); }

    const any = all.some((o) => o.visible) || tiles.visible || bars.visible || conf.visible;
    if (any || !blank) R.render(S, cam); blank = !any;
  }
  window.addEventListener("hf-seek", (e) => draw(e.detail.time));
  window.__drawWorld = draw;
  const tl = gsap.timeline({ paused: true }); tl.to({}, { duration: 120 }, 0);
  document.fonts.ready.then(() => draw(0));
  window.__timelines["world"] = tl;
})();
