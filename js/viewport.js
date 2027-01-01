'use strict';

class Viewport {
  constructor(canvas, container) {
    this.canvas = canvas;
    this.container = container;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.dpr = 1;
    this.width = 1;
    this.height = 1;
    this.doc = null;
    this.stroke = null;
    this.overlay = null;
    this.onZoomChange = null;
    this.dirty = true;
    this.scratch = null;
    this.scratchCtx = null;
    this.checker = this._makeChecker();
    this.pattern = this.ctx.createPattern(this.checker, 'repeat');
    this._loop = this._loop.bind(this);
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    requestAnimationFrame(this._loop);
  }

  _makeChecker() {
    const c = U.makeCanvas(16, 16);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#e3e3e6';
    ctx.fillRect(0, 0, 8, 8);
    ctx.fillRect(8, 8, 8, 8);
    return c;
  }

  resize() {
    const rect = this.container.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.canvas.width = Math.max(1, Math.round(this.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * this.dpr));
    this.canvas.style.width = this.width + 'px';
    this.canvas.style.height = this.height + 'px';
    this.invalidate();
  }

  invalidate() { this.dirty = true; }

  _loop() {
    if (this.dirty) {
      this.dirty = false;
      this.render();
    }
    requestAnimationFrame(this._loop);
  }

  setDoc(doc) {
    this.doc = doc;
    this.scratch = null;
    this.scratchCtx = null;
    this.invalidate();
  }

  toDoc(px, py) {
    return { x: (px - this.tx) / this.scale, y: (py - this.ty) / this.scale };
  }

  zoomAt(px, py, factor) {
    const next = U.clamp(this.scale * factor, 0.02, 32);
    const k = next / this.scale;
    this.tx = px - (px - this.tx) * k;
    this.ty = py - (py - this.ty) * k;
    this.scale = next;
    this.invalidate();
    if (this.onZoomChange) this.onZoomChange();
  }

  setZoom(scale, center = true) {
    this.scale = U.clamp(scale, 0.02, 32);
    if (center && this.doc) {
      this.tx = (this.width - this.doc.width * this.scale) / 2;
      this.ty = (this.height - this.doc.height * this.scale) / 2;
    }
    this.invalidate();
    if (this.onZoomChange) this.onZoomChange();
  }

  fit(margin = 48) {
    if (!this.doc) return;
    const s = Math.min(
      (this.width - margin) / this.doc.width,
      (this.height - margin) / this.doc.height
    );
    this.setZoom(U.clamp(s, 0.02, 32));
  }

  panBy(dx, dy) {
    this.tx += dx;
    this.ty += dy;
    this.invalidate();
  }

  _scratchFor(doc) {
    if (!this.scratch || this.scratch.width !== doc.width || this.scratch.height !== doc.height) {
      this.scratch = U.makeCanvas(doc.width, doc.height);
      this.scratchCtx = this.scratch.getContext('2d');
    }
    return this.scratchCtx;
  }

  render() {
    const ctx = this.ctx;
    const doc = this.doc;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!doc) return;
    const k = this.dpr * this.scale;
    ctx.setTransform(k, 0, 0, k, this.dpr * this.tx, this.dpr * this.ty);
    ctx.imageSmoothingEnabled = this.scale < 1.5;
    ctx.fillStyle = this.pattern;
    ctx.fillRect(0, 0, doc.width, doc.height);
    const stroke = this.stroke;
    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      ctx.globalAlpha = layer.opacity;
      if (stroke && stroke.layer === layer && !stroke.direct) {
        if (stroke.mode === 'erase') {
          const sc = this._scratchFor(doc);
          sc.globalCompositeOperation = 'source-over';
          sc.globalAlpha = 1;
          sc.clearRect(0, 0, doc.width, doc.height);
          sc.drawImage(layer.canvas, 0, 0);
          sc.globalCompositeOperation = 'destination-out';
          sc.globalAlpha = stroke.opacity;
          sc.drawImage(stroke.buffer, 0, 0);
          sc.globalCompositeOperation = 'source-over';
          sc.globalAlpha = 1;
          ctx.drawImage(this.scratch, 0, 0);
        } else {
          ctx.drawImage(layer.canvas, 0, 0);
          ctx.globalAlpha = layer.opacity * stroke.opacity;
          ctx.drawImage(stroke.buffer, 0, 0);
        }
      } else {
        ctx.drawImage(layer.canvas, 0, 0);
      }
    }
    ctx.globalAlpha = 1;
    if (this.overlay) this.overlay(ctx);
    ctx.strokeStyle = 'rgba(140, 145, 160, 0.55)';
    ctx.lineWidth = 1 / this.scale;
    ctx.strokeRect(0, 0, doc.width, doc.height);
  }
}
