// The instrument editor. It changes the bytes of the instrument file itself, so
// everything it does not know about stays as it was.

/** Changes to instrument files. No page needed, so the tests can use it. */
const InstrumentFile = {
  // Offset of each control. All are words from 0 to 255 unless stated.
  synthesis: {
    volume: 0x1CC, envelopeOn: 0x1CE, volumeLFO: 0x1D0, glide: 0x1D2, pitchLFO: 0x1D4,
    filter: 0x1D6, filterEnvelope: 0x1D8, filterLFO: 0x1DA,
    speed: 0x1DC, sync: 0x1DE, delay: 0x1E0, phaseSpeed: 0x1E2, phaseDepth: 0x1E4,
    levels: 0x1E6, rates: 0x1EE,
  },
  sampled: { volume: 0x68, levels: 0x6A, rates: 0x72, vibratoDepth: 0x7A, vibratoSpeed: 0x7C, vibratoDelay: 0x7E },
  // Bytes for each point: the LFO also stores the middle between two points.
  waves: { wave: { offset: 0x44, points: 128, step: 1 }, lfo: { offset: 0xC4, points: 128, step: 2 } },

  /** A new "Synthesis" file: a sine wave that starts at once and fades when released. */
  plain() {
    const bytes = new Uint8Array(502), at = this.synthesis;
    bytes.set([...'Synthesis'].map(c => c.charCodeAt(0)));
    for (const which of ['wave', 'lfo']) this.setPoints(bytes, which, this.shaped(Array(128).fill(0), 'Sine').map((v, i) => [i, v]));
    const values = { volume: 200, envelopeOn: 1, filter: 255, speed: 90, sync: -1 };
    for (const [name, value] of Object.entries(values)) this.set(bytes, at[name], value);
    [255, 220, 200, 0].forEach((v, i) => this.set(bytes, at.levels + i * 2, v));
    [230, 110, 80, 130].forEach((v, i) => this.set(bytes, at.rates + i * 2, v));
    return bytes;
  },

  /** A synthesis file also holds its name. */
  rename(bytes, name) {
    bytes.fill(0, 0x24, 0x44);
    bytes.set([...name].slice(0, 31).map(c => c.charCodeAt(0) & 255), 0x24);
  },

  get: (bytes, offset) => ((bytes[offset] << 8 | bytes[offset + 1]) << 16) >> 16,
  set(bytes, offset, value) { bytes[offset] = (value >> 8) & 255; bytes[offset + 1] = value & 255; },

  points(bytes, which) {
    const { offset, points, step } = this.waves[which];
    return Array.from({ length: points }, (_, i) => (bytes[offset + i * step] << 24) >> 24);
  },

  setPoints(bytes, which, changes) {
    const { offset, points, step } = this.waves[which], at = i => offset + ((i + points) % points) * step;
    for (const [i, value] of changes) bytes[at(i)] = Math.max(-128, Math.min(127, Math.round(value))) & 255;
    if (step === 1) return;
    const signed = i => (bytes[at(i)] << 24) >> 24;
    for (const [i] of changes) for (const k of [i - 1, i]) bytes[at(k) + 1] = ((signed(k) + signed(k + 1)) >> 1) & 255;
  },

  shapes: {
    Sine: t => Math.sin(2 * Math.PI * t),
    Triangle: t => 1 - 4 * Math.abs(((t + 0.75) % 1) - 0.5),
    Sawtooth: t => 1 - 2 * t,
    Square: t => (t < 0.5 ? 1 : -1),
  },

  /** Returns every point for a command such as "Sine" or "Smooth". */
  shaped(points, command) {
    const n = points.length, shape = this.shapes[command];
    if (shape) return points.map((_, i) => 127 * shape(i / n));
    if (command === 'Smooth') return points.map((v, i) => (points[(i + n - 1) % n] + 2 * v + points[(i + 1) % n]) / 4);
    if (command === 'Upside down') return points.map(v => -v);
    return points;
  },

  /** Adds one harmonic, and lowers the whole wave if it would not fit. */
  withHarmonic(points, harmonic, amount) {
    const n = points.length, sum = points.map((v, i) => v + 127 * amount * Math.sin(2 * Math.PI * harmonic * i / n));
    const peak = Math.max(...sum.map(Math.abs));
    return peak > 127 ? sum.map(v => v * 127 / peak) : sum;
  },
};

class InstrumentEditor {
  /**
   * `host.changed(bytes)` hears and shows the edit, `host.note(key)` plays a
   * key or, with null, releases it. `host.timing()` gives the song's clock.
   */
  constructor(root, engine, host) {
    this.root = root;
    this.engine = engine;
    this.host = host;
    this.octave = 4;
    this.held = null;
    this.draws = [];
    this.resize = new ResizeObserver(() => this.draw());
    this.release = () => this.play(null);
    window.addEventListener('pointerup', this.release);
    window.addEventListener('pointercancel', this.release);
    window.addEventListener('blur', this.release);
    document.addEventListener('keydown', event => this.typed(event, true));
    document.addEventListener('keyup', event => this.typed(event, false));
  }

  get isOpen() { return !this.root.hidden; }

  close() {
    this.play(null);
    this.root.hidden = true;
    this.resize.disconnect();
    this.root.replaceChildren();
    this.patch = null;
  }

  /** `patch` holds name, kind, voice, bytes, note (text) and isEdited. */
  open(patch) {
    this.play(null);
    this.patch = patch;
    this.draws = [];
    this.root.hidden = false;
    const { voice } = patch, E = InstrumentEditor, body = E.make('div', 'editor-body');
    const title = E.make('h4', '', patch.name), kind = E.make('small', '', patch.kind);
    this.status = E.make('span', 'edited', 'Edited');
    this.undo = E.button('Undo all changes', () => this.host.revert());
    this.save = E.button('Save instrument…', () => this.host.save());
    const head = E.make('div', 'editor-head');
    head.append(title, kind, this.status, E.make('span', 'space'), this.undo, this.save, E.button('Close', () => this.host.close()));
    if (patch.note) body.append(E.make('p', 'note', patch.note));
    if (voice.type === 'synthesis') body.append(...this.synthesis());
    else if (voice.type === 'sampled') body.append(...this.sampled());
    else body.append(this.sampleView(), E.make('p', 'note', 'Sonix plays IFF samples as they are, so there is nothing to adjust. You can still play it here.'));
    this.root.replaceChildren(head, body, this.keyboard());
    this.save.hidden = this.undo.hidden = voice.type === '8svx';
    this.showEdited();
    this.resize.disconnect();
    this.resize.observe(this.root);
    this.draw();
  }

  showEdited() {
    this.status.hidden = !this.patch.isEdited;
    this.undo.disabled = !this.patch.isEdited;
  }

  edited() {
    this.patch.voice = this.host.changed(this.patch.bytes) || this.patch.voice;
    this.patch.isEdited = true;
    this.showEdited();
    this.draw();
  }

  draw() { for (const draw of this.draws) draw(); }

  // ---- Groups of controls --------------------------------------------------

  synthesis() {
    const at = InstrumentFile.synthesis;
    return [
      this.wave('Waveform', 'wave', 'One cycle of the sound. Draw on it to change it.'),
      this.wave('LFO shape', 'lfo', 'A slow wave that moves volume, pitch or the filter.'),
      this.envelope(at.levels, at.rates, [this.toggle('Envelope controls volume', at.envelopeOn)]),
      this.group('Sound', [
        this.slider('Volume', at.volume), this.slider('Glide between notes', at.glide),
        this.slider('Phase speed', at.phaseSpeed, 'Moves a second copy of the wave, for a chorus sound. At 0 it is off.'),
        this.slider('Phase depth', at.phaseDepth, 'Above 0, phase speed changes the width of the wave instead.'),
      ]),
      this.group('Filter', [
        this.slider('Brightness', at.filter), this.slider('Envelope amount', at.filterEnvelope), this.slider('LFO amount', at.filterLFO),
      ]),
      this.group('LFO', [
        this.slider('Speed', at.speed), this.slider('Delay', at.delay, 'Used when the LFO starts with the note.'),
        this.choice('Starts', at.sync, [[0, 'Runs freely'], [-1, 'With each note'], [1, 'Once for each note']]),
        this.slider('Pitch amount', at.pitchLFO), this.slider('Volume amount', at.volumeLFO),
      ]),
    ];
  }

  sampled() {
    const at = InstrumentFile.sampled;
    return [
      this.sampleView(),
      this.envelope(at.levels, at.rates, []),
      this.group('Sound', [this.slider('Volume', at.volume)]),
      this.group('Vibrato', [
        this.slider('Depth', at.vibratoDepth), this.slider('Speed', at.vibratoSpeed), this.slider('Delay', at.vibratoDelay),
      ]),
    ];
  }

  group(title, controls, className = '') {
    const box = InstrumentEditor.make('fieldset', className);
    box.append(InstrumentEditor.make('legend', '', title), ...controls);
    return box;
  }

  slider(label, offset, hint = '') {
    const E = InstrumentEditor, row = E.make('label', 'slider'), input = E.make('input'), output = E.make('output');
    input.type = 'range';
    input.min = 0;
    input.max = 255;
    input.value = output.textContent = InstrumentFile.get(this.patch.bytes, offset);
    input.oninput = () => {
      output.textContent = input.value;
      InstrumentFile.set(this.patch.bytes, offset, Number(input.value));
      this.edited();
    };
    row.title = hint;
    row.append(E.make('span', '', label), input, output);
    return row;
  }

  toggle(label, offset) {
    const E = InstrumentEditor, row = E.make('label', 'check'), input = E.make('input');
    input.type = 'checkbox';
    input.checked = InstrumentFile.get(this.patch.bytes, offset) !== 0;
    input.onchange = () => { InstrumentFile.set(this.patch.bytes, offset, input.checked ? 1 : 0); this.edited(); };
    row.append(input, ` ${label}`);
    return row;
  }

  choice(label, offset, options) {
    const E = InstrumentEditor, row = E.make('label', 'slider choice'), select = E.make('select');
    select.append(...options.map(([value, name]) => new Option(name, value)));
    select.value = InstrumentFile.get(this.patch.bytes, offset);
    select.onchange = () => { InstrumentFile.set(this.patch.bytes, offset, Number(select.value)); this.edited(); };
    row.append(E.make('span', '', label), select);
    return row;
  }

  envelope(levels, rates, extra) {
    const E = InstrumentEditor, canvas = E.make('canvas'), time = E.make('p', 'note');
    this.draws.push(() => {
      const { bytes } = this.patch, clock = this.host.timing(), four = at => [0, 2, 4, 6].map(o => InstrumentFile.get(bytes, at + o));
      const curve = this.engine.envelopeCurve(four(levels), four(rates), clock.timebase);
      const [context, width, height] = E.surface(canvas, 96), end = curve.levels.length - 1;
      const x = i => 4 + i / end * (width - 8), y = v => height - 5 - v / 255 * (height - 10);
      context.fillStyle = '#edf2fa';
      context.fillRect(x(curve.release), 0, width - x(curve.release), height);
      context.beginPath();
      curve.levels.forEach((v, i) => context.lineTo(x(i), y(v)));
      context.strokeStyle = '#0055aa';
      context.lineWidth = 2;
      context.stroke();
      const seconds = n => `${(n * clock.secondsPerUpdate).toFixed(2)} s`;
      time.textContent = `Reaches its held level in ${seconds(curve.settled)}. Release (shaded) takes ${seconds(end - curve.release)}.`;
    });
    canvas.setAttribute('aria-hidden', 'true');
    const table = E.make('div', 'stages');
    ['Attack', 'Decay', 'Sustain', 'Release'].forEach((name, i) => {
      const column = this.group(`${i + 1} ${name}`, [this.slider('Level', levels + i * 2), this.slider('Rate', rates + i * 2, 'Higher is faster.')]);
      table.append(column);
    });
    return this.group('Envelope', [canvas, time, table, ...extra], 'wide');
  }

  // ---- Waves ---------------------------------------------------------------

  wave(title, which, hint) {
    const E = InstrumentEditor, F = InstrumentFile, canvas = E.make('canvas', 'drawing');
    this.draws.push(() => {
      const points = F.points(this.patch.bytes, which), [context, width, height] = E.surface(canvas, 150);
      const middle = height / 2, step = width / points.length;
      context.fillStyle = '#0055aa';
      points.forEach((v, i) => {
        const y = middle - v / 128 * (middle - 3);
        context.fillRect(i * step, Math.min(y, middle), Math.max(1, step - 1), Math.max(1.5, Math.abs(y - middle)));
      });
      context.fillStyle = '#55607a';
      context.fillRect(0, middle - 0.5, width, 1);
    });
    canvas.title = hint;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${title}. ${hint} The buttons below give ready-made shapes.`);

    let last = null;
    const stroke = event => {
      const box = canvas.getBoundingClientRect(), count = F.waves[which].points, inside = (v, high) => Math.max(0, Math.min(high, v));
      const index = Math.floor(inside((event.clientX - box.left) / box.width, 0.9999) * count);
      const value = 128 - inside((event.clientY - box.top) / box.height, 1) * 256;
      const from = last ?? [index, value], changes = [], distance = Math.abs(index - from[0]);
      for (let k = 0; k <= distance; k++) {
        const t = distance ? k / distance : 1;                       // Fill the gap that a fast stroke leaves.
        changes.push([Math.round(from[0] + (index - from[0]) * t), from[1] + (value - from[1]) * t]);
      }
      last = [index, value];
      F.setPoints(this.patch.bytes, which, changes);
      this.edited();
    };
    canvas.onpointerdown = event => {
      if (event.button) return;
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      last = null;
      stroke(event);
    };
    canvas.onpointermove = event => { if (canvas.hasPointerCapture(event.pointerId)) stroke(event); };

    const replace = points => { F.setPoints(this.patch.bytes, which, points.map((v, i) => [i, v])); this.edited(); };
    const tools = E.make('div', 'tools');
    for (const name of [...Object.keys(F.shapes), 'Smooth', 'Upside down']) {
      tools.append(E.button(name, () => replace(F.shaped(F.points(this.patch.bytes, which), name))));
    }
    if (which === 'wave') {
      const harmonic = E.make('select'), label = E.make('label', 'harmonic', 'Harmonic ');
      harmonic.append(...Array.from({ length: 16 }, (_, i) => new Option(i + 1, i + 1)));
      harmonic.value = 2;
      label.append(harmonic);
      const add = amount => () => replace(F.withHarmonic(F.points(this.patch.bytes, which), Number(harmonic.value), amount));
      tools.append(label, E.button('More', add(0.15)), E.button('Less', add(-0.15)));
    }
    return this.group(title, [canvas, tools], 'half');
  }

  sampleView() {
    const E = InstrumentEditor, canvas = E.make('canvas');
    this.draws.push(() => {
      const { voice } = this.patch, [context, width, height] = E.surface(canvas, 110), middle = height / 2;
      // The longest octave has the most detail.
      const top = voice.type === 'sampled' ? voice.high : voice.octaves - 1, size = 2 ** top;
      const base = voice.type === 'sampled' ? voice.length : voice.once + voice.repeat;
      const from = voice.type === 'sampled' ? 0x3E + (size - 2 ** voice.low) * base : (size - 1) * base;
      const data = voice.memory.subarray(from, from + base * size);
      const loop = (voice.type === 'sampled' ? voice.loop : voice.once) / base;
      if (loop < 1) { context.fillStyle = '#edf2fa'; context.fillRect(loop * width, 0, width, height); }
      context.fillStyle = '#0055aa';
      for (let x = 0; x < width; x++) {
        let low = 127, high = -128;
        const end = Math.max(Math.floor((x + 1) * data.length / width), Math.floor(x * data.length / width) + 1);
        for (let i = Math.floor(x * data.length / width); i < end && i < data.length; i++) { low = Math.min(low, data[i]); high = Math.max(high, data[i]); }
        if (high >= low) context.fillRect(x, middle - high / 128 * (middle - 2), 1, Math.max(1, (high - low) / 128 * (middle - 2)));
      }
    });
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'The recorded sample');
    const { voice } = this.patch, repeats = voice.type === 'sampled' ? voice.loop < voice.length : voice.repeat > 0;
    return this.group('Sample', [canvas, E.make('p', 'note', repeats ? 'The shaded part repeats while the note is held.' : 'Plays once for each note.')], 'wide');
  }

  // ---- Keyboard ------------------------------------------------------------

  keyboard() {
    const E = InstrumentEditor, box = E.make('div', 'keyboard'), keys = E.make('div', 'keys'), label = E.make('span');
    const fill = () => {
      label.textContent = `C${this.octave} to C${this.octave + 2}`;
      this.keys = new Map();
      keys.replaceChildren(...Array.from({ length: 25 }, (_, i) => {
        const key = (this.octave + 1) * 12 + i, button = E.make('button', E.isBlack(i) ? 'black' : 'white');
        button.type = 'button';
        button.tabIndex = -1;                                        // The letter keys play these.
        button.disabled = !this.engine.canPlay(this.patch.voice, key);
        const whites = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6][i % 12] + Math.floor(i / 12) * 7;
        button.style.left = `${(whites - (E.isBlack(i) ? 0.3 : 0)) / 15 * 100}%`;
        button.setAttribute('aria-label', `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][i % 12]}${this.octave + Math.floor(i / 12)}`);
        button.onpointerdown = event => { event.preventDefault(); button.releasePointerCapture?.(event.pointerId); this.play(key); };
        button.onpointerenter = event => { if (event.buttons & 1 && this.held !== null) this.play(key); };
        this.keys.set(key, button);
        return button;
      }));
    };
    const move = by => () => { this.play(null); this.octave = Math.max(2, Math.min(6, this.octave + by)); fill(); };
    const bar = E.make('div', 'tools');
    bar.append(E.button('Octave down', move(-1)), label, E.button('Octave up', move(1)),
      E.make('small', '', 'Or type A W S E D F T G Y H U J K'));
    fill();
    box.append(bar, keys);
    return box;
  }

  play(key) {
    if (key === this.held) return;
    if (key !== null && !this.engine.canPlay(this.patch.voice, key)) return;
    if (this.held !== null) this.keys?.get(this.held)?.classList.remove('down');
    this.held = key;
    this.typedCode = null;
    if (key !== null) this.keys.get(key)?.classList.add('down');
    this.host.note(key);
  }

  typed(event, down) {
    if (!down) { if (event.code === this.typedCode) this.play(null); return; }
    const step = InstrumentEditor.LETTERS.indexOf(event.code);
    if (!this.isOpen || step < 0 || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest('select, input:not([type=range]):not([type=checkbox])')) return;
    event.preventDefault();
    this.play((this.octave + 1) * 12 + step);
    this.typedCode = event.code;
  }

  // ---- Small helpers -------------------------------------------------------

  static LETTERS = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK'];
  static isBlack(i) { return [1, 3, 6, 8, 10].includes(i % 12); }

  static make(tag, className = '', text = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  static button(text, action) {
    const button = this.make('button', '', text);
    button.type = 'button';
    button.onclick = action;
    return button;
  }

  /** A sharp, empty drawing area as wide as its box. */
  static surface(canvas, height) {
    const width = Math.max(1, Math.floor(canvas.parentElement.clientWidth - 22)), scale = window.devicePixelRatio || 1;
    canvas.width = width * scale;
    canvas.height = height * scale;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext('2d');
    context.scale(scale, scale);
    return [context, width, height];
  }
}

if (typeof module !== 'undefined') module.exports = InstrumentFile;
