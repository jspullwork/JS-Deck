// Colour field with opacity: a swatch button that opens a small picker
// (saturation/value area, hue, opacity 0–100 %, eyedropper, HEX / R / G / B / 불투명도).
// Values are '#rrggbb' (fully opaque) or '#rrggbbaa'. The old value 'transparent' reads as
// opacity 0.
'use strict';

const ColorPicker = (() => {
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0');

  /** '#rrggbb' | '#rrggbbaa' | 'transparent' -> { r, g, b, a } (a in 0..1). */
  function parse(v, fallback = '#262a33') {
    if (v === 'transparent') return { ...parse(fallback), a: 0 };
    const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(v ?? ''));
    if (!m) return v === fallback ? { r: 38, g: 42, b: 51, a: 1 } : parse(fallback);
    const n = parseInt(m[1], 16);
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  }

  /** Opacity is stored in whole percent steps so the number shown always matches. */
  function format({ r, g, b, a }) {
    const base = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    const pct = Math.round(clamp(a, 0, 1) * 100);
    return pct >= 100 ? base : base + hex2((pct / 100) * 255);
  }

  const css = (v) => {
    const c = parse(v);
    return `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`;
  };

  function rgbToHsv({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h, s: max ? d / max : 0, v: max };
  }

  function hsvToRgb({ h, s, v }) {
    const f = (n) => {
      const k = (n + h / 60) % 6;
      return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
    };
    return { r: f(5), g: f(3), b: f(1) };
  }

  const make = (tag, className, children = []) => {
    const e = document.createElement(tag);
    if (className) e.className = className;
    e.append(...children);
    return e;
  };

  // ---------- the one shared popup ----------
  let pop = null;
  let ui = null;
  let field = null; // the field the popup is open for
  let hsv = { h: 0, s: 0, v: 0 };
  let alpha = 1;

  function build() {
    const sv = make('div', 'cp-sv', [make('div', 'cp-knob')]);
    const hue = make('div', 'cp-slider cp-hue', [make('div', 'cp-knob')]);
    const alphaFill = make('div', 'cp-alpha-fill');
    const alphaBar = make('div', 'cp-slider cp-alpha', [alphaFill, make('div', 'cp-knob')]);
    const eye = make('button', 'cp-eye');
    eye.type = 'button';
    eye.title = '화면에서 색 가져오기';
    eye.textContent = '💧';
    eye.hidden = !('EyeDropper' in window);
    const preview = make('div', 'cp-preview', [make('span')]);
    const input = (cls, max) => {
      const i = make('input', cls);
      if (max !== undefined) {
        i.type = 'number';
        i.min = '0';
        i.max = String(max);
      }
      return i;
    };
    const hex = input('cp-hex');
    hex.maxLength = 7;
    hex.spellcheck = false;
    const r = input('', 255);
    const g = input('', 255);
    const b = input('', 255);
    const a = input('', 100);
    const cell = (el, label) => make('label', 'cp-cell', [el, make('span', '', [label])]);
    pop = make('div', 'cp', [
      sv,
      make('div', 'cp-row', [eye, preview, make('div', 'cp-sliders', [hue, alphaBar])]),
      make('div', 'cp-inputs', [cell(hex, 'HEX'), cell(r, 'R'), cell(g, 'G'), cell(b, 'B'), cell(a, '불투명도')]),
    ]);
    pop.hidden = true;
    document.body.append(pop);
    ui = { sv, hue, alphaBar, alphaFill, preview, eye, hex, r, g, b, a };

    drag(sv, (x, y) => {
      hsv.s = x;
      hsv.v = 1 - y;
      emit();
    });
    drag(hue, (x) => {
      hsv.h = x * 360;
      emit();
    });
    drag(alphaBar, (x) => {
      alpha = Math.round(x * 100) / 100;
      emit();
    });
    eye.onclick = async () => {
      try {
        const { sRGBHex } = await new window.EyeDropper().open();
        const c = parse(sRGBHex);
        hsv = rgbToHsv(c);
        if (alpha === 0) alpha = 1; // a picked colour should be visible
        emit();
      } catch {
        /* cancelled */
      }
    };
    hex.addEventListener('input', () => {
      const v = hex.value.trim();
      const m = /^#?([0-9a-f]{6})$/i.exec(v) ?? /^#?([0-9a-f]{3})$/i.exec(v);
      if (!m) return;
      const full = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
      hsv = rgbToHsv(parse('#' + full));
      emit({ keep: hex });
    });
    for (const i of [r, g, b]) {
      i.addEventListener('input', () => {
        const c = { r: clamp(+r.value || 0, 0, 255), g: clamp(+g.value || 0, 0, 255), b: clamp(+b.value || 0, 0, 255) };
        hsv = rgbToHsv(c);
        emit({ keep: i });
      });
    }
    a.addEventListener('input', () => {
      alpha = clamp(+a.value || 0, 0, 100) / 100;
      emit({ keep: a });
    });

    document.addEventListener('pointerdown', (e) => {
      if (!pop.hidden && !pop.contains(e.target) && !field?.button.contains(e.target)) close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !pop.hidden) close();
    });
    window.addEventListener('resize', close);
  }

  /** Pointer drag inside `el`, reporting the position as 0..1 fractions. */
  function drag(el, onMove) {
    const at = (e) => {
      const rc = el.getBoundingClientRect();
      onMove(clamp((e.clientX - rc.left) / rc.width, 0, 1), clamp((e.clientY - rc.top) / rc.height, 0, 1));
    };
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      at(e);
      const move = (ev) => at(ev);
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
  }

  function value() {
    return format({ ...hsvToRgb(hsv), a: alpha });
  }

  /** Redraws the popup; `keep` is an input being typed in (left as the user wrote it). */
  function paint({ keep } = {}) {
    const rgb = hsvToRgb(hsv);
    const base = format({ ...rgb, a: 1 });
    ui.sv.style.backgroundColor = `hsl(${hsv.h}, 100%, 50%)`;
    const svKnob = ui.sv.firstChild;
    svKnob.style.left = `${hsv.s * 100}%`;
    svKnob.style.top = `${(1 - hsv.v) * 100}%`;
    ui.hue.lastChild.style.left = `${(hsv.h / 360) * 100}%`;
    ui.alphaBar.lastChild.style.left = `${alpha * 100}%`;
    ui.alphaFill.style.background = `linear-gradient(to right, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0), ${base})`;
    ui.preview.firstChild.style.background = css(value());
    if (keep !== ui.hex) ui.hex.value = base.toUpperCase();
    if (keep !== ui.r) ui.r.value = rgb.r;
    if (keep !== ui.g) ui.g.value = rgb.g;
    if (keep !== ui.b) ui.b.value = rgb.b;
    if (keep !== ui.a) ui.a.value = Math.round(alpha * 100);
  }

  function emit(opts) {
    paint(opts);
    field?.set(value(), true);
  }

  function open(f) {
    if (!pop) build();
    if (field === f && !pop.hidden) return close();
    field = f;
    const c = parse(f.value, f.fallback);
    hsv = rgbToHsv(c);
    alpha = c.a;
    pop.hidden = false;
    paint();
    // Below the swatch, or above it when there is no room; kept inside the window.
    const rc = f.button.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const left = clamp(rc.left, 8, window.innerWidth - w - 8);
    const top = rc.bottom + 6 + h > window.innerHeight - 8 ? Math.max(8, rc.top - 6 - h) : rc.bottom + 6;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    f.button.classList.add('open');
  }

  function close() {
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    field?.button.classList.remove('open');
    field = null;
  }

  /**
   * Turns `button` into a colour field. `onChange(value)` runs for every change made in the
   * picker; setting `.value` from code does not call it.
   */
  function field_(button, { fallback = '#262a33', onChange }) {
    const swatch = make('span', 'cp-swatch-fill');
    button.replaceChildren(swatch);
    button.classList.add('cp-swatch');
    const f = {
      button,
      fallback,
      value: fallback,
      set(v, fromPicker = false) {
        f.value = v === 'transparent' ? format({ ...parse(fallback), a: 0 }) : format(parse(v, fallback));
        swatch.style.background = css(f.value);
        button.title = `${f.value.toUpperCase()} · 불투명도 ${Math.round(parse(f.value).a * 100)}%`;
        if (fromPicker) onChange?.(f.value);
        else if (field === f) {
          const c = parse(f.value);
          hsv = rgbToHsv(c);
          alpha = c.a;
          paint();
        }
      },
    };
    button.addEventListener('click', () => open(f));
    f.set(fallback);
    return f;
  }

  return { field: field_, parse, format, close };
})();
