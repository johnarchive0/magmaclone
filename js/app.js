'use strict';

(() => {
  const $ = (sel) => document.querySelector(sel);

  const stage = $('#stage');
  const viewCanvas = $('#view');
  const brushCursor = $('#brushCursor');
  const viewport = new Viewport(viewCanvas, stage);

  let doc = null;
  const history = new History();
  const state = {
    tool: 'brush',
    brushType: 'pen',
    size: 14,
    opacity: 1,
    smoothing: 0.35,
    color: '#000000',
  };

  let session = null;
  let shape = null;
  let pan = null;
  let pinch = null;
  const pointers = new Map();
  let spaceHeld = false;
  let lastPointerType = 'mouse';
  let lastCursorPos = null;
  let picker = null;

  const EYE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/></svg>';

  // ---------- status / labels ----------

  function setSaveStatus(text) { $('#saveLabel').textContent = text; }

  function updateZoomLabels() {
    const pct = Math.round(viewport.scale * 100) + '%';
    $('#zoomLevel').textContent = pct;
    $('#zoomLabel').textContent = pct;
    if (lastCursorPos) updateBrushCursor(lastCursorPos);
  }

  function updateSizeLabel() {
    $('#sizeLabel').textContent = doc ? doc.width + ' × ' + doc.height + ' px' : '';
  }

  function updateStatusPos(dp) {
    $('#posLabel').textContent = 'X ' + Math.round(dp.x) + '  Y ' + Math.round(dp.y);
  }

  function updateHistoryButtons() {
    $('#undoBtn').disabled = history.undoStack.length === 0;
    $('#redoBtn').disabled = history.redoStack.length === 0;
  }

  function markChanged() {
    viewport.invalidate();
    updateHistoryButtons();
    scheduleAutosave();
    setSaveStatus('Unsaved changes…');
    refreshThumbsSoon();
  }

  history.onChange = () => { refreshLayers(); markChanged(); };

  // ---------- autosave (IndexedDB, local only) ----------

  let dbPromise = null;
  function idb() {
    if (!('indexedDB' in window)) return Promise.reject(new Error('IndexedDB unavailable'));
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('magmaclone', 1);
        req.onupgradeneeded = () => { req.result.createObjectStore('docs'); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  async function idbGet(key) {
    const db = await idb();
    return new Promise((resolve, reject) => {
      const req = db.transaction('docs').objectStore('docs').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPut(key, value) {
    const db = await idb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('docs', 'readwrite');
      tx.objectStore('docs').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  let saving = false;
  let saveAgain = false;
  async function saveAutosave() {
    if (!doc) return;
    if (saving) { saveAgain = true; return; }
    saving = true;
    setSaveStatus('Saving…');
    try {
      await idbPut('autosave', serializeDocument(doc));
      const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setSaveStatus('Autosaved ' + time);
    } catch (err) {
      setSaveStatus('Autosave unavailable');
    }
    saving = false;
    if (saveAgain) { saveAgain = false; scheduleAutosave(); }
  }
  const scheduleAutosave = U.debounce(saveAutosave, 1200);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveAutosave();
  });

  // ---------- document lifecycle ----------

  function adoptDoc(statusText) {
    history.clear();
    viewport.setDoc(doc);
    viewport.fit();
    $('#docTitle').value = doc.title;
    refreshLayers();
    updateSizeLabel();
    markChanged();
    setSaveStatus(statusText);
  }

  async function boot() {
    wireUI();
    let restored = false;
    try {
      const data = await idbGet('autosave');
      if (data) {
        doc = await deserializeDocument(data);
        restored = true;
      }
    } catch (err) {
      console.warn('Autosave restore failed:', err);
    }
    if (!doc) {
      doc = new DrawingDocument(1280, 800, 'Untitled');
      doc.createLayer('Layer 1');
    }
    adoptDoc(restored ? 'Restored autosave' : 'New canvas');
  }

  // ---------- pointer input ----------

  function eventPos(e) {
    const rect = viewCanvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function docPoint(e) {
    const p = eventPos(e);
    const d = viewport.toDoc(p.x, p.y);
    const pressure = e.pointerType === 'mouse' ? 1 : U.clamp(e.pressure || 0.5, 0.02, 1);
    return { x: d.x, y: d.y, p: pressure };
  }

  function startPan(e) {
    pan = { id: e.pointerId, x: e.clientX, y: e.clientY };
    updateCursorStyle();
  }

  function startPinch() {
    const vals = [...pointers.values()];
    if (vals.length < 2) return;
    const a = vals[0], b = vals[1];
    pinch = {
      d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      s0: viewport.scale,
      mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      tx0: viewport.tx,
      ty0: viewport.ty,
    };
    pan = null;
    updateCursorStyle();
  }

  function updatePinch() {
    const vals = [...pointers.values()];
    if (vals.length < 2 || !pinch) return;
    const a = vals[0], b = vals[1];
    const rect = viewCanvas.getBoundingClientRect();
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const m = { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top };
    const m0 = { x: pinch.mid0.x - rect.left, y: pinch.mid0.y - rect.top };
    const s = U.clamp(pinch.s0 * (d / pinch.d0), 0.02, 32);
    viewport.scale = s;
    viewport.tx = m.x - ((m0.x - pinch.tx0) / pinch.s0) * s;
    viewport.ty = m.y - ((m0.y - pinch.ty0) / pinch.s0) * s;
    viewport.invalidate();
    updateZoomLabels();
  }

  function beginStroke(id, pt) {
    const layer = doc.activeLayer;
    if (!layer) return;
    session = new BrushEngine.StrokeSession(doc, layer, {
      mode: state.tool === 'eraser' ? 'erase' : 'paint',
      type: state.tool === 'eraser' ? 'pen' : state.brushType,
      size: state.size,
      opacity: state.opacity,
      smoothing: state.smoothing,
      color: state.color,
    });
    session.pointerId = id;
    session.start(pt);
    viewport.stroke = session;
    viewport.invalidate();
  }

  function commitStroke() {
    if (!session) return;
    const s = session;
    s.apply();
    const entry = s.historyEntry();
    session = null;
    viewport.stroke = null;
    if (entry) history.push(entry);
    else markChanged();
  }

  function cancelActiveStroke() {
    if (session) {
      session.abort();
      session = null;
      viewport.stroke = null;
    }
    shape = null;
    viewport.invalidate();
  }

  viewCanvas.addEventListener('pointerdown', (e) => {
    if (!doc) return;
    hideMenu();
    lastPointerType = e.pointerType || 'mouse';
    viewCanvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (e.button === 1 || spaceHeld || state.tool === 'hand') {
      startPan(e);
      e.preventDefault();
      return;
    }
    if (e.pointerType === 'touch' && pointers.size === 2) {
      cancelActiveStroke();
      startPinch();
      e.preventDefault();
      return;
    }
    if (pointers.size > 1) return;
    if (e.pointerType === 'mouse' && e.button === 2) {
      pickColorAt(docPoint(e));
      e.preventDefault();
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.altKey) {
      pickColorAt(docPoint(e));
      e.preventDefault();
      return;
    }
    const pt = docPoint(e);
    switch (state.tool) {
      case 'brush':
      case 'eraser':
        beginStroke(e.pointerId, pt);
        break;
      case 'line':
      case 'rect':
      case 'ellipse':
        shape = { tool: state.tool, x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, id: e.pointerId, shift: e.shiftKey };
        viewport.invalidate();
        break;
      case 'fill':
        doFill(pt);
        break;
      case 'eyedropper':
        pickColorAt(pt);
        break;
    }
    e.preventDefault();
  });

  viewCanvas.addEventListener('pointermove', (e) => {
    if (!doc) return;
    lastPointerType = e.pointerType || 'mouse';
    const pos = eventPos(e);
    lastCursorPos = pos;
    updateStatusPos(viewport.toDoc(pos.x, pos.y));
    updateBrushCursor(pos);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size >= 2) { updatePinch(); return; }
    if (pan && e.pointerId === pan.id) {
      viewport.panBy(e.clientX - pan.x, e.clientY - pan.y);
      pan.x = e.clientX;
      pan.y = e.clientY;
      return;
    }
    if (session && e.pointerId === session.pointerId) {
      let events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      if (!events || events.length === 0) events = [e];
      for (const ev of events) session.move(docPoint(ev));
      viewport.invalidate();
      return;
    }
    if (shape && e.pointerId === shape.id) {
      const pt = docPoint(e);
      shape.x1 = pt.x;
      shape.y1 = pt.y;
      shape.shift = e.shiftKey;
      viewport.invalidate();
    }
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pan && e.pointerId === pan.id) {
      pan = null;
      updateCursorStyle();
    }
    if (pinch && pointers.size < 2) pinch = null;
    if (session && e.pointerId === session.pointerId) commitStroke();
    if (shape && e.pointerId === shape.id) commitShape();
  }
  viewCanvas.addEventListener('pointerup', endPointer);
  viewCanvas.addEventListener('pointercancel', endPointer);
  viewCanvas.addEventListener('pointerleave', () => {
    if (!session) brushCursor.style.display = 'none';
  });

  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!doc) return;
    const rect = viewCanvas.getBoundingClientRect();
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    viewport.zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-delta * 0.0015));
  }, { passive: false });

  setInterval(() => {
    if (session && session.type === 'airbrush') {
      session.idleSpray();
      viewport.invalidate();
    }
  }, 40);

  // ---------- brush cursor ----------

  function updateBrushCursor(pos) {
    const show = (state.tool === 'brush' || state.tool === 'eraser') &&
      !pan && !pinch && !spaceHeld && lastPointerType !== 'touch';
    if (!show) { brushCursor.style.display = 'none'; return; }
    const d = Math.max(4, state.size * viewport.scale);
    brushCursor.style.display = 'block';
    brushCursor.style.width = d + 'px';
    brushCursor.style.height = d + 'px';
    brushCursor.style.left = (pos.x - d / 2) + 'px';
    brushCursor.style.top = (pos.y - d / 2) + 'px';
  }

  function updateCursorStyle() {
    stage.dataset.tool = state.tool;
    stage.classList.toggle('panning', !!pan || spaceHeld);
    if (lastCursorPos) updateBrushCursor(lastCursorPos);
  }

  // ---------- tools ----------

  function setTool(tool) {
    state.tool = tool;
    document.querySelectorAll('#toolbar .tool-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    updateCursorStyle();
  }

  function setSize(v) {
    state.size = U.clamp(Math.round(v), 1, 200);
    $('#brushSize').value = state.size;
    $('#brushSizeVal').textContent = state.size;
    if (lastCursorPos) updateBrushCursor(lastCursorPos);
  }

  function pickColorAt(pt) {
    const x = Math.floor(pt.x), y = Math.floor(pt.y);
    if (!doc || x < 0 || y < 0 || x >= doc.width || y >= doc.height) return;
    const c = U.makeCanvas(1, 1);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 1, 1);
    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(layer.canvas, -x, -y);
    }
    const d = ctx.getImageData(0, 0, 1, 1).data;
    picker.setHex(U.rgbToHex(d[0], d[1], d[2]));
  }

  function doFill(pt) {
    const layer = doc.activeLayer;
    if (!layer) return;
    const w = doc.width, h = doc.height;
    const x = Math.floor(pt.x), y = Math.floor(pt.y);
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const before = layer.ctx.getImageData(0, 0, w, h);
    const img = new ImageData(new Uint8ClampedArray(before.data), w, h);
    const d = img.data;
    const rgb = U.hexToRgb(state.color);
    const tol = 32;
    const i0 = (y * w + x) * 4;
    const tr = d[i0], tg = d[i0 + 1], tb = d[i0 + 2], ta = d[i0 + 3];
    if (ta === 255 && tr === rgb[0] && tg === rgb[1] && tb === rgb[2]) return;
    const match = (i) =>
      Math.abs(d[i] - tr) <= tol && Math.abs(d[i + 1] - tg) <= tol &&
      Math.abs(d[i + 2] - tb) <= tol && Math.abs(d[i + 3] - ta) <= tol;
    const visited = new Uint8Array(w * h);
    const stack = [[x, y]];
    let minX = x, maxX = x, minY = y, maxY = y;
    const a = state.opacity;
    while (stack.length) {
      const seed = stack.pop();
      const sy = seed[1];
      let sx = seed[0];
      while (sx >= 0 && !visited[sy * w + sx] && match((sy * w + sx) * 4)) sx--;
      sx++;
      let spanUp = false, spanDown = false;
      while (sx < w && !visited[sy * w + sx] && match((sy * w + sx) * 4)) {
        const p = sy * w + sx;
        visited[p] = 1;
        const i = p * 4;
        d[i] = Math.round(rgb[0] * a + d[i] * (1 - a));
        d[i + 1] = Math.round(rgb[1] * a + d[i + 1] * (1 - a));
        d[i + 2] = Math.round(rgb[2] * a + d[i + 2] * (1 - a));
        d[i + 3] = Math.round(255 * a + d[i + 3] * (1 - a));
        if (sx < minX) minX = sx;
        if (sx > maxX) maxX = sx;
        if (sy < minY) minY = sy;
        if (sy > maxY) maxY = sy;
        if (sy > 0) {
          const q = p - w;
          const m = !visited[q] && match(q * 4);
          if (m && !spanUp) { stack.push([sx, sy - 1]); spanUp = true; }
          else if (!m) spanUp = false;
        }
        if (sy < h - 1) {
          const q = p + w;
          const m = !visited[q] && match(q * 4);
          if (m && !spanDown) { stack.push([sx, sy + 1]); spanDown = true; }
          else if (!m) spanDown = false;
        }
        sx++;
      }
    }
    layer.ctx.putImageData(img, 0, 0);
    const entry = BrushEngine.rectEntry(layer, before,
      { x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 }, w, h);
    if (entry) history.push(entry);
  }

  // ---------- shape tools ----------

  function shapeGeom(s) {
    let x1 = s.x1, y1 = s.y1;
    if (s.shift) {
      if (s.tool === 'line') {
        const dx = x1 - s.x0, dy = y1 - s.y0;
        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(dx, dy);
        x1 = s.x0 + Math.cos(ang) * len;
        y1 = s.y0 + Math.sin(ang) * len;
      } else {
        const side = Math.max(Math.abs(x1 - s.x0), Math.abs(y1 - s.y0));
        x1 = s.x0 + Math.sign(x1 - s.x0 || 1) * side;
        y1 = s.y0 + Math.sign(y1 - s.y0 || 1) * side;
      }
    }
    return { x0: s.x0, y0: s.y0, x1, y1 };
  }

  function traceShape(ctx, s) {
    const g = shapeGeom(s);
    ctx.beginPath();
    if (s.tool === 'line') {
      ctx.moveTo(g.x0, g.y0);
      ctx.lineTo(g.x1, g.y1);
    } else if (s.tool === 'rect') {
      ctx.rect(Math.min(g.x0, g.x1), Math.min(g.y0, g.y1), Math.abs(g.x1 - g.x0), Math.abs(g.y1 - g.y0));
    } else {
      ctx.ellipse((g.x0 + g.x1) / 2, (g.y0 + g.y1) / 2,
        Math.abs(g.x1 - g.x0) / 2, Math.abs(g.y1 - g.y0) / 2, 0, 0, U.TAU);
    }
  }

  viewport.overlay = (ctx) => {
    if (!shape) return;
    ctx.save();
    ctx.globalAlpha = state.opacity;
    ctx.strokeStyle = state.color;
    ctx.lineWidth = Math.max(0.5, state.size);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceShape(ctx, shape);
    ctx.stroke();
    ctx.restore();
  };

  function commitShape() {
    const s = shape;
    shape = null;
    const layer = doc.activeLayer;
    if (!layer || !s) { viewport.invalidate(); return; }
    const g = shapeGeom(s);
    if (Math.hypot(g.x1 - g.x0, g.y1 - g.y0) < 0.5) { viewport.invalidate(); return; }
    const before = layer.ctx.getImageData(0, 0, doc.width, doc.height);
    const ctx = layer.ctx;
    ctx.save();
    ctx.globalAlpha = state.opacity;
    ctx.strokeStyle = state.color;
    ctx.lineWidth = Math.max(0.5, state.size);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceShape(ctx, s);
    ctx.stroke();
    ctx.restore();
    const m = state.size / 2 + 2;
    const entry = BrushEngine.rectEntry(layer, before, {
      x0: Math.min(g.x0, g.x1) - m,
      y0: Math.min(g.y0, g.y1) - m,
      x1: Math.max(g.x0, g.x1) + m,
      y1: Math.max(g.y0, g.y1) + m,
    }, doc.width, doc.height);
    if (entry) history.push(entry);
    viewport.invalidate();
  }

  // ---------- layers ----------

  function drawThumb(canvas, layer) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const s = Math.min(canvas.width / doc.width, canvas.height / doc.height);
    const w = doc.width * s, h = doc.height * s;
    ctx.drawImage(layer.canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  }

  const refreshThumbsSoon = U.debounce(() => {
    if (!doc) return;
    document.querySelectorAll('#layerList .layer-row').forEach((row) => {
      const layer = doc.layers[Number(row.dataset.index)];
      const thumb = row.querySelector('.layer-thumb');
      if (layer && thumb) drawThumb(thumb, layer);
    });
  }, 200);

  function refreshLayers() {
    if (!doc) return;
    const list = $('#layerList');
    list.innerHTML = '';
    for (let i = doc.layers.length - 1; i >= 0; i--) {
      const layer = doc.layers[i];
      const row = document.createElement('div');
      row.className = 'layer-row' + (i === doc.activeIndex ? ' active' : '');
      row.dataset.index = i;
      const eye = document.createElement('button');
      eye.className = 'layer-eye' + (layer.visible ? '' : ' off');
      eye.title = 'Toggle visibility';
      eye.innerHTML = EYE_SVG;
      eye.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleVisibility(layer);
      });
      const thumb = document.createElement('canvas');
      thumb.className = 'layer-thumb';
      thumb.width = 44;
      thumb.height = 30;
      drawThumb(thumb, layer);
      const name = document.createElement('span');
      name.className = 'layer-name';
      name.textContent = layer.name;
      name.title = 'Double-click to rename';
      name.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        renameLayer(layer, name);
      });
      row.append(eye, thumb, name);
      row.addEventListener('click', () => setActive(i));
      list.appendChild(row);
    }
    const active = doc.activeLayer;
    if (active) {
      $('#layerOpacity').value = Math.round(active.opacity * 100);
      $('#layerOpacityVal').textContent = Math.round(active.opacity * 100) + '%';
    }
    const i = doc.activeIndex;
    $('#layerDelete').disabled = doc.layers.length <= 1;
    $('#layerMerge').disabled = i === 0;
    $('#layerDown').disabled = i === 0;
    $('#layerUp').disabled = i === doc.layers.length - 1;
  }

  function renameLayer(layer, span) {
    const input = document.createElement('input');
    input.className = 'layer-name-input';
    input.value = layer.name;
    span.replaceWith(input);
    input.focus();
    input.select();
    const done = () => {
      layer.name = input.value.trim() || layer.name;
      refreshLayers();
      markChanged();
    };
    input.addEventListener('blur', done);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
      if (e.key === 'Escape') { input.value = layer.name; input.blur(); }
      e.stopPropagation();
    });
  }

  function setActive(i) {
    doc.activeIndex = U.clamp(i, 0, doc.layers.length - 1);
    refreshLayers();
  }

  function addLayer() {
    const index = doc.activeIndex + 1;
    const layer = doc.createLayer('Layer ' + (doc.layers.length + 1), index);
    doc.activeIndex = index;
    history.push({
      undo() {
        doc.layers.splice(doc.layers.indexOf(layer), 1);
        doc.activeIndex = U.clamp(doc.activeIndex, 0, doc.layers.length - 1);
      },
      redo() {
        doc.layers.splice(index, 0, layer);
        doc.activeIndex = index;
      },
    });
  }

  function deleteLayer() {
    if (doc.layers.length <= 1) return;
    const index = doc.activeIndex;
    const layer = doc.layers[index];
    doc.layers.splice(index, 1);
    doc.activeIndex = U.clamp(index - 1, 0, doc.layers.length - 1);
    const nextActive = doc.activeIndex;
    history.push({
      undo() {
        doc.layers.splice(index, 0, layer);
        doc.activeIndex = index;
      },
      redo() {
        doc.layers.splice(doc.layers.indexOf(layer), 1);
        doc.activeIndex = nextActive;
      },
    });
  }

  function duplicateLayer() {
    const index = doc.activeIndex + 1;
    const src = doc.activeLayer;
    const copy = doc.createLayer(src.name + ' copy', index);
    copy.ctx.drawImage(src.canvas, 0, 0);
    copy.opacity = src.opacity;
    copy.visible = src.visible;
    doc.activeIndex = index;
    history.push({
      undo() {
        doc.layers.splice(doc.layers.indexOf(copy), 1);
        doc.activeIndex = U.clamp(doc.activeIndex, 0, doc.layers.length - 1);
      },
      redo() {
        doc.layers.splice(index, 0, copy);
        doc.activeIndex = index;
      },
    });
  }

  function mergeDown() {
    const i = doc.activeIndex;
    if (i === 0) return;
    const top = doc.layers[i];
    const bottom = doc.layers[i - 1];
    const before = bottom.ctx.getImageData(0, 0, doc.width, doc.height);
    bottom.ctx.save();
    bottom.ctx.globalAlpha = top.visible ? top.opacity : 0;
    bottom.ctx.drawImage(top.canvas, 0, 0);
    bottom.ctx.restore();
    const after = bottom.ctx.getImageData(0, 0, doc.width, doc.height);
    doc.layers.splice(i, 1);
    doc.activeIndex = i - 1;
    history.push({
      bytes: doc.width * doc.height * 8,
      undo() {
        bottom.ctx.putImageData(before, 0, 0);
        doc.layers.splice(i, 0, top);
        doc.activeIndex = i;
      },
      redo() {
        bottom.ctx.putImageData(after, 0, 0);
        doc.layers.splice(doc.layers.indexOf(top), 1);
        doc.activeIndex = i - 1;
      },
    });
  }

  function moveLayer(dir) {
    const i = doc.activeIndex;
    const j = i + dir;
    if (j < 0 || j >= doc.layers.length) return;
    const layers = doc.layers;
    [layers[i], layers[j]] = [layers[j], layers[i]];
    doc.activeIndex = j;
    history.push({
      undo() { [layers[i], layers[j]] = [layers[j], layers[i]]; doc.activeIndex = i; },
      redo() { [layers[i], layers[j]] = [layers[j], layers[i]]; doc.activeIndex = j; },
    });
  }

  function toggleVisibility(layer) {
    const from = layer.visible;
    layer.visible = !from;
    history.push({
      undo() { layer.visible = from; },
      redo() { layer.visible = !from; },
    });
  }

  function clearLayer() {
    const layer = doc.activeLayer;
    if (!layer) return;
    const before = layer.ctx.getImageData(0, 0, doc.width, doc.height);
    layer.ctx.clearRect(0, 0, doc.width, doc.height);
    history.push({
      bytes: doc.width * doc.height * 4,
      undo() { layer.ctx.putImageData(before, 0, 0); },
      redo() { layer.ctx.clearRect(0, 0, doc.width, doc.height); },
    });
  }

  // ---------- file actions ----------

  function saveProject() {
    const data = serializeDocument(doc);
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    U.downloadBlob(blob, U.safeFilename(doc.title) + '.magmaclone.json');
    setSaveStatus('Project downloaded');
  }

  function exportPNG() {
    doc.composite().toBlob((blob) => {
      if (blob) {
        U.downloadBlob(blob, U.safeFilename(doc.title) + '.png');
        setSaveStatus('PNG exported');
      }
    }, 'image/png');
  }

  async function openProjectFile(file) {
    try {
      const data = JSON.parse(await file.text());
      if (!confirm('Replace the current canvas with this project?')) return;
      doc = await deserializeDocument(data);
      adoptDoc('Project opened');
    } catch (err) {
      alert('Could not open project: ' + err.message);
    }
  }

  async function importImageFile(file) {
    try {
      const url = URL.createObjectURL(file);
      let img;
      try { img = await U.loadImage(url); }
      finally { URL.revokeObjectURL(url); }
      const index = doc.activeIndex + 1;
      const layer = doc.createLayer(file.name.replace(/\.[^.]+$/, '') || 'Image', index);
      const s = Math.min(1, doc.width / img.width, doc.height / img.height);
      const w = img.width * s, h = img.height * s;
      layer.ctx.drawImage(img, (doc.width - w) / 2, (doc.height - h) / 2, w, h);
      doc.activeIndex = index;
      history.push({
        undo() {
          doc.layers.splice(doc.layers.indexOf(layer), 1);
          doc.activeIndex = U.clamp(doc.activeIndex, 0, doc.layers.length - 1);
        },
        redo() {
          doc.layers.splice(index, 0, layer);
          doc.activeIndex = index;
        },
      });
      setSaveStatus('Image imported');
    } catch (err) {
      alert('Could not import image: ' + err.message);
    }
  }

  function openNewDialog() {
    $('#newWidth').value = doc.width;
    $('#newHeight').value = doc.height;
    $('#newDialog').showModal();
  }

  // ---------- menu ----------

  function hideMenu() { $('#fileMenu').classList.add('hidden'); }

  // ---------- UI wiring ----------

  function wireUI() {
    picker = new ColorPicker($('#picker'), (hex) => { state.color = hex; });

    document.querySelectorAll('#toolbar .tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => setTool(btn.dataset.tool));
    });
    setTool('brush');

    document.querySelectorAll('#brushTypes .brush-type').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.brushType = btn.dataset.brush;
        document.querySelectorAll('#brushTypes .brush-type').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
      });
    });

    $('#brushSize').addEventListener('input', (e) => setSize(Number(e.target.value)));
    $('#brushOpacity').addEventListener('input', (e) => {
      state.opacity = Number(e.target.value) / 100;
      $('#brushOpacityVal').textContent = e.target.value + '%';
    });
    $('#brushSmoothing').addEventListener('input', (e) => {
      state.smoothing = Number(e.target.value) / 100;
      $('#brushSmoothingVal').textContent = e.target.value + '%';
    });

    $('#undoBtn').addEventListener('click', () => history.undo());
    $('#redoBtn').addEventListener('click', () => history.redo());
    $('#zoomIn').addEventListener('click', () => viewport.zoomAt(viewport.width / 2, viewport.height / 2, 1.25));
    $('#zoomOut').addEventListener('click', () => viewport.zoomAt(viewport.width / 2, viewport.height / 2, 0.8));
    $('#zoomLevel').addEventListener('click', () => viewport.setZoom(1));
    $('#zoomFit').addEventListener('click', () => viewport.fit());
    viewport.onZoomChange = updateZoomLabels;

    $('#docTitle').addEventListener('change', (e) => {
      doc.title = e.target.value.trim() || 'Untitled';
      e.target.value = doc.title;
      markChanged();
    });

    $('#layerAdd').addEventListener('click', addLayer);
    $('#layerDuplicate').addEventListener('click', duplicateLayer);
    $('#layerDelete').addEventListener('click', deleteLayer);
    $('#layerMerge').addEventListener('click', mergeDown);
    $('#layerUp').addEventListener('click', () => moveLayer(1));
    $('#layerDown').addEventListener('click', () => moveLayer(-1));

    let opStart = null;
    const opSlider = $('#layerOpacity');
    opSlider.addEventListener('input', () => {
      const layer = doc.activeLayer;
      if (!layer) return;
      if (opStart === null) opStart = layer.opacity;
      layer.opacity = Number(opSlider.value) / 100;
      $('#layerOpacityVal').textContent = opSlider.value + '%';
      viewport.invalidate();
    });
    opSlider.addEventListener('change', () => {
      const layer = doc.activeLayer;
      if (!layer || opStart === null) return;
      const from = opStart;
      const to = layer.opacity;
      opStart = null;
      if (from !== to) {
        history.push({
          undo() { layer.opacity = from; },
          redo() { layer.opacity = to; },
        });
      }
      markChanged();
    });

    $('#fileBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      $('#fileMenu').classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.menu-wrap')) hideMenu();
    });
    $('#fileMenu').addEventListener('click', (e) => {
      const action = e.target.closest('button')?.dataset.action;
      if (!action) return;
      hideMenu();
      switch (action) {
        case 'new': openNewDialog(); break;
        case 'open': $('#openFile').click(); break;
        case 'save': saveProject(); break;
        case 'export': exportPNG(); break;
        case 'import': $('#imageFile').click(); break;
      }
    });

    $('#openFile').addEventListener('change', (e) => {
      if (e.target.files[0]) openProjectFile(e.target.files[0]);
      e.target.value = '';
    });
    $('#imageFile').addEventListener('change', (e) => {
      if (e.target.files[0]) importImageFile(e.target.files[0]);
      e.target.value = '';
    });

    $('#newForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const w = U.clamp(Math.round(Number($('#newWidth').value)) || 1280, 16, 8192);
      const h = U.clamp(Math.round(Number($('#newHeight').value)) || 800, 16, 8192);
      $('#newDialog').close();
      doc = new DrawingDocument(w, h, 'Untitled');
      doc.createLayer('Layer 1');
      adoptDoc('New canvas created');
    });
    $('#newCancel').addEventListener('click', () => $('#newDialog').close());
    $('#newPreset').addEventListener('change', (e) => {
      const v = e.target.value;
      if (!v) return;
      const [w, h] = v.split('x').map(Number);
      $('#newWidth').value = w;
      $('#newHeight').value = h;
    });

    $('#panelsToggle').addEventListener('click', () => {
      document.body.classList.toggle('panels-open');
    });

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') { spaceHeld = false; updateCursorStyle(); }
    });
    window.addEventListener('blur', () => { spaceHeld = false; updateCursorStyle(); });
  }

  function onKeyDown(e) {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (!doc) return;
    if (e.code === 'Space') {
      if (!spaceHeld) { spaceHeld = true; updateCursorStyle(); }
      e.preventDefault();
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      switch (e.key.toLowerCase()) {
        case 'z': e.preventDefault(); if (e.shiftKey) history.redo(); else history.undo(); break;
        case 'y': e.preventDefault(); history.redo(); break;
        case 's': e.preventDefault(); saveProject(); break;
        case 'e': e.preventDefault(); exportPNG(); break;
        case 'o': e.preventDefault(); $('#openFile').click(); break;
        case '0': e.preventDefault(); viewport.fit(); break;
        case '1': e.preventDefault(); viewport.setZoom(1); break;
      }
      return;
    }
    switch (e.key.toLowerCase()) {
      case 'b': setTool('brush'); break;
      case 'e': setTool('eraser'); break;
      case 'g': setTool('fill'); break;
      case 'i': setTool('eyedropper'); break;
      case 'h': setTool('hand'); break;
      case 'l': setTool('line'); break;
      case 'r': setTool('rect'); break;
      case 'o': setTool('ellipse'); break;
      case 'n': openNewDialog(); break;
      case '[': setSize(state.size - Math.max(1, Math.round(state.size * 0.1))); break;
      case ']': setSize(state.size + Math.max(1, Math.round(state.size * 0.1))); break;
      case '+': case '=': viewport.zoomAt(viewport.width / 2, viewport.height / 2, 1.25); break;
      case '-': viewport.zoomAt(viewport.width / 2, viewport.height / 2, 0.8); break;
      case '0': viewport.fit(); break;
      case '1': viewport.setZoom(1); break;
      case 'delete': case 'backspace': e.preventDefault(); clearLayer(); break;
    }
  }

  window.magmaclone = {
    version: '1.0.0',
    get doc() { return doc; },
    state,
    viewport,
    history,
    setTool,
  };

  boot();
})();
