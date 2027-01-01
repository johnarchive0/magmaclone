'use strict';

const BrushEngine = (() => {
  const grainCache = new Map();
  let grainBase = null;

  function getGrainBase() {
    if (grainBase) return grainBase;
    const size = 64;
    const c = U.makeCanvas(size, size);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    const d = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - 31.5, dy = y - 31.5;
        const dist = Math.sqrt(dx * dx + dy * dy) / 31.5;
        let a = dist >= 1 ? 0 : 1 - dist * dist;
        a *= Math.random() < 0.5 ? Math.random() * 0.9 : 0.05;
        const i = (y * size + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = 255;
        d[i + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    grainBase = c;
    return c;
  }

  function tintedGrain(color) {
    let c = grainCache.get(color);
    if (c) return c;
    c = U.makeCanvas(64, 64);
    const ctx = c.getContext('2d');
    ctx.drawImage(getGrainBase(), 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 64, 64);
    if (grainCache.size > 24) grainCache.clear();
    grainCache.set(color, c);
    return c;
  }

  function circle(ctx, x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.1, r), 0, U.TAU);
    ctx.fill();
  }

  const types = {
    pen: {
      label: 'Pen',
      direct: false,
      spacing: 0.22,
      alphaScale: 1,
      radius(base, p) { return base * (0.12 + 0.88 * Math.pow(p, 0.8)); },
      stamp(ctx, x, y, p, size, color) { circle(ctx, x, y, this.radius(size / 2, p), color); },
    },
    pencil: {
      label: 'Pencil',
      direct: true,
      spacing: 0.3,
      alphaScale: 1,
      radius(base, p) { return base * (0.35 + 0.65 * p); },
      stamp(ctx, x, y, p, size, color) {
        const r = this.radius(size / 2, p);
        const jx = (Math.random() - 0.5) * r * 0.5;
        const jy = (Math.random() - 0.5) * r * 0.5;
        ctx.save();
        ctx.globalAlpha = 0.3 * (0.3 + 0.7 * p);
        ctx.drawImage(tintedGrain(color), x - r + jx, y - r + jy, r * 2, r * 2);
        ctx.restore();
      },
    },
    marker: {
      label: 'Marker',
      direct: false,
      spacing: 0.18,
      alphaScale: 0.55,
      radius(base, p) { return base * (0.85 + 0.15 * p); },
      stamp(ctx, x, y, p, size, color) { circle(ctx, x, y, this.radius(size / 2, p), color); },
    },
    airbrush: {
      label: 'Airbrush',
      direct: true,
      spacing: 0.25,
      alphaScale: 1,
      radius(base, p) { return base * (0.4 + 0.6 * p); },
      stamp(ctx, x, y, p, size, color) {
        const r = this.radius(size / 2, p);
        const n = Math.max(3, Math.round(r * 0.9));
        ctx.save();
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.09 * (0.25 + 0.75 * p);
        for (let i = 0; i < n; i++) {
          const ang = Math.random() * U.TAU;
          const dist = r * Math.sqrt(Math.random()) * Math.random();
          const dr = 0.5 + Math.random() * 0.9;
          ctx.beginPath();
          ctx.arc(x + Math.cos(ang) * dist, y + Math.sin(ang) * dist, dr, 0, U.TAU);
          ctx.fill();
        }
        ctx.restore();
      },
    },
  };

  function rectEntry(layer, beforeFull, bounds, docW, docH) {
    const x0 = U.clamp(Math.floor(bounds.x0), 0, docW);
    const y0 = U.clamp(Math.floor(bounds.y0), 0, docH);
    const x1 = U.clamp(Math.ceil(bounds.x1), 0, docW);
    const y1 = U.clamp(Math.ceil(bounds.y1), 0, docH);
    if (x1 <= x0 || y1 <= y0) return null;
    const rw = x1 - x0, rh = y1 - y0;
    const tmp = U.makeCanvas(rw, rh);
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.putImageData(beforeFull, -x0, -y0);
    const before = tctx.getImageData(0, 0, rw, rh);
    const after = layer.ctx.getImageData(x0, y0, rw, rh);
    const ctx = layer.ctx;
    return {
      bytes: rw * rh * 8,
      undo() { ctx.putImageData(before, x0, y0); },
      redo() { ctx.putImageData(after, x0, y0); },
    };
  }

  class StrokeSession {
    constructor(doc, layer, opts) {
      this.doc = doc;
      this.layer = layer;
      this.mode = opts.mode;
      this.type = opts.type;
      this.size = opts.size;
      this.color = opts.color;
      this.smoothing = U.clamp(opts.smoothing, 0, 0.95);
      const meta = types[this.type];
      this.direct = this.mode === 'paint' && meta.direct;
      this.opacity = U.clamp(opts.opacity * (this.mode === 'paint' ? meta.alphaScale : 1), 0.01, 1);
      this.buffer = U.makeCanvas(doc.width, doc.height);
      this.bctx = this.buffer.getContext('2d');
      this.target = this.direct ? layer.ctx : this.bctx;
      this.before = layer.ctx.getImageData(0, 0, doc.width, doc.height);
      this.bounds = null;
      this.sm = null;
      this.last = null;
      this.pointerId = null;
    }

    radius(p) {
      if (this.mode === 'erase') return (this.size / 2) * (0.2 + 0.8 * p);
      return types[this.type].radius(this.size / 2, p);
    }

    start(pt) {
      this.sm = { x: pt.x, y: pt.y, p: pt.p };
      this.last = { x: pt.x, y: pt.y, p: pt.p };
      this.stampAt(pt.x, pt.y, pt.p);
    }

    move(pt) {
      if (!this.sm) { this.start(pt); return; }
      const k = 1 - this.smoothing * 0.92;
      const next = {
        x: U.lerp(this.sm.x, pt.x, k),
        y: U.lerp(this.sm.y, pt.y, k),
        p: U.lerp(this.sm.p, pt.p, 0.5),
      };
      this.segment(this.sm, next);
      this.sm = next;
      this.last = { x: pt.x, y: pt.y, p: pt.p };
    }

    segment(a, b) {
      const r = Math.max(0.5, this.radius(b.p));
      const spacing = Math.max(0.5, r * types[this.type].spacing);
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.max(1, Math.ceil(dist / spacing));
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        this.stampAt(U.lerp(a.x, b.x, t), U.lerp(a.y, b.y, t), U.lerp(a.p, b.p, t));
      }
    }

    stampAt(x, y, p) {
      if (this.mode === 'erase') circle(this.bctx, x, y, this.radius(p), '#000');
      else types[this.type].stamp(this.target, x, y, p, this.size, this.color);
      const m = this.radius(p) + 3;
      if (!this.bounds) {
        this.bounds = { x0: x - m, y0: y - m, x1: x + m, y1: y + m };
      } else {
        this.bounds.x0 = Math.min(this.bounds.x0, x - m);
        this.bounds.y0 = Math.min(this.bounds.y0, y - m);
        this.bounds.x1 = Math.max(this.bounds.x1, x + m);
        this.bounds.y1 = Math.max(this.bounds.y1, y + m);
      }
    }

    idleSpray() {
      if (this.type === 'airbrush' && this.last) {
        this.stampAt(this.last.x, this.last.y, this.last.p);
      }
    }

    apply() {
      if (this.direct || !this.bounds) return;
      const ctx = this.layer.ctx;
      ctx.save();
      ctx.globalAlpha = this.opacity;
      if (this.mode === 'erase') ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(this.buffer, 0, 0);
      ctx.restore();
    }

    abort() {
      if (this.direct && this.bounds) this.layer.ctx.putImageData(this.before, 0, 0);
    }

    historyEntry() {
      if (!this.bounds) return null;
      return rectEntry(this.layer, this.before, this.bounds, this.doc.width, this.doc.height);
    }
  }

  return { types, StrokeSession, rectEntry, circle };
})();
