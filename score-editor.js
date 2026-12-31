// Writing and changing notes on the score. It turns clicks and keys into
// changes of a SongFile; the page then reads that file again like any song.
class ScoreEditor {
  /**
   * The page provides `host`: song(), commit(edit), hear(name, key),
   * instruments(), choose(value), history(), undo(), redo(), save(), seek(tick)
   * and changed(). `commit` runs `edit(file)`, which returns false to refuse.
   */
  constructor(view, bar, host) {
    Object.assign(this, { view, bar, host, isOn: false, tool: 'note', track: 0, selection: null, ghost: null, clip: null, drag: null, movesLater: true });
    this.pen = { length: 8, dot: false, isRest: false, accidental: null, instrument: null };
    this.build();
    const { canvas, scroller } = view;
    canvas.addEventListener('pointerdown', event => this.down(event));
    canvas.addEventListener('pointermove', event => this.move(event));
    canvas.addEventListener('pointerup', event => this.up(event));
    canvas.addEventListener('pointercancel', () => { this.drag = null; this.setGhost(null); });
    canvas.addEventListener('pointerleave', () => { if (!this.drag) this.setGhost(null); });
    scroller.addEventListener('keydown', event => this.typed(event));
  }

  get ticks() { return this.pen.dot ? this.pen.length * 1.5 : this.pen.length; }

  turn(isOn) {
    this.isOn = isOn;
    this.bar.hidden = !isOn;
    this.selection = this.ghost = this.drag = null;
    this.view.edit = isOn ? this : null;
    this.view.canvas.classList.toggle('editing', isOn);
    if (this.host.song()) this.view.layout();
    this.show();
  }

  /** A song was opened, or its file changed. */
  songChanged(isNew) {
    if (isNew) {
      this.selection = this.ghost = this.drag = null;
      this.track = 0;
      const { tracks, instruments } = this.host.song(), slot = tracks.slice(0, 4).flatMap(t => t.changes)[0]?.slot;
      this.pen.instrument = instruments.get(slot)?.name ?? null;
    }
    this.show();
  }

  // ---- Toolbar -------------------------------------------------------------

  build() {
    const make = InstrumentEditor.make, button = (text, action) => InstrumentEditor.button(text, action), S = ScoreEditor;
    const group = (label, ...items) => {
      const box = make('div', 'group');
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', label);
      box.append(...items);
      return box;
    };
    const icon = (label, path, action) => {
      const b = button('', action);
      b.title = label;
      b.setAttribute('aria-label', label);
      b.innerHTML = `<svg viewBox="0 0 20 24" aria-hidden="true">${path}</svg>`;
      return b;
    };
    const plain = (text, label, action) => {
      const b = button(text, action);
      b.title = label;
      b.setAttribute('aria-label', label);
      return b;
    };
    this.toggles = [];
    const toggle = (b, isOn) => { this.toggles.push([b, isOn]); return b; };

    const tools = [['note', 'Write', 'Click a staff to write notes'], ['select', 'Select', 'Click or drag to select notes'], ['erase', 'Erase', 'Click a note to remove it']]
      .map(([name, text, label]) => toggle(plain(text, label, () => { this.tool = name; this.setGhost(null); this.show(); }), () => this.tool === name));
    const lengths = S.LENGTHS.map(([length, name, key]) => toggle(icon(`${name} (${key})`, S.noteIcon(length), () => this.setLength(length)), () => this.pen.length === length));
    const dot = toggle(plain('Dotted', 'Dotted: half as long again (.)', () => this.setLength(this.pen.length, !this.pen.dot)), () => this.pen.dot);
    const rest = toggle(plain('Rest', 'Write rests', () => { this.pen.isRest = !this.pen.isRest; this.show(); }), () => this.pen.isRest);
    const signs = [[1, '♯', 'Sharp'], [-1, '♭', 'Flat'], [0, '♮', 'Natural, against the key signature']]
      .map(([value, text, label]) => toggle(plain(text, label, () => { this.pen.accidental = this.pen.accidental === value ? null : value; this.show(); }), () => this.pen.accidental === value));

    this.instrument = make('select');
    this.instrument.onchange = () => this.setInstrument(this.instrument.value);
    this.trackChoice = make('select');
    this.trackChoice.append(...[0, 1, 2, 3].map(i => new Option(`Track ${i + 1}`, i)));
    this.trackChoice.onchange = () => { this.track = Number(this.trackChoice.value); this.selection = null; this.show(); };
    const mode = make('select');
    mode.append(new Option('Later notes move', 'move'), new Option('Later notes stay', 'stay'));
    mode.title = 'Whether writing and deleting changes the time of the notes that follow in the track';
    mode.onchange = () => { this.movesLater = mode.value === 'move'; this.setGhost(null); };
    const labelled = (text, control) => { const l = make('label', '', `${text} `); l.append(control); return l; };

    this.needsSelection = [
      plain('Cut', 'Cut (⌘X)', () => this.cut()), plain('Copy', 'Copy (⌘C)', () => this.copy()),
      plain('Clear', 'Turn into rests', () => this.clear()), plain('Delete', 'Delete', () => this.remove()),
      plain('Pitch −', 'Down a half step', () => this.transpose(-1)), plain('Pitch +', 'Up a half step', () => this.transpose(1)),
      plain('Octave −', 'Down an octave', () => this.transpose(-12)), plain('Octave +', 'Up an octave', () => this.transpose(12)),
    ];
    this.paste_ = plain('Paste', 'Paste at the selection or the blue line (⌘V)', () => this.paste());
    this.undo = plain('Undo', 'Undo (⌘Z)', () => this.host.undo());
    this.redo = plain('Redo', 'Redo (⇧⌘Z)', () => this.host.redo());
    const [cut, copy, clear, remove, ...pitch] = this.needsSelection;

    this.status = make('p', 'note');
    this.status.setAttribute('role', 'status');
    this.settings = this.buildSettings(labelled);
    this.bar.replaceChildren(
      this.settings,
      group('Tool', ...tools), group('Length', ...lengths, dot, rest), group('Accidental', ...signs),
      group('Where', labelled('Instrument', this.instrument), this.trackChoice, mode),
      group('Change', this.undo, this.redo, cut, copy, this.paste_, clear, remove), group('Pitch', ...pitch),
      this.status,
    );
  }

  buildSettings(labelled) {
    const { make } = InstrumentEditor, box = make('div', 'group song-settings');
    const input = (type, apply) => { const i = make('input'); i.type = type; i.onchange = () => apply(i); return i; };
    const commit = edit => this.host.commit(file => { edit(file); return true; });
    this.title = input('text', i => commit(f => { f.title = i.value.trim() || 'Untitled'; }));
    this.title.maxLength = 60;
    this.tempo = input('number', i => { if (i.value) commit(f => { f.tempo = Number(i.value); }); this.show(); });
    this.tempo.min = 28;
    this.tempo.max = 500;
    this.count = make('select');
    this.count.append(...Array.from({ length: 16 }, (_, i) => new Option(i + 1, i + 1)));
    this.unit = make('select');
    this.unit.append(...[2, 4, 8, 16].map(n => new Option(n, n)));
    this.unit.setAttribute('aria-label', 'Note that gets one beat');
    this.count.onchange = this.unit.onchange = () => commit(f => { f.meter = [Number(this.count.value), Number(this.unit.value)]; });
    this.key = make('select');
    this.key.append(...ScoreEditor.KEYS.map((name, i) => new Option(name, i - 7)));
    this.key.onchange = () => commit(f => { f.key = Number(this.key.value); });
    const meter = labelled('Time', this.count);
    meter.append(' / ', this.unit);
    this.save = InstrumentEditor.button('Save song…', () => this.host.save());
    box.append(labelled('Title', this.title), labelled('Tempo', this.tempo), meter, labelled('Key', this.key), this.save);
    return box;
  }

  /** Brings the toolbar in step with the song and the pen. */
  show() {
    this.host.changed();
    const song = this.host.song();
    if (!this.isOn || !song) return;
    for (const [button, isOn] of this.toggles) button.setAttribute('aria-pressed', String(isOn()));
    this.view.canvas.dataset.tool = this.tool;
    this.trackChoice.value = this.track;
    this.showInstruments();
    const { canUndo, canRedo } = this.host.history(), has = !!this.selection && this.selection.from < this.selection.to;
    this.undo.disabled = !canUndo;
    this.redo.disabled = !canRedo;
    for (const b of this.needsSelection) b.disabled = !has;
    this.paste_.disabled = !this.clip;
    const { score } = song, [count, unit] = score.meter || [4, 4];
    if (document.activeElement !== this.title) this.title.value = score.title;
    this.tempo.value = song.tempo;
    for (const [select, value] of [[this.count, count], [this.unit, unit], [this.key, score.key || 0]]) {
      if (![...select.options].some(o => o.value === String(value))) select.append(new Option(value, value));
      select.value = value;
    }
    this.describe();
  }

  showInstruments() {
    const groups = this.host.instruments(), chosen = this.pen.instrument;
    this.instrument.replaceChildren(...groups.filter(g => g.items.length).map(({ label, kind, items }) => {
      const group = document.createElement('optgroup');
      group.label = label;
      group.append(...items.map(({ name, text = name }) => new Option(text, `${kind}:${name}`, false, kind === 'song' && name === chosen)));
      return group;
    }));
    if (chosen === null) { this.instrument.prepend(new Option('Choose one', '')); this.instrument.value = ''; }
  }

  describe() {
    const { selection, tool } = this, { barTicks, beatTicks } = this.view;
    const place = tick => `bar ${Math.floor(tick / barTicks) + 1}, beat ${Math.floor(tick % barTicks / beatTicks) + 1}`;
    let text = { note: 'Click a staff to write. Drag a note up or down to change it. Click a rest to replace it.',
      select: 'Click a note or drag across notes. Length and instrument buttons then change the selected notes.', erase: 'Click a note or a rest to remove it.' }[tool];
    if (selection) {
      const notes = this.selected();
      if (selection.from === selection.to) text = `Track ${selection.tracks[0] + 1}, ${place(selection.from)}. Type A to G to write notes there, or paste.`;
      else if (notes.length === 1) text = `Track ${selection.tracks[0] + 1}, ${place(notes[0].tick)}: ${this.name(notes[0])}`;
      else text = `${notes.length} notes and rests selected, from ${place(selection.from)}.`;
    }
    if (this.status.textContent !== text) this.status.textContent = text;
  }

  name(note) {
    const base = ScoreEditor.LENGTHS.find(([n]) => n === note.ticks || n * 1.5 === note.ticks), length = `${note.ticks % 3 ? '' : 'dotted '}${base[1].toLowerCase()}`;
    if (note.key === null) return `rest, ${length}`;
    const letters = (this.host.song().score.key || 0) < 0 ? ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'] : ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
    const instrument = this.host.song().instruments.get(note.slot)?.name ?? 'no instrument';
    return `${letters[note.written % 12]}${Math.floor(note.written / 12) - 1}, ${length}, ${instrument}`;
  }

  // ---- Pen -----------------------------------------------------------------

  setLength(length, dot = false) {
    Object.assign(this.pen, { length, dot });
    if (this.tool === 'select' && this.hasNotes) this.resize();
    this.show();
  }

  /** With the Select tool, a new length goes to the selected notes. */
  resize() {
    const { ticks, movesLater } = this, { from, to, tracks } = this.selection, song = this.host.song();
    const end = {};
    const done = this.host.commit(file => tracks.every(track => {
      const starts = song.tracks[track].notes.filter(n => n.tick >= from && n.tick < to);
      let shift = 0;
      for (const note of starts) {
        // When later notes stay, a longer note can cover the next ones.
        if (!movesLater && note.tick < (end[track] ?? 0)) continue;
        if (!file.resize(track, note.tick + shift, ticks, movesLater)) return false;
        end[track] = note.tick + shift + ticks;
        if (movesLater) shift += ticks - note.ticks;
      }
      return true;
    }));
    if (done) this.select(from, Math.max(from, ...Object.values(end)), tracks);
  }

  async setInstrument(value) {
    const name = await this.host.choose(value);
    if (name === null) { this.show(); return; }
    this.pen.instrument = name;
    if (this.tool === 'select' && this.hasNotes) {
      const { from, to, tracks } = this.selection;
      this.host.commit(file => {
        const slot = file.slot(name);
        return slot > 0 && tracks.map(t => file.change(t, from, to, item => { if (item.pitch !== null) item.slot = slot; })).some(Boolean);
      });
    }
    this.show();
    this.host.hear(name, 60);
  }

  // ---- Selection -----------------------------------------------------------

  get hasNotes() { return !!this.selection && this.selection.from < this.selection.to; }

  selected() {
    const { from, to, tracks } = this.selection, song = this.host.song();
    return tracks.flatMap(t => song.tracks[t].notes.filter(n => n.tick >= from && n.tick < to));
  }

  select(from, to, tracks) {
    this.selection = { from, to, tracks };
    if (tracks.length === 1) this.track = tracks[0];
    const [low, high] = this.view.window;
    if (from < low || from > high) this.view.reveal(from);
    this.show();
  }

  /** The notes between two times, widened to whole notes. */
  selectRange(a, b, tracks) {
    const from = Math.max(0, Math.min(a, b)), to = Math.max(a, b);
    if (tracks.length === 1) {
      // The place of a note is its head, which stands at its start.
      const notes = this.host.song().tracks[tracks[0]].notes.filter(n => n.tick >= from - 1 && n.tick <= to + 1);
      if (notes.length) this.select(notes[0].tick, notes.at(-1).tick + notes.at(-1).ticks, tracks);
      return;
    }
    // A bar line stands about three ticks before the first note of its bar.
    const beat = this.view.beatTicks, start = Math.floor((from + 3) / beat) * beat;
    this.select(start, Math.max(start + beat, Math.ceil((to - 1) / beat) * beat), tracks);
  }

  // ---- Pointer -------------------------------------------------------------

  /** Where a click writes, in ticks. */
  target(hit) {
    const S = SongFile, notes = this.host.song().tracks[hit.track].notes, grid = Math.min(8, this.pen.length);
    const end = notes.length ? notes.at(-1).tick + notes.at(-1).ticks : 0;
    const near = notes.find(n => Math.abs(n.tick - hit.tick) <= 1.5);
    if (hit.note) return { tick: hit.note.tick, between: false };
    if (hit.tick < end) {
      if (this.movesLater) return { tick: S.at(notes, hit.tick - 1).start, between: true };
      if (near) return { tick: near.tick, between: false };
    }
    const snapped = Math.floor((hit.tick + 1) / grid) * grid;
    // A click just after the end continues the track without a rest.
    if (hit.tick >= end && (snapped - end < Math.max(8, this.ticks) || !S.rests(snapped - end))) return { tick: end, between: false };
    return { tick: Math.max(0, snapped), between: false };
  }

  setGhost(ghost) {
    if (!ghost && !this.ghost) return;
    this.ghost = ghost;
    this.host.changed();
  }

  /** The pitch that is written for a step, kept in the range of a score. */
  pitch(step, accidental = this.pen.accidental) { return Math.max(0, Math.min(127, this.view.pitchAt(step, accidental))); }

  down(event) {
    if (!this.isOn || event.button || !this.host.song()) return;
    const place = this.view.place(event), hit = this.view.hit(place, this.track);
    if (!hit || hit.track > 3) return;
    this.view.scroller.focus({ preventScroll: true });
    if (place.x < this.view.gutter) {
      if (!this.view.together && place.y > hit.row.lineTop && place.y < hit.row.baseline && place.x < 46) this.view.toggleClef(hit.track);
      this.track = hit.track;
      this.show();
      return;
    }
    this.track = hit.track;
    this.view.canvas.setPointerCapture(event.pointerId);
    const isNote = hit.note && !hit.note.rest;
    if (event.shiftKey && this.selection) this.drag = { kind: 'extend' };
    else if (isNote && this.tool !== 'erase') this.drag = { kind: 'pitch', note: hit.note, start: place.y, pitch: hit.note.written };
    else if (this.tool === 'select') this.drag = { kind: 'range', from: hit.tick, start: place.x, track: hit.track, moved: false };
    else this.drag = { kind: this.tool };
    this.move(event);
  }

  move(event) {
    if (!this.isOn || !this.host.song()) return;
    const place = this.view.place(event), hit = this.view.hit(place, this.track), { drag } = this;
    if (!hit || (!drag && place.x < this.view.gutter)) { this.setGhost(null); return; }
    if (drag?.kind === 'pitch') {
      const steps = Math.round((drag.start - place.y) / (ScoreView.GAP / 2)), { note } = drag;
      const pitch = steps ? this.pitch(note.step + steps, null) : note.written;
      if (pitch === drag.pitch) return;
      drag.pitch = pitch;
      this.hear(note.slot, pitch);
      const row = this.view.rows.find(r => r.ids.includes(this.track) && (!this.view.together || r === hit.row)) ?? hit.row;
      this.setGhost({ row, tick: note.tick, ticks: note.ticks, isRest: false, between: false, ...this.view.spell(pitch, (this.host.song().score.key || 0) < 0), accidental: null });
    } else if (drag?.kind === 'range') {
      if (!drag.moved && Math.abs(place.x - drag.start) < 5) return;
      drag.moved = true;
      const ends = [drag.track, hit.track].sort(), tracks = this.view.together ? [this.track] : [0, 1, 2, 3].filter(t => t >= ends[0] && t <= ends[1]);
      this.selectRange(drag.from, hit.tick, tracks);
    } else if (this.tool === 'note' && drag?.kind !== 'extend' && hit.track < 4 && (event.pointerType === 'mouse' || drag)) {
      if (hit.note && !hit.note.rest) { this.setGhost(null); return; }
      this.setGhost({ row: hit.row, ticks: this.ticks, step: hit.step, accidental: this.pen.accidental, isRest: this.pen.isRest, ...this.target(hit) });
    }
  }

  up(event) {
    const { drag } = this;
    if (!drag) return;
    this.drag = null;
    this.ghost = null;
    const hit = this.view.hit(this.view.place(event), this.track);
    if (drag.kind === 'pitch') {
      const { note, pitch } = drag, end = note.tick + note.ticks;
      if (pitch !== note.written) this.host.commit(f => f.change(this.track, note.tick, end, i => { i.pitch = pitch; }) > 0);
      else this.hear(note.slot, pitch);
      // The next notes get the instrument of the note that was clicked.
      this.pen.instrument = this.host.song().instruments.get(note.slot)?.name ?? this.pen.instrument;
      this.select(note.tick, end, [this.track]);
    } else if (drag.kind === 'range' && !drag.moved && hit) {
      const { notes } = this.host.song().tracks[hit.track], { index, start } = SongFile.at(notes, hit.tick - 1), beat = this.view.beatTicks;
      // Beyond the end the line goes to a beat. Rests fill the gap when something is put there.
      const tick = index < notes.length ? start : Math.max(start, Math.floor((hit.tick + 1) / beat) * beat);
      if (hit.note) this.select(hit.note.tick, hit.note.tick + hit.note.ticks, [hit.track]);
      else { this.select(tick, tick, [hit.track]); this.host.seek(tick); }
    } else if (drag.kind === 'extend' && hit) {
      const { from, to, tracks } = this.selection, ends = [Math.min(...tracks, hit.track), Math.max(...tracks, hit.track)];
      this.selectRange(hit.tick < from ? hit.tick : from, hit.tick < from ? to - 2 : hit.tick, this.view.together ? tracks : [0, 1, 2, 3].filter(t => t >= ends[0] && t <= ends[1]));
    } else if (drag.kind === 'erase' && hit?.note) {
      this.selection = { from: hit.note.tick, to: hit.note.tick + hit.note.ticks, tracks: [hit.track] };
      this.remove();
    } else if (drag.kind === 'note' && hit && hit.track === this.track) {
      this.write(this.pen.isRest ? null : this.pitch(hit.step), this.target(hit).tick, hit.note);
    }
    this.show();
  }

  hear(slot, written) {
    const song = this.host.song(), name = song.instruments.get(slot)?.name;
    if (name) this.host.hear(name, written + (song.score.transpose >> 4) - 8);
  }

  // ---- Changes -------------------------------------------------------------

  /** Writes one note or rest and selects it. `rest` is a rest to put it on. */
  write(pitch, tick, rest = null) {
    const { ticks, track, movesLater } = this, name = this.pen.instrument;
    if (pitch !== null && name === null) { this.host.say('Choose an instrument for the notes first.'); return; }
    const done = this.host.commit(file => {
      const slot = pitch === null ? 0 : file.slot(name), items = [SongFile.item(pitch, ticks, slot)];
      if (pitch !== null && !slot) return false;
      if (!movesLater || (rest && ticks <= rest.ticks)) return file.overwrite(track, tick, items);
      if (rest) file.remove(track, tick, tick + rest.ticks);
      return file.insert(track, tick, items);
    });
    if (!done) return;
    this.select(tick, tick + ticks, [track]);
    if (pitch !== null) this.host.hear(name, pitch + (this.host.song().score.transpose >> 4) - 8);
  }

  remove() {
    if (!this.hasNotes) return;
    if (!this.movesLater) { this.clear(); return; }
    const { from, to, tracks } = this.selection;
    // Whole beats across tracks can cut a note in one of them, so count each track.
    if (this.host.commit(file => tracks.map(t => file.remove(t, from, to)).some(Boolean))) this.select(from, from, tracks);
  }

  clear() {
    if (!this.hasNotes) return;
    const { from, to, tracks } = this.selection;
    this.host.commit(file => tracks.map(t => file.clear(t, from, to)).some(Boolean));
    this.show();
  }

  copy() {
    if (!this.hasNotes) return;
    const { from, to, tracks } = this.selection, file = new SongFile(this.host.song().bytes);
    // Names, because another song has other instrument numbers.
    this.clip = tracks.map(track => ({ track, items: file.copy(track, from, to).map(i => ({ ...i, name: file.names[i.slot] })) }));
    this.show();
  }

  cut() { this.copy(); this.remove(); }

  async paste() {
    if (!this.clip) return;
    const { clip, movesLater } = this, S = SongFile, song = this.host.song();
    const { notes } = song.tracks[this.track];
    const tick = this.selection?.from ?? (notes.length ? notes.at(-1).tick + notes.at(-1).ticks : 0);
    // Load what another song brought along.
    for (const name of new Set(clip.flatMap(c => c.items).filter(i => i.pitch !== null).map(i => i.name))) {
      if (name && await this.host.choose(`any:${name}`) === null) return;
    }
    const parts = clip.map(({ track, items }) => ({ track: clip.length > 1 ? track : this.track, items })).filter(p => p.items.length);
    const done = this.host.commit(file => parts.every(({ track, items }) => {
      const fresh = items.map(i => S.item(i.pitch, i.ticks, i.name ? file.slot(i.name) : 0));
      if (!movesLater) return file.overwrite(track, tick, fresh);
      // A note can sound across this time in another track. It keeps its length.
      return file.insert(track, Math.max(tick, S.at(file.track(track).items, tick).start), fresh);
    }));
    if (done && parts.length) this.select(tick, tick + Math.max(...parts.map(p => S.total(p.items))), parts.map(p => p.track));
  }

  /** Moves pitches by half steps. */
  transpose(by) {
    if (!this.hasNotes) return;
    const notes = this.selected().filter(n => n.key !== null), { from, to, tracks } = this.selection;
    if (!notes.length || notes.some(n => n.written + by < 0 || n.written + by > 127)) return;
    this.host.commit(file => tracks.map(t => file.change(t, from, to, i => { if (i.pitch !== null) i.pitch += by; })).some(Boolean));
    if (notes.length === 1) this.hear(notes[0].slot, notes[0].written + by);
    this.show();
  }

  // ---- Keys ----------------------------------------------------------------

  typed(event) {
    if (!this.isOn || !this.host.song() || event.altKey) return;
    const { key } = event, letter = key.toUpperCase(), command = event.metaKey || event.ctrlKey;
    const actions = command ? {
      Z: () => (event.shiftKey ? this.host.redo() : this.host.undo()), Y: () => this.host.redo(),
      X: () => this.cut(), C: () => this.copy(), V: () => this.paste(), S: () => this.host.save(),
      A: () => { const t = this.host.song().tracks[this.track]; if (t.ticks) this.select(0, t.ticks, [this.track]); },
    } : {
      Delete: () => this.remove(), Backspace: () => this.remove(), Escape: () => { this.selection = null; this.show(); },
      ArrowLeft: () => this.step(-1), ArrowRight: () => this.step(1),
      ArrowUp: () => this.transpose(event.shiftKey ? 12 : 1), ArrowDown: () => this.transpose(event.shiftKey ? -12 : -1),
      '.': () => this.setLength(this.pen.length, !this.pen.dot), R: () => this.writeNext(null),
    };
    const length = ScoreEditor.LENGTHS.find(([, , k]) => k === key), step = 'CDEFGAB'.indexOf(letter);
    const action = actions[key] ?? actions[letter] ?? (command ? null
      : length ? () => this.setLength(length[0]) : letter.length === 1 && step >= 0 ? () => this.writeLetter(step) : null);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();                                          // The instrument keyboard listens too.
    action();
  }

  /** Goes to the note before or after the selection. */
  step(by) {
    const { notes } = this.host.song().tracks[this.track];
    if (!notes.length) return;
    const { from = 0, to = 0 } = this.selection ?? {}, next = by > 0 ? notes.find(n => n.tick >= to) : notes.findLast(n => n.tick < from);
    if (next) { this.select(next.tick, next.tick + next.ticks, [this.track]); if (next.key !== null) this.hear(next.slot, next.written); }
    else if (by > 0) this.select(notes.at(-1).tick + notes.at(-1).ticks, notes.at(-1).tick + notes.at(-1).ticks, [this.track]);
  }

  /** After the selection, or at the end of the track. */
  get next() {
    const { notes } = this.host.song().tracks[this.track];
    return this.selection?.to ?? (notes.length ? notes.at(-1).tick + notes.at(-1).ticks : 0);
  }

  writeNext(pitch) { this.write(pitch, this.next); }

  /** Writes the nearest such letter to the note before. */
  writeLetter(letter) {
    const before = this.host.song().tracks[this.track].notes.findLast(n => n.key !== null && n.tick < Math.max(1, this.next));
    const row = this.view.rows.find(r => r.ids.includes(this.track)), middle = before ? this.view.spell(before.written, false).step : (row?.bottom ?? 30) + 4;
    let step = Math.floor(middle / 7) * 7 + letter;
    if (step - middle > 3) step -= 7; else if (middle - step > 3) step += 7;
    this.writeNext(this.pitch(step));
  }

  static LENGTHS = [[32, 'Whole', '1'], [16, 'Half', '2'], [8, 'Quarter', '3'], [4, 'Eighth', '4'], [2, 'Sixteenth', '5']];
  static KEYS = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'].map((major, i) =>
    `${major} major, ${['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'][i]} minor`);

  static noteIcon(length) {
    const isOpen = length >= 16, head = `<ellipse cx="8" cy="${length >= 32 ? 12 : 19}" rx="4.4" ry="3.2" transform="rotate(-18 8 ${length >= 32 ? 12 : 19})" fill="${isOpen ? 'none' : 'currentColor'}" stroke="currentColor" stroke-width="1.6"/>`;
    const stem = length < 32 ? '<path d="M12.2 18V3" stroke="currentColor" stroke-width="1.5"/>' : '';
    const flags = [...Array(length < 4 ? 2 : length < 8 ? 1 : 0)].map((_, i) => `<path d="M12.2 ${3 + i * 5}c1 4 5 4 4 9" fill="none" stroke="currentColor" stroke-width="1.6"/>`).join('');
    return head + stem + flags;
  }
}
