'use strict';

class ColorPicker {
  constructor(root, onChange) {
    this.onChange = onChange;
    this.h = 0;
    this.s = 0;
    this.v = 0;
    this.recent = [];
    this.palette = [
      '#000000', '#ffffff', '#7f7f7f', '#c3c3c3',
      '#e63946', '#f4a261', '#e9c46a', '#2a9d8f',
      '#264653', '#457b9d', '#1d3557', '#9b5de5',
      '#f15bb5', '#00bbf9', '#00f5d4', '#8ac926',
    ];
    this._build(root);
    this.setHex('#000000', true);
    this._renderSwatches();
  }

  get hex() {
    const [r, g, b] = U.hsvToRgb(this.h, this.s, this.v);
    return U.rgbToHex(r, g, b);
  }

  _build(root) {
    root.innerHTML =
      '<div class="cp-sv"><div class="cp-sv-white"></div><div class="cp-sv-black"></div><div class="cp-thumb"></div></div>' +
      '<div class="cp-hue"><div class="cp-hue-thumb"></div></div>' +
      '<div class="cp-hexrow"><span class="cp-swatch-current"></span><label>#<input class="cp-hex" maxlength="6" spellcheck="false" autocomplete="off" aria-label="Hex color"></label></div>' +
      '<div class="cp-swatches"></div>';
    this.sv = root.querySelector('.cp-sv');
    this.svThumb = root.querySelector('.cp-thumb');
    this.hue = root.querySelector('.cp-hue');
    this.hueThumb = root.querySelector('.cp-hue-thumb');
    this.hexInput = root.querySelector('.cp-hex');
    this.current = root.querySelector('.cp-swatch-current');
    this.swatches = root.querySelector('.cp-swatches');

    this._drag(this.sv, (x, y, w, h) => {
      this.s = U.clamp(x / w, 0, 1);
      this.v = U.clamp(1 - y / h, 0, 1);
      this._emit(false);
    }, () => this._emit(true));

    this._drag(this.hue, (x, y, w) => {
      this.h = U.clamp(x / w, 0, 1) * 360;
      this._emit(false);
    }, () => this._emit(true));

    this.hexInput.addEventListener('change', () => {
      const rgb = U.hexToRgb(this.hexInput.value);
      if (rgb) this.setHex(U.rgbToHex(rgb[0], rgb[1], rgb[2]));
      else this._syncUI();
    });
  }

  _drag(el, onMove, onEnd) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const rect = el.getBoundingClientRect();
      const move = (ev) => onMove(ev.clientX - rect.left, ev.clientY - rect.top, rect.width, rect.height);
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        onEnd();
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      move(e);
    });
  }

  _emit(final) {
    this._syncUI();
    if (this.onChange) this.onChange(this.hex, final);
    if (final) this._pushRecent(this.hex);
  }

  _pushRecent(hex) {
    this.recent = [hex].concat(this.recent.filter((c) => c !== hex)).slice(0, 8);
    this._renderSwatches();
  }

  setHex(hex, silent = false) {
    const rgb = U.hexToRgb(hex);
    if (!rgb) return;
    const [h, s, v] = U.rgbToHsv(rgb[0], rgb[1], rgb[2]);
    if (v > 0) this.h = s > 0 ? h : this.h;
    if (s > 0) this.s = s;
    else if (v > 0) this.s = 0;
    this.v = v;
    this._syncUI();
    if (!silent && this.onChange) this.onChange(this.hex, true);
    if (!silent) this._pushRecent(this.hex);
  }

  _syncUI() {
    this.sv.style.background = 'hsl(' + this.h + ' 100% 50%)';
    this.svThumb.style.left = (this.s * 100) + '%';
    this.svThumb.style.top = ((1 - this.v) * 100) + '%';
    this.hueThumb.style.left = ((this.h / 360) * 100) + '%';
    const hex = this.hex;
    this.hexInput.value = hex.slice(1);
    this.current.style.background = hex;
  }

  _renderSwatches() {
    this.swatches.innerHTML = '';
    for (const hex of this.palette) this._swatchButton(hex);
    if (this.recent.length) {
      const label = document.createElement('span');
      label.className = 'cp-recent-label';
      label.textContent = 'Recent';
      this.swatches.appendChild(label);
      for (const hex of this.recent) this._swatchButton(hex);
    }
  }

  _swatchButton(hex) {
    const b = document.createElement('button');
    b.className = 'cp-swatch';
    b.style.background = hex;
    b.title = hex;
    b.addEventListener('click', () => this.setHex(hex));
    this.swatches.appendChild(b);
  }
}
