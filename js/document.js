'use strict';

class Layer {
  constructor(doc, name, id) {
    this.id = id || U.uid();
    this.name = name || 'Layer';
    this.visible = true;
    this.opacity = 1;
    this.canvas = U.makeCanvas(doc.width, doc.height);
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }
}

class DrawingDocument {
  constructor(width, height, title) {
    this.width = U.clamp(Math.round(width) || 1, 1, 8192);
    this.height = U.clamp(Math.round(height) || 1, 1, 8192);
    this.title = title || 'Untitled';
    this.layers = [];
    this.activeIndex = 0;
  }

  get activeLayer() { return this.layers[this.activeIndex] || null; }

  createLayer(name, index = this.layers.length) {
    const layer = new Layer(this, name);
    this.layers.splice(index, 0, layer);
    return layer;
  }

  indexOf(layer) { return this.layers.indexOf(layer); }

  composite() {
    const c = U.makeCanvas(this.width, this.height);
    const ctx = c.getContext('2d');
    for (const layer of this.layers) {
      if (!layer.visible) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(layer.canvas, 0, 0);
    }
    ctx.globalAlpha = 1;
    return c;
  }
}

class History {
  constructor(maxEntries = 60, maxBytes = 256 * 1024 * 1024) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.undoStack = [];
    this.redoStack = [];
    this.bytes = 0;
    this.onChange = null;
  }

  push(entry) {
    this.undoStack.push(entry);
    this.redoStack.length = 0;
    this.bytes += entry.bytes || 0;
    while (this.undoStack.length > this.maxEntries ||
           (this.bytes > this.maxBytes && this.undoStack.length > 1)) {
      const old = this.undoStack.shift();
      this.bytes -= old.bytes || 0;
    }
    this._changed();
  }

  undo() {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    entry.undo();
    this.bytes -= entry.bytes || 0;
    this.redoStack.push(entry);
    this._changed();
    return true;
  }

  redo() {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    entry.redo();
    this.bytes += entry.bytes || 0;
    this.undoStack.push(entry);
    this._changed();
    return true;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.bytes = 0;
    this._changed();
  }

  _changed() { if (this.onChange) this.onChange(); }
}

function serializeDocument(doc) {
  return {
    app: 'magmaclone',
    version: 1,
    width: doc.width,
    height: doc.height,
    title: doc.title,
    activeIndex: doc.activeIndex,
    layers: doc.layers.map((l) => ({
      id: l.id,
      name: l.name,
      visible: l.visible,
      opacity: l.opacity,
      data: l.canvas.toDataURL('image/png'),
    })),
  };
}

async function deserializeDocument(data) {
  if (!data || data.app !== 'magmaclone' || !Array.isArray(data.layers) || data.layers.length === 0) {
    throw new Error('Not a valid Magma Clone project file.');
  }
  const doc = new DrawingDocument(data.width, data.height, typeof data.title === 'string' ? data.title : 'Untitled');
  for (const ld of data.layers) {
    const layer = doc.createLayer(typeof ld.name === 'string' ? ld.name : 'Layer');
    layer.visible = ld.visible !== false;
    layer.opacity = U.clamp(typeof ld.opacity === 'number' ? ld.opacity : 1, 0, 1);
    if (ld.data) {
      const img = await U.loadImage(ld.data);
      layer.ctx.drawImage(img, 0, 0);
    }
  }
  doc.activeIndex = U.clamp(data.activeIndex | 0, 0, doc.layers.length - 1);
  return doc;
}
