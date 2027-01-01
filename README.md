# Magma Clone

A private, ad-free, telemetry-free drawing studio for the browser, inspired by the workflow of collaborative drawing apps like Magma.

**This is an original, from-scratch implementation.** No code, assets, or resources from magma.com are used, and this project is not affiliated with or endorsed by Magma. Everything runs locally in your browser — the app makes **zero network requests**: no ads, no analytics, no tracking, no accounts.

![status](https://img.shields.io/badge/telemetry-none-brightgreen) ![deps](https://img.shields.io/badge/dependencies-zero-brightgreen)

## Features

- **Pressure-sensitive brushes** — Pen, Pencil (grain texture), Marker (translucent), and Airbrush (spray), with stylus pressure support via Pointer Events
- **Brush controls** — size, opacity, and stroke smoothing
- **Eraser** with pressure-sensitive size and correct single-pass opacity
- **Tools** — flood fill (with tolerance), eyedropper, line, rectangle, ellipse (Shift constrains), hand/pan
- **Layers** — add, duplicate, delete, rename (double-click), reorder, merge down, per-layer visibility and opacity, live thumbnails
- **Color picker** — saturation/value area, hue slider, hex input, preset palette, recent colors
- **Canvas navigation** — wheel zoom at cursor, pan with Space/middle mouse/hand tool, pinch-to-zoom on touch, fit/100% shortcuts
- **Undo/redo** — full history for strokes, fills, shapes, and layer operations (memory-bounded)
- **Autosave** — the document is saved to your browser's IndexedDB and restored automatically on reload
- **Files** — export flattened PNG, save/open layered projects as `.magmaclone.json`, import images as new layers
- **Touch friendly** — draw with a finger or stylus, two-finger pan/zoom (a second finger cancels the in-progress stroke)

## Running it

No build step, no dependencies. Either:

1. **Open directly** — double-click `index.html` (works from `file://` in modern browsers), or
2. **Serve it** (recommended):
   ```bash
   python3 -m http.server 8080
   # then open http://localhost:8080
   ```
3. **GitHub Pages** — push this repo and enable Pages (Settings → Pages → deploy from `main`, root). The app is fully static.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `B` / `E` | Brush / Eraser |
| `G` / `I` | Fill / Eyedropper |
| `L` / `R` / `O` | Line / Rectangle / Ellipse |
| `H` or hold `Space` | Pan |
| `[` / `]` | Decrease / increase brush size |
| `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`) | Undo / Redo |
| `Ctrl+S` | Save project (`.magmaclone.json`) |
| `Ctrl+E` | Export PNG |
| `Ctrl+O` | Open project |
| `N` | New canvas dialog |
| `+` / `-` / `0` / `1` | Zoom in / out / fit / 100% |
| `Alt+click` or right-click | Quick eyedropper |
| `Delete` / `Backspace` | Clear active layer (undoable) |
| `Shift` while drawing shapes | Constrain (square / circle / 45° line) |

## Privacy

- No network requests of any kind (no CDN, fonts, analytics, or ads).
- Drawings are stored only in your browser (IndexedDB `magmaclone` database) and in files you explicitly download.
- Clearing site data for the page removes the autosave.

## Project structure

```
index.html          App shell (toolbar, panels, dialogs)
css/style.css       Dark UI theme
js/util.js          Math, color conversion, DOM helpers
js/document.js      Document/layer model, undo history, (de)serialization
js/brushes.js       Brush engines + stroke session (buffered opacity, erasing)
js/viewport.js      Pan/zoom compositor with transparency checkerboard
js/colorpicker.js   HSV color picker widget
js/app.js           Tools, pointer input, panels, shortcuts, autosave, files
```

## Limitations

- Single-user only (no real-time collaboration server).
- No selection/transform tools, text tool, or brush stabilizer presets yet.
- Maximum canvas size is 8192 × 8192; very large canvases use significant memory (each layer is a full-size bitmap).
- Autosave keeps one document (the current canvas). Use **Save Project** to keep multiple drawings.

## License

MIT — see [LICENSE](LICENSE). You are free to use, modify, and redistribute this original code.
