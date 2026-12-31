// The two displays. ScoreView writes the song as notes on a staff and flags
// every instrument change. TrackView shows the whole song, one lane per track.
// Both report the playhead with onScrub(tick, isDone).
const TRACK_COLORS = ['#0055aa', '#b84300', '#0b7348', '#86299f', '#5d6470', '#5d6470', '#5d6470', '#5d6470'];

function fitCanvas(canvas, width, height) {
  const ratio = window.devicePixelRatio || 1;
  const w = Math.round(width * ratio), h = Math.round(height * ratio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w; canvas.height = h;
    canvas.style.width = width + 'px'; canvas.style.height = height + 'px';
  }
  const g = canvas.getContext('2d');
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, width, height);
  return g;
}

/** Calls `at(event, isDone)` while the pointer is down on an element. */
function trackPointer(element, at) {
  let last = null;
  element.addEventListener('pointerdown', event => {
    if (event.button) return;
    element.setPointerCapture(event.pointerId);
    at(last = event, false);
  });
  element.addEventListener('pointermove', event => { if (last) at(last = event, false); });
  for (const type of ['pointerup', 'pointercancel']) {
    element.addEventListener(type, event => { if (last) at(type === 'pointerup' ? event : last, true); last = null; });
  }
}

/** The index of the first item that ends after `tick`. */
function firstAfter(items, tick, end) {
  let low = 0, high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (end(items[middle]) > tick) high = middle; else low = middle + 1;
  }
  return low;
}

class ScoreView {
  static GAP = 10;               // Between staff lines
  static TICK = 7;               // Pixels per score tick; a quarter note has eight
  static INSET = 22;             // Room for an accidental after a bar line
  static MARK = 20;              // Room for instrument flags over a staff

  constructor(scroller, canvas, spacer, ruler, onScrub) {
    Object.assign(this, { scroller, canvas, spacer, ruler, song: null, rows: [], together: false, showMIDI: false, scale: 1, clefs: {} });
    this.edit = null;            // Set by the score editor: { track, selection, ghost }
    canvas.addEventListener('click', event => {
      const { x } = this.place(event);
      if (this.song && !this.edit && x > this.gutter) onScrub(this.tickAt(x), true);
    });
    trackPointer(ruler, (event, isDone) => { if (this.song) onScrub(this.tickAt(Math.max(this.gutter, this.place(event).x)), isDone); });
  }

  /** The place of a pointer in the units of the drawing. */
  place(event) {
    const box = this.canvas.getBoundingClientRect();
    return { x: (event.clientX - box.left) / this.scale, y: (event.clientY - box.top) / this.scale };
  }

  get left() { return this.scroller.scrollLeft / this.scale; }
  get wide() { return this.scroller.clientWidth / this.scale; }

  setSong(song) {
    this.song = song;
    const [count, unit] = song.score.meter || [4, 4];
    this.barTicks = Math.max(1, count * 32 / unit);
    this.beatTicks = unit === 8 && count % 3 === 0 ? 12 : Math.max(8, 32 / unit);
    this.layout();
  }

  /** A pitch for a staff step. Without an accidental the key signature decides. */
  pitchAt(step, accidental = null) {
    const letter = ((step % 7) + 7) % 7;
    const natural = [0, 2, 4, 5, 7, 9, 11][letter] + (Math.floor(step / 7) + 1) * 12;
    return natural + (accidental ?? (this.keySteps.includes(letter) ? Math.sign(this.song.score.key || 0) : 0));
  }

  /** Splits a pitch into a staff step and a sharp (1), flat (-1) or natural (0). */
  spell(key, flats) {
    const table = flats ? [[0, 0], [1, -1], [1, 0], [2, -1], [2, 0], [3, 0], [4, -1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]]
      : [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [5, 1], [6, 0]];
    const [letter, accidental] = table[key % 12];
    return { step: (Math.floor(key / 12) - 1) * 7 + letter, accidental };
  }

  layout() {
    const { tracks, score } = this.song, G = ScoreView.GAP;
    const signature = score.key || 0;
    this.keySteps = signature > 0 ? [3, 0, 4, 1, 5, 2, 6].slice(0, signature) : [6, 2, 5, 1, 4, 0, 3].slice(0, -signature);
    const visible = tracks.map((t, i) => i).filter(i => (this.edit && i < 4) || (tracks[i].notes.some(n => n.key !== null) && (i < 4 || this.showMIDI)));
    const make = (clef, ids, accept) => ({ clef, ids, accept, bottom: clef === 'treble' ? 30 : 18 });
    if (this.together) {
      this.rows = [make('treble', visible, n => n.written >= 60), make('bass', visible, n => n.written < 60)];
    } else {
      this.rows = visible.map(i => {
        const pitches = tracks[i].notes.filter(n => n.key !== null).map(n => n.written).sort((a, b) => a - b);
        // The clef stays while a song is edited, so the staff does not jump.
        this.clefs[i] ??= !pitches.length || pitches[pitches.length >> 1] >= 59 ? 'treble' : 'bass';
        return make(this.clefs[i], [i], () => true);
      });
    }
    let top = 26;
    for (const row of this.rows) {
      let low = row.bottom - (this.edit ? 4 : 0), high = row.bottom + (this.edit ? 12 : 8);
      row.top = top;
      row.parts = row.ids.map(id => {
        const items = [], state = new Map();
        let bar = -1;
        for (const note of tracks[id].notes) {
          if (note.key === null) {
            if (!this.together) items.push({ ...note, rest: true });
            continue;
          }
          if (!row.accept(note)) continue;
          const now = Math.floor(note.tick / this.barTicks);
          if (now !== bar) { bar = now; state.clear(); }
          const { step, accidental } = this.spell(note.written, signature < 0);
          const usual = this.keySteps.includes(step % 7) ? Math.sign(signature) : 0;
          const shown = (state.get(step) ?? usual) !== accidental;
          state.set(step, accidental);
          low = Math.min(low, step);
          high = Math.max(high, step);
          items.push({ ...note, step, accidental: shown ? accidental : null, up: step < row.bottom + 4 });
        }
        this.beam(items, row);
        return { id, items, changes: tracks[id].changes };
      });
      row.marks = this.together ? 0 : 1;
      row.markTop = top;
      row.lineTop = top + ScoreView.MARK * row.marks + this.headroom(row, high);
      row.baseline = row.lineTop + 4 * G;
      top = row.baseline + Math.max(row.bottom - low, 1) * G / 2 + 1.6 * G;
      row.end = top;
    }
    if (this.together) {
      // One line of flags for each track, over the upper staff.
      const extra = visible.length * ScoreView.MARK;
      for (const row of this.rows) { row.lineTop += extra; row.baseline += extra; row.top += extra; row.end += extra; }
      top += extra;
    }
    this.height = Math.max(top, 160);
    this.gutter = 104 + this.keySteps.length * 8;
    // Room to write beyond the end.
    this.end = this.edit ? (Math.ceil(this.song.ticks / this.barTicks) + 8) * this.barTicks : this.song.ticks;
    this.spacer.style.width = (this.gutter + ScoreView.INSET + this.end * ScoreView.TICK + 120) * this.scale + 'px';
    this.ruler.style.height = `${20 * this.scale}px`;
    this.ruler.style.marginBottom = `${-20 * this.scale}px`;
  }

  /** The space that notes and stems need over a staff. */
  headroom(row, high) { return Math.max(high - row.bottom - 7, 2) * ScoreView.GAP / 2 + 6; }

  /** Joins short notes that follow each other inside one beat. */
  beam(items, row) {
    let group = [];
    const close = () => {
      if (group.length > 1) {
        const average = group.reduce((sum, n) => sum + n.step, 0) / group.length;
        const beam = { notes: group, up: average < row.bottom + 4 };
        for (const note of group) { note.beam = beam; note.up = beam.up; }
      }
      group = [];
    };
    for (const item of items) {
      const last = group[group.length - 1];
      if (item.rest || item.ticks >= 8) { close(); continue; }
      if (last && (last.tick + last.ticks !== item.tick
        || Math.floor(last.tick / this.beatTicks) !== Math.floor(item.tick / this.beatTicks))) close();
      group.push(item);
    }
    close();
  }

  x(tick) { return this.gutter + ScoreView.INSET + tick * ScoreView.TICK - this.left; }
  tickAt(x) { return (x - this.gutter - ScoreView.INSET + this.left) / ScoreView.TICK; }

  /** The visible part of the song in ticks. */
  get window() { return [Math.max(0, this.tickAt(this.gutter)), this.tickAt(this.wide)]; }

  reveal(tick) {
    this.scroller.scrollLeft = (tick * ScoreView.TICK - (this.wide - this.gutter) * 0.3) * this.scale;
  }

  /** What is under a place on the staves. `active` is the track for new notes. */
  hit({ x, y }, active) {
    const row = this.rows.find(r => y < r.end) ?? this.rows.at(-1);
    if (!row) return null;
    const step = row.bottom + Math.round((row.baseline - y) / (ScoreView.GAP / 2)), tick = this.tickAt(x);
    const parts = [...row.parts].sort((a, b) => (b.id === active) - (a.id === active));
    for (const { id, items } of parts) {
      for (let i = firstAfter(items, tick - 2, n => n.tick + n.ticks); i < items.length && items[i].tick < tick + 2; i++) {
        const note = items[i], middle = note.rest ? row.lineTop + 2 * ScoreView.GAP : this.y(row, note.step);
        if (Math.abs(x - this.x(note.tick)) <= 9 && Math.abs(y - middle) <= (note.rest ? 16 : 6)) return { row, step, tick, track: id, note };
      }
    }
    return { row, step, tick, track: this.together ? active : row.parts[0].id, note: null };
  }

  toggleClef(track) {
    this.clefs[track] = this.clefs[track] === 'treble' ? 'bass' : 'treble';
    this.layout();
  }

  draw(position, playing) {
    if (!this.song) return;
    const width = this.wide, G = ScoreView.GAP;
    const g = fitCanvas(this.canvas, width * this.scale, this.height * this.scale);
    g.scale(this.scale, this.scale);
    const { selection = null, ghost = null } = this.edit ?? {};
    const [from, to] = this.window;
    const ink = '#141a2c', faint = '#9aa3b5';

    g.save();
    g.beginPath(); g.rect(this.gutter, 0, width, this.height); g.clip();
    const playX = this.x(position);
    g.fillStyle = '#ffd9ad';
    g.fillRect(playX - 7, 20, 14, this.height - 24);

    if (selection) {
      for (const row of this.rows) {
        if (!row.ids.some(id => selection.tracks.includes(id))) continue;
        const isCaret = selection.from === selection.to, x = this.x(selection.from) - 10;
        g.fillStyle = isCaret ? '#0055aa' : 'rgba(0, 85, 170, 0.13)';
        g.fillRect(x, row.lineTop - 14, isCaret ? 2 : this.x(selection.to) - x - 10, row.baseline - row.lineTop + 28);
      }
    }
    g.lineWidth = 1;
    g.strokeStyle = faint;
    for (const row of this.rows) {
      for (let line = 0; line < 5; line++) {
        const y = Math.round(row.lineTop + line * G) + 0.5;
        g.beginPath(); g.moveTo(this.gutter, y); g.lineTo(Math.min(width, this.x(this.end)), y); g.stroke();
      }
    }
    g.font = '11px ui-monospace, Menlo, Consolas, monospace';
    g.textBaseline = 'middle';
    for (let bar = Math.floor(from / this.barTicks); bar * this.barTicks <= Math.min(to, this.end); bar++) {
      const x = Math.round(this.x(bar * this.barTicks) - ScoreView.INSET + 4) + 0.5;
      g.strokeStyle = faint;
      for (const row of this.rows) { g.beginPath(); g.moveTo(x, row.lineTop); g.lineTo(x, row.baseline); g.stroke(); }
      if (this.together && this.rows.length === 2) {
        g.beginPath(); g.moveTo(x, this.rows[0].lineTop); g.lineTo(x, this.rows[1].baseline); g.stroke();
      }
      g.fillStyle = '#5a6377';
      g.textAlign = 'left';
      g.fillText(String(bar + 1), x + 2, 11);
    }

    this.rows.forEach((row, rowIndex) => {
      row.parts.forEach((part, order) => {
        const color = TRACK_COLORS[part.id];
        const start = Math.max(0, firstAfter(part.items, from - this.beatTicks, n => n.tick + n.ticks));
        const beams = new Set();
        for (let i = start; i < part.items.length && part.items[i].tick < to + this.beatTicks; i++) {
          const note = part.items[i];
          const on = playing && !note.rest && position >= note.tick && position < note.tick + note.ticks * 0.75;
          if (note.rest) this.drawRest(g, note, row, faint);
          else this.drawNote(g, note, row, on ? '#d25500' : this.isSelected(part.id, note) ? '#0a6fd6' : this.together ? color : ink);
          if (note.beam) beams.add(note.beam);
        }
        for (const beam of beams) this.drawBeam(g, beam, row, this.together ? color : ink);
        if (!this.together) this.drawChanges(g, part, row.markTop, from, to, color);
        else if (rowIndex === 0) this.drawChanges(g, part, 22 + order * ScoreView.MARK, from, to, color);
      });
    });
    if (ghost) this.drawGhost(g, ghost);
    g.strokeStyle = '#ff8800';
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(playX, 20); g.lineTo(playX, this.height - 4); g.stroke();
    g.restore();
    this.drawGutter(g, position, ink);
  }

  isSelected(track, note) {
    const selection = this.edit?.selection;
    return !!selection && selection.tracks.includes(track) && note.tick >= selection.from && note.tick < selection.to;
  }

  /** The note that a click would write. `between` moves what follows. */
  drawGhost(g, { row, tick, ticks, step, accidental, isRest, between }) {
    const color = '#d25500', shift = between ? 10 / ScoreView.TICK : 0;
    g.globalAlpha = 0.65;
    if (between) {
      g.fillStyle = color;
      g.fillRect(this.x(tick) - 11, row.lineTop - 12, 1.5, row.baseline - row.lineTop + 24);
    }
    const note = { tick: tick - shift, ticks, step, accidental, up: step < row.bottom + 4 };
    if (isRest) this.drawRest(g, note, row, color); else this.drawNote(g, note, row, color);
    g.globalAlpha = 1;
  }

  drawChanges(g, part, top, from, to, color) {
    const { changes } = part;
    g.font = '600 11px system-ui, sans-serif';
    g.textAlign = 'left';
    for (let i = Math.max(0, firstAfter(changes, from, c => c.tick) - 1); i < changes.length && changes[i].tick < to; i++) {
      const { number, name, missing } = this.song.instruments.get(changes[i].slot);
      const x = this.x(changes[i].tick) - 5, next = i + 1 < changes.length ? this.x(changes[i + 1].tick) - 5 : Infinity;
      const room = next - x - 3;
      let label = `${number} ${name}`;
      if (g.measureText(label).width + 10 > room) label = String(number);
      const wide = Math.min(g.measureText(label).width + 10, Math.max(room, 12));
      g.fillStyle = missing ? '#fff' : color;
      g.strokeStyle = color;
      g.lineWidth = 1;
      g.setLineDash(missing ? [3, 2] : []);
      g.beginPath(); g.rect(x, top, wide, 15); g.fill(); g.stroke();
      g.setLineDash([]);
      g.beginPath(); g.moveTo(x, top); g.lineTo(x, top + 20); g.stroke();
      g.fillStyle = missing ? color : '#fff';
      g.fillText(label, x + 5, top + 8);
    }
  }

  y(row, step) { return row.baseline - (step - row.bottom) * ScoreView.GAP / 2; }

  stem(note, row) {
    const x = this.x(note.tick) + (note.up ? 5.4 : -5.4), y = this.y(row, note.step);
    let end = y + (note.up ? -3.3 : 3.3) * ScoreView.GAP;
    if (note.beam) {
      const line = this.beamLine(note.beam, row);
      end = line.y + (this.x(note.tick) - this.x(line.tick)) * line.slope;
    }
    return { x, y, end };
  }

  beamLine(beam, row) {
    const first = beam.notes[0], last = beam.notes[beam.notes.length - 1], G = ScoreView.GAP;
    const a = this.y(row, first.step), b = this.y(row, last.step);
    const span = (last.tick - first.tick) * ScoreView.TICK;
    const slope = Math.max(-0.25, Math.min(0.25, (b - a) / span));
    // Move the beam until every stem has a useful length.
    const offsets = beam.notes.map(n => this.y(row, n.step) - (n.tick - first.tick) * ScoreView.TICK * slope);
    const y = beam.up ? Math.min(...offsets) - 3 * G : Math.max(...offsets) + 3 * G;
    return { tick: first.tick, y, slope };
  }

  drawNote(g, note, row, color) {
    const G = ScoreView.GAP, x = this.x(note.tick), y = this.y(row, note.step);
    g.strokeStyle = g.fillStyle = color;
    g.lineWidth = 1.2;
    for (let s = row.bottom - 2; s >= note.step; s -= 2) this.ledger(g, x, this.y(row, s));
    for (let s = row.bottom + 10; s <= note.step; s += 2) this.ledger(g, x, this.y(row, s));
    g.save();
    g.translate(x, y);
    g.rotate(-0.32);
    g.beginPath();
    g.ellipse(0, 0, 6, 4.3, 0, 0, 7);
    if (note.ticks >= 16) { g.lineWidth = 1.9; g.stroke(); } else g.fill();
    g.restore();
    if (note.ticks % 3 === 0) { g.beginPath(); g.arc(x + 11, y - (note.step & 1 ? 0 : 3), 1.8, 0, 7); g.fill(); }
    if (note.accidental !== null) this.drawAccidental(g, x - 13, y, note.accidental);
    if (note.ticks >= 32) return;
    const stem = this.stem(note, row);
    g.lineWidth = 1.4;
    g.beginPath(); g.moveTo(stem.x, y); g.lineTo(stem.x, stem.end); g.stroke();
    if (note.ticks < 8 && !note.beam) {
      const down = note.up ? 1 : -1;
      for (let flag = 0; flag < (note.ticks < 4 ? 2 : 1); flag++) {
        const top = stem.end + flag * 7 * down;
        g.beginPath();
        g.moveTo(stem.x, top);
        g.bezierCurveTo(stem.x + 1, top + 9 * down, stem.x + 11, top + 10 * down, stem.x + 7, top + 21 * down);
        g.bezierCurveTo(stem.x + 9, top + 12 * down, stem.x + 3, top + 12 * down, stem.x, top + 6 * down);
        g.fill();
      }
    }
  }

  ledger(g, x, y) { g.beginPath(); g.moveTo(x - 9, y); g.lineTo(x + 9, y); g.stroke(); }

  drawBeam(g, beam, row, color) {
    g.fillStyle = color;
    const line = this.beamLine(beam, row), side = beam.up ? 5.4 : -5.4, down = beam.up ? 1 : -1;
    const bar = (x0, x1, level) => {
      const at = x => line.y + (x - this.x(line.tick) - side) * line.slope + level * 6.5 * down;
      g.beginPath();
      g.moveTo(x0, at(x0)); g.lineTo(x1, at(x1)); g.lineTo(x1, at(x1) + 4 * down); g.lineTo(x0, at(x0) + 4 * down);
      g.fill();
    };
    const xs = beam.notes.map(n => this.x(n.tick) + side);
    bar(xs[0] - 0.7, xs[xs.length - 1] + 0.7, 0);
    beam.notes.forEach((note, i) => {
      if (note.ticks >= 4) return;
      if (i + 1 < beam.notes.length && beam.notes[i + 1].ticks < 4) bar(xs[i], xs[i + 1], 1);
      else if (!(i > 0 && beam.notes[i - 1].ticks < 4)) bar(i ? xs[i] - 8 : xs[i], i ? xs[i] : xs[i] + 8, 1);
    });
  }

  drawAccidental(g, x, y, kind) {
    g.lineWidth = 1.2;
    const line = (a, b, c, d) => { g.beginPath(); g.moveTo(x + a, y + b); g.lineTo(x + c, y + d); g.stroke(); };
    if (kind === 1) {
      line(-1.7, -7.5, -1.7, 8.5); line(1.7, -8.5, 1.7, 7.5);
      g.lineWidth = 2.2;
      line(-4, -1.7, 4, -3.7); line(-4, 3.7, 4, 1.7);
    } else if (kind === -1) {
      line(-2.5, -11, -2.5, 4.5);
      g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(x - 2.5, y - 1); g.bezierCurveTo(x + 5, y - 5, x + 4, y + 1, x - 2.5, y + 4.5); g.stroke();
    } else {
      line(-2.2, -8.5, -2.2, 3.5); line(2.2, -3.5, 2.2, 8.5);
      g.lineWidth = 2.2;
      line(-2.2, -2, 2.2, -3.4); line(-2.2, 3.4, 2.2, 2);
    }
  }

  drawRest(g, note, row, color) {
    const x = this.x(note.tick), G = ScoreView.GAP, middle = row.lineTop + 2 * G;
    g.fillStyle = g.strokeStyle = color;
    if (note.ticks >= 32) g.fillRect(x - 6, middle - G, 13, G / 2);
    else if (note.ticks >= 16) g.fillRect(x - 6, middle - G / 2, 13, G / 2);
    else if (note.ticks >= 8) {
      g.lineWidth = 2.2;
      g.beginPath();
      g.moveTo(x - 3, middle - 13); g.lineTo(x + 3, middle - 5); g.lineTo(x - 2, middle + 1); g.lineTo(x + 4, middle + 8);
      g.bezierCurveTo(x - 5, middle + 4, x - 4, middle + 12, x + 1, middle + 14);
      g.stroke();
    } else {
      g.lineWidth = 1.4;
      const count = note.ticks < 4 ? 2 : 1;
      g.beginPath(); g.moveTo(x + 5, middle - 5); g.lineTo(x, middle + (count === 2 ? 14 : 9)); g.stroke();
      for (let i = 0; i < count; i++) {
        const y = middle - 4 + i * 8, shift = i * 2;
        g.beginPath(); g.arc(x - 2.5 - shift, y, 2.3, 0, 7); g.fill();
        g.beginPath(); g.moveTo(x - 3 - shift, y + 2); g.quadraticCurveTo(x + 2 - shift, y + 3, x + 4.5 - shift, y - 1); g.stroke();
      }
    }
    if (note.ticks % 3 === 0) { g.beginPath(); g.arc(x + 11, middle - 4, 1.8, 0, 7); g.fill(); }
  }

  drawGutter(g, position, ink) {
    const G = ScoreView.GAP, right = this.gutter;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, right, this.height);
    g.strokeStyle = '#c4cad6';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(right - 0.5, 0); g.lineTo(right - 0.5, this.height); g.stroke();
    const labels = this.together ? (this.rows[0]?.parts || []).map((p, i) => [p, 22 + i * ScoreView.MARK + 8])
      : this.rows.map(row => [row.parts[0], row.markTop + 8]);
    g.textBaseline = 'middle';
    for (const row of this.edit && !this.together ? this.rows : []) {
      if (row.ids[0] !== this.edit.track) continue;
      g.fillStyle = TRACK_COLORS[row.ids[0]];
      g.fillRect(0, row.markTop, 5, row.baseline - row.markTop + 6);
    }
    for (const [part, y] of labels) {
      g.textAlign = 'left';
      g.font = '700 12px system-ui, sans-serif';
      g.fillStyle = TRACK_COLORS[part.id];
      g.fillText(part.id < 4 ? `Track ${part.id + 1}` : `MIDI ${part.id + 1}`, 10, y);
    }
    for (const row of this.rows) {
      g.strokeStyle = '#9aa3b5';
      g.lineWidth = 1;
      for (let line = 0; line < 5; line++) {
        const y = Math.round(row.lineTop + line * G) + 0.5;
        g.beginPath(); g.moveTo(10, y); g.lineTo(right, y); g.stroke();
      }
      this.drawClef(g, row, ink);
      const signature = Math.sign(this.song.score.key || 0);
      const base = row.clef === 'treble' ? 35 : 21;
      const places = signature > 0 ? [3, 0, 4, 1, -2, 2, -1] : [-1, 2, -2, 1, -3, 0, -4];
      g.strokeStyle = ink;
      this.keySteps.forEach((_, i) => {
        this.drawAccidental(g, 50 + i * 8, this.y(row, base + places[i]), signature);
      });
      g.fillStyle = ink;
      g.textAlign = 'center';
      g.font = `700 ${G * 2.5}px Georgia, "Times New Roman", serif`;
      const [count, unit] = this.song.score.meter || [4, 4];
      g.fillText(String(count), right - 30, row.lineTop + G + 1);
      g.fillText(String(unit), right - 30, row.lineTop + 3 * G + 1);
    }
  }

  drawClef(g, row, ink) {
    const G = ScoreView.GAP, treble = row.clef === 'treble';
    g.save();
    g.translate(treble ? 26 : 24, row.lineTop + (treble ? 3 : 1) * G);
    g.scale(G, G);
    g.strokeStyle = g.fillStyle = ink;
    g.lineCap = g.lineJoin = 'round';
    g.lineWidth = 0.24;
    g.beginPath();
    if (treble) {
      g.moveTo(0.3, 0.5);
      g.bezierCurveTo(-0.6, 0.6, -0.7, -0.6, 0.15, -0.75);
      g.bezierCurveTo(1.25, -0.85, 1.3, 1, 0.1, 1);
      g.bezierCurveTo(-1.6, 1, -1.6, -0.9, -0.4, -2);
      g.bezierCurveTo(0.45, -2.8, 0.85, -3.5, 0.55, -4.3);
      g.bezierCurveTo(0.3, -4.9, -0.3, -4, -0.15, -3.1);
      g.lineTo(0.42, 1.7);
      g.bezierCurveTo(0.5, 2.6, -0.5, 2.7, -0.6, 2.1);
      g.stroke();
      g.beginPath(); g.arc(-0.42, 2.02, 0.26, 0, 7); g.fill();
    } else {
      g.moveTo(-0.85, 0);
      g.bezierCurveTo(-0.75, -1.25, 1, -1.3, 1, 0.2);
      g.bezierCurveTo(1, 1.5, 0, 2.2, -1, 2.7);
      g.stroke();
      for (const [x, y, r] of [[-0.62, 0.02, 0.32], [1.6, -0.5, 0.17], [1.6, 0.5, 0.17]]) {
        g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      }
    }
    g.restore();
  }
}

class TrackView {
  constructor(canvas, onScrub) {
    this.lane = 46;              // Height of one track
    this.canvas = canvas;
    this.song = null;
    this.back = document.createElement('canvas');
    trackPointer(canvas, (event, isDone) => {
      if (this.song) onScrub((event.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth * this.song.ticks, isDone);
    });
  }

  setSong(song, lanes) {
    this.song = song;
    this.lanes = lanes;
    this.ranges = lanes.map(i => {
      const keys = song.tracks[i].notes.filter(n => n.key !== null).map(n => n.written);
      const low = keys.reduce((a, b) => Math.min(a, b), 127), high = keys.reduce((a, b) => Math.max(a, b), 0);
      const middle = (low + high) / 2, half = Math.max(6, (high - low) / 2);
      return [middle - half, middle + half];
    });
    this.invalidate();
  }

  invalidate() { this.painted = ''; }

  /** The notes change only with the song and the size, so they are kept. */
  paint(width, muted) {
    const key = `${width}|${this.lane}|${window.devicePixelRatio}|${muted.join()}`;
    if (this.painted === key) return;
    this.painted = key;
    const H = this.lane, hasLabels = H >= 34, room = hasLabels ? 17 : 4, thick = Math.max(2, Math.min(7, H / 15)), g = fitCanvas(this.back, width, H * this.lanes.length);
    const scale = width / this.song.ticks;
    this.lanes.forEach((id, lane) => {
      const track = this.song.tracks[id], top = lane * H, [low, high] = this.ranges[lane];
      g.fillStyle = lane & 1 ? '#f3f5f9' : '#fff';
      g.fillRect(0, top, width, H);
      g.globalAlpha = muted[id] || id >= 4 ? 0.35 : 1;
      g.fillStyle = TRACK_COLORS[id];
      for (const note of track.notes) {
        if (note.key === null) continue;
        const y = top + room + (1 - (note.written - low) / (high - low)) * (H - room - 4 - thick);
        g.fillRect(note.tick * scale, y, Math.max(1, note.ticks * 0.75 * scale), thick);
      }
      g.font = '600 10px system-ui, sans-serif';
      g.textBaseline = 'middle';
      let free = -1;
      track.changes.forEach((change, i) => {
        const x = change.tick * scale, next = track.changes[i + 1]?.tick * scale || width;
        const { number, name } = this.song.instruments.get(change.slot);
        g.fillRect(x, top + 2, 1.5, 11);
        if (!hasLabels) return;
        const label = [`${number} ${name}`, String(number)].find(s => g.measureText(s).width + 6 < next - x);
        if (label && x > free) { g.fillText(label, x + 4, top + 8); free = x + 4 + g.measureText(label).width; }
      });
      g.globalAlpha = 1;
    });
  }

  draw(position, window, muted) {
    if (!this.song || !this.lanes.length) return;
    const width = this.canvas.parentElement.clientWidth, height = this.lane * this.lanes.length;
    this.paint(width, muted);
    const g = fitCanvas(this.canvas, width, height), scale = width / this.song.ticks;
    g.drawImage(this.back, 0, 0, width, height);
    g.fillStyle = 'rgba(0, 85, 170, 0.10)';
    if (window) g.fillRect(window[0] * scale, 0, Math.max(3, (window[1] - window[0]) * scale), height);
    g.fillStyle = '#ff8800';
    g.fillRect(position * scale - 1, 0, 2, height);
  }
}
