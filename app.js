// Opens files, runs the player on the audio thread and keeps the page in step.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const E = SonixEngine();
  const files = { smus: [], instr: [], ss: [] };
  const state = { song: null, scrub: null, tick: 0, playing: false, stamp: null, levels: [0, 0, 0, 0], mute: Array(8).fill(false), solo: Array(8).fill(false) };
  const score = new ScoreView($('score'), $('score-canvas'), $('spacer'), $('ruler'), scrub);
  const tracks = new TrackView($('track-canvas'), scrub);

  // ---- Audio ---------------------------------------------------------------

  // This function runs on the audio thread. It must not use anything outside.
  function processor(engine) {
    registerProcessor('sonix', class extends AudioWorkletProcessor {
      constructor() {
        super();
        this.playing = false;
        this.blocks = 0;
        this.port.onmessage = ({ data }) => this.receive(data);
      }

      receive(m) {
        if (m.song) {
          // An edit sends only the score. The instruments are here already.
          const instruments = m.song.instruments ?? this.renderer.instruments;
          this.renderer = new engine.Renderer(m.song.score, instruments, { ...m.options, sampleRate });
          this.id = m.song.id;
          if (m.song.instruments) this.audition = null;
          this.tail = 0;
        }
        const r = this.renderer;
        if (!r) return;
        if (m.instrument) {
          r.replaceInstrument(m.instrument.name, m.instrument.voice);
          if (this.audition && this.auditioned === m.instrument.name) this.audition.instrument = m.instrument.voice;
          return;
        }
        if (m.note) { this.note(m.note, m.options); return; }
        if (m.options) { r.filter = m.options.filter; r.system = m.options.system; r.width = m.options.width; }
        if (m.muted) r.muted = m.muted;
        if (m.seek !== undefined) { r.seek(m.seek); this.tail = 0; }
        if (m.playing !== undefined) this.playing = m.playing;
        if (m.loop !== undefined) this.loop = m.loop;
        this.report();
      }

      note({ key, name }, options) {
        if (key === null) { this.audition?.release(); return; }
        if (!this.audition?.isActive || this.auditioned !== name) {
          const { score, instruments } = this.renderer;
          this.audition = new engine.Audition(instruments[name], score, { ...options, sampleRate });
          this.auditioned = name;
        }
        this.audition.press(key);
      }

      report() {
        const r = this.renderer;
        this.port.postMessage({ id: this.id, tick: r.position, time: currentTime, playing: this.playing, levels: Array.from(r.peaks) });
        r.peaks.fill(0);
      }

      process(_, [output]) {
        const r = this.renderer;
        if (r && this.playing) this.renderSong(r, output);
        if (this.audition?.isActive) this.audition.mix(output[0], output[1]);
        return true;
      }

      renderSong(r, output) {
        r.render(output[0], output[1] || new Float32Array(output[0].length));
        if (!r.isPlaying) {
          // Let the last notes fade before the end.
          if (this.loop) r.seek(0);
          else if ((this.tail += output[0].length) > sampleRate) {
            this.playing = false;
            this.tail = 0;
            r.seek(0);
            this.port.postMessage({ id: this.id, ended: true });
          }
        }
        if (++this.blocks % 6 === 0) this.report();
      }
    });
  }

  const audio = { context: null, node: null, gain: null };
  const options = () => ({ filter: $('filter').value, system: $('system').value, width: Number($('width').value) });
  const muted = () => {
    const solo = state.solo.some(Boolean);
    return state.mute.map((m, i) => m || (solo && !state.solo[i]));
  };
  const send = message => audio.node?.port.postMessage(message);
  const sendSong = (onlyScore = false) => {
    const { score, voices, id } = state.song;
    send({ song: { score, instruments: onlyScore ? null : voices, id }, options: options(), muted: muted().slice(0, 4), loop: $('loop').checked, seek: state.tick });
  };

  const ready = () => Promise.all([startAudio(), audio.context.resume()]);
  let starting = null;
  function startAudio() {
    starting ??= (async () => {
      const context = audio.context = new AudioContext({ latencyHint: 'interactive' });
      const source = `(${processor})((${SonixEngine})())`;
      // Chrome refuses a blob or a second file here when the page comes from a disk.
      await context.audioWorklet.addModule(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);
      audio.gain = new GainNode(context, { gain: Number($('volume').value) });
      audio.node = new AudioWorkletNode(context, 'sonix', { numberOfInputs: 0, outputChannelCount: [2] });
      audio.node.connect(audio.gain).connect(context.destination);
      audio.node.port.onmessage = ({ data }) => {
        if (data.id !== state.song?.id) return;
        if (data.ended) { if (state.playing) { setPlaying(false); seek(0); } return; }
        state.stamp = data;
        state.levels = state.levels.map((v, i) => Math.max(v * 0.8, data.levels[i]));
        changed();
      };
      sendSong();
    })().catch(error => { starting = null; throw error; });
    return starting;
  }

  async function play() {
    if (!state.song) return;
    try {
      await ready();
    } catch (error) {
      say(`This browser could not start the audio player. ${error.message}`);
      return;
    }
    state.stamp = null;
    setPlaying(true);
    send({ seek: state.tick, playing: true });
  }

  function pause() {
    if (!state.playing) return;
    state.tick = position();
    setPlaying(false);
    send({ playing: false });
  }

  /** Ends the music, and takes the song and the playhead to the start. */
  function stop() {
    if (!state.song) return;
    pause();
    state.scrub = null;
    seek(0);
    $('score').scrollLeft = 0;
  }

  /** Moves the playhead with the pointer. The music goes there at the end. */
  function scrub(tick, isDone) {
    if (!state.song) return;
    const place = Math.max(0, Math.min(tick, state.song.ticks - 1));
    if (isDone) { state.scrub = null; seek(place); return; }
    state.scrub = place;
    if (!inView(place)) score.reveal(place);
    changed();
  }

  function setPlaying(value) {
    state.playing = value;
    $('play-label').textContent = value ? 'Pause' : 'Play';
    $('play-icon').setAttribute('d', value ? 'M3 2h4v12H3zM9 2h4v12H9z' : 'M4 2l10 6-10 6z');
    changed();
  }

  function seek(tick) {
    if (!state.song) return;
    state.tick = Math.max(0, Math.min(tick, state.song.ticks - 1));
    state.stamp = null;
    send({ seek: state.tick });
    if (!inView(state.tick)) score.reveal(state.tick);
    changed();
  }

  /** What is heard now: the last report, moved on by the time since then. */
  function position() {
    const { stamp, song, playing } = state;
    if (state.scrub !== null) return state.scrub;
    if (!playing || !stamp || !stamp.playing) return state.tick;
    const latency = audio.context.outputLatency || audio.context.baseLatency || 0;
    const elapsed = audio.context.currentTime - stamp.time - latency;
    return Math.max(0, Math.min(song.ticks, stamp.tick + elapsed / song.clock.secondsPerTick($('system').value)));
  }

  // ---- Files ---------------------------------------------------------------

  const extension = name => name.toLowerCase().split('.').pop();
  const stem = name => name.replace(/\.[^.]*$/, '').toLowerCase();
  const folderOf = path => path.split('/').slice(0, -1).join('/');

  // Instruments that were opened without songs were chosen on purpose, so the
  // newest of these come first.
  let choice = 0;
  function addFiles(list, onlyInstruments = false) {
    const added = [], usable = list.filter(({ file }) => {
      const type = extension(file.name);
      return files[type] && !file.name.startsWith('._') && !(onlyInstruments && type === 'smus');
    });
    const instruments = usable.filter(({ file }) => extension(file.name) === 'instr').length;
    const chosen = usable.some(({ file }) => extension(file.name) === 'smus') ? 0 : ++choice;
    for (const { file, path } of usable) {
      const kind = files[extension(file.name)], entry = { file, path, name: file.name, chosen };
      const at = kind.findIndex(f => f.path === path);
      // A song with changes stays, beside the file that was opened again.
      if (at >= 0 && isUnsaved(kind[at])) kind[at].path += ' (changed)';
      if (at < 0 || isUnsaved(kind[at])) kind.push(entry); else kind[at] = entry;
      if (kind === files.smus) added.push(entry);
    }
    sortSongs();
    showLibrary();
    if (added.length) openSong(files.smus.find(f => added.includes(f)));
    else if (!instruments && !usable.length) say(onlyInstruments ? 'There are no Sonix instruments (.instr) in that folder.' : 'No Sonix songs or instruments were found there.');
    else if (state.song?.entry) openSong(state.song.entry, true);         // New instruments for the open song
    else say(`${instruments === 1 ? 'One instrument is' : `${instruments} instruments are`} ready. Now open a song.`);
  }

  const sortSongs = () => files.smus.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  const isUnsaved = entry => !!entry.draft && entry.draft.bytes !== entry.draft.saved;

  /** Sonix keeps "Instruments" beside "Scores". Copies elsewhere come later. */
  function candidates(kind, name, near) {
    const parent = folderOf(near), first = [near, `${parent}/Instruments`, `${near}/Instruments`, parent].map(p => p.replace(/^\//, '').toLowerCase());
    if (kind === 'instr') first.unshift(first.splice(1, 1)[0]);
    const shared = path => { let i = 0; while (i < near.length && near[i] === path[i]) i++; return i; };
    return files[kind].filter(f => stem(f.name) === name.toLowerCase() && f.file.size > 0)
      .map(f => {
        const at = first.indexOf(folderOf(f.path).toLowerCase());
        return { f, rank: at < 0 ? first.length : at, shared: shared(f.path) };
      })
      .sort((a, b) => b.f.chosen - a.f.chosen || a.rank - b.rank || b.shared - a.shared).map(c => c.f);
  }

  const read = async entry => new Uint8Array(await entry.file.arrayBuffer());

  async function loadInstrument(name, near) {
    for (const entry of candidates('instr', name, near)) {
      const bytes = await read(entry), reference = E.sampleReference(bytes);
      const samples = reference ? candidates('ss', reference.replace(/\.ss$/i, ''), folderOf(entry.path)) : [null];
      for (const sample of samples) {
        const data = sample && await read(sample);
        if (E.parseInstrument(bytes, data)) return { id: entry.path, bytes, sample: data };
      }
    }
    return made.get(name.toLowerCase()) ?? null;
  }

  // Instruments that were made here, by name in small letters.
  const made = new Map();

  // Heard in place of an instrument that is not there. The page always says so.
  const plainTone = () => sonixDemo().instruments.Glass.bytes.slice();

  // Changed instruments by file, kept until the page closes.
  const edits = new Map();

  /** Adds the sound and any edits to loaded instrument files. */
  function prepare(sources, fallback) {
    const patches = {};
    for (const [name, source] of Object.entries(sources)) {
      const id = source?.id ?? `${fallback}:${name}`, original = source?.bytes ?? plainTone();
      const edit = edits.get(id), bytes = (edit?.bytes ?? original).slice();
      patches[name] = { id, name, original, bytes, sample: source?.sample ?? null, missing: !source, source, voice: E.parseInstrument(bytes, source?.sample) };
    }
    return patches;
  }

  // A song that is open. `draft` holds its changes, `extras` the names of
  // instruments that wait to be used, and `pinned` the ones from this page.
  const makeEntry = values => ({ file: null, name: '', path: '', ...values, extras: new Set(), pinned: new Map() });
  const pageTitle = document.title;
  const demoEntry = makeEntry({ name: 'Power Light.smus', path: 'Demo/Power Light.smus', base: sonixDemo().song, title: 'Power Light' });
  for (const [name, source] of Object.entries(sonixDemo().instruments)) demoEntry.pinned.set(name, { ...source, id: `demo:${name}` });

  let request = 0, serial = 0;
  async function openSong(entry, keepsPlace = false) {
    const id = ++request;
    entry.extras ??= new Set();
    entry.pinned ??= new Map();
    try {
      const bytes = entry.draft?.bytes ?? entry.base ?? await read(entry), parsed = E.parseScore(bytes);
      if (!parsed) { if (id === request) say(`${entry.name} is not a Sonix song.`); return; }
      const sources = {};
      await Promise.all([...new Set([...parsed.names.filter(n => n !== null), ...entry.extras])].map(async name => {
        sources[name] = entry.pinned.get(name) ?? await loadInstrument(name, folderOf(entry.path));
      }));
      if (id === request) show(entry, bytes, parsed, prepare(sources, 'new'), keepsPlace);
    } catch (error) {
      if (id === request) say(`${entry.name} could not be opened. ${error.message}`);
    }
  }

  /** Puts together all that the page shows about a song. */
  function build(entry, bytes, parsed, patches) {
    const layout = E.layoutTracks(parsed), instruments = new Map(), used = new Map();
    layout.forEach((track, index) => {
      for (const { slot } of track.changes) used.set(slot, used.get(slot) || index < 4);
    });
    const add = (key, number, name) => {
      const patch = patches[name];
      instruments.set(key, { number, name, patch, missing: !patch || patch.missing, isUsed: used.has(key), amiga: used.get(key) ?? true });
    };
    parsed.names.forEach((name, slot) => { if (name !== null) add(slot, slot, name); });
    const names = new Set(parsed.names.filter(n => n !== null).map(n => n.toLowerCase()));
    for (const name of entry.extras) if (!names.has(name.toLowerCase())) add(`extra:${name}`, '+', name);
    const voices = Object.fromEntries(Object.entries(patches).map(([name, patch]) => [name, patch.voice]));
    const header = new SongFile(bytes).chunks.find(c => c.id === 'SHDR')?.data;
    return {
      id: ++serial, entry, bytes, score: parsed, patches, voices, tracks: layout, instruments,
      ticks: Math.max(1, ...layout.map(t => t.ticks)), clock: E.makeClock(parsed.tempo),
      tempo: header?.length > 1 ? Math.round((header[0] << 8 | header[1]) / 128) : 120,
    };
  }

  function show(entry, bytes, parsed, patches, keepsPlace = false) {
    pause();
    closeEditor();
    if (!entry.draft && !E.layoutTracks(parsed).some(t => t.ticks)) { say(`${entry.name} has no notes.`); return; }
    const isNew = state.song?.entry !== entry;
    state.song = build(entry, bytes, parsed, patches);
    state.stamp = state.scrub = null;
    if (!keepsPlace) {
      state.tick = 0;
      state.mute.fill(false);
      state.solo.fill(false);
    }
    state.tick = Math.min(state.tick, state.song.ticks - 1);
    const list = [...new Set([...state.song.instruments.values()].filter(i => i.missing && i.amiga && i.isUsed).map(i => i.name))];
    if (list.length) {
      const many = list.length > 1, alone = !files.instr.length;
      say(`${many ? `${list.length} instruments are` : 'One instrument is'} missing: ${list.join(', ')}. ${many ? 'Plain tones play' : 'A plain tone plays'} instead. `
        + (alone ? 'A web page can read only what you choose, so it needs the Instruments folder too.' : 'You can choose another folder that has them.'), 'instruments');
    } else say('');
    if (isNew) score.clefs = {};
    present(isNew);
    if (keepsPlace) score.reveal(state.tick); else $('score').scrollLeft = 0;
    if (audio.node) sendSong();
  }

  /** Shows the open song, after it was opened or changed. */
  function present(isNew) {
    const { song } = state;
    const title = song.entry.isNew ? song.score.title || 'Untitled' : song.entry.title ?? song.entry.name.replace(/\.smus$/i, '');
    if (song.entry.isNew && song.entry.name !== `${title}.smus`) { song.entry.name = `${title}.smus`; sortSongs(); }
    $('title').textContent = title + (isUnsaved(song.entry) ? ' (changed)' : '');
    // The demo opens by itself, so it leaves the name of the page alone.
    document.title = song.entry === demoEntry ? pageTitle : `${title} – Open Sonix`;
    $('midi-option').hidden = !song.tracks.slice(4).some(t => t.notes.some(n => n.key !== null));
    score.setSong(song);
    $('position').max = song.ticks - 1;
    $('bars').textContent = `of ${lastBar()}`;
    $('bar').max = lastBar();
    showTempo();
    showLanes();
    showInstruments();
    showLibrary();
    writing.songChanged(isNew);
    changed();
  }

  const lastBar = () => Math.max(1, Math.ceil(state.song.ticks / score.barTicks));

  // ---- Changes to the song -------------------------------------------------

  /** Shows and plays other bytes for the same song. */
  function replace(bytes) {
    const { entry, patches } = state.song, tick = position(), wasPlaying = state.playing;
    state.song = build(entry, bytes, E.parseScore(bytes), patches);
    state.tick = Math.min(tick, state.song.ticks - 1);
    state.stamp = null;
    if (audio.node) { sendSong(true); if (wasPlaying) send({ playing: true }); }
    present(false);
  }

  /** Runs one change on the song file. Returns false if it was refused. */
  function commit(edit) {
    const { entry, bytes: before } = state.song, file = new SongFile(before);
    if (edit(file) === false) {
      say('That does not fit there. Try another length, or let later notes move.');
      return false;
    }
    const bytes = file.bytes();
    entry.draft ??= { bytes: before, saved: before, past: [], future: [] };
    const { draft } = entry;
    if (bytes.length === before.length && bytes.every((b, i) => b === before[i])) return true;
    draft.past.push(before);
    if (draft.past.length > 300) draft.past.shift();
    draft.future = [];
    draft.bytes = bytes;
    if (!$('message').dataset.asks) say('');
    replace(bytes);
    return true;
  }

  function travel(from, to) {
    const draft = state.song?.entry.draft;
    if (!draft?.[from].length) return;
    draft[to].push(draft.bytes);
    draft.bytes = draft[from].pop();
    writing.selection = null;
    replace(draft.bytes);
  }

  function newSong() {
    const taken = new Set(files.smus.map(f => f.name.toLowerCase()));
    let title = 'Untitled';
    for (let i = 2; taken.has(`${title}.smus`.toLowerCase()); i++) title = `Untitled ${i}`;
    const base = SongFile.blank({ title }), entry = makeEntry({ name: `${title}.smus`, path: `New songs/${title}.smus`, base, isNew: true });
    entry.draft = { bytes: base, saved: base, past: [], future: [] };
    entry.pinned.set('Lead', { ...sonixDemo().instruments.Lead, id: 'demo:Lead' });
    entry.extras.add('Lead');
    files.smus.push(entry);
    sortSongs();
    openSong(entry).then(() => {
      if (state.song.entry !== entry) return;
      if (!writing.isOn) $('edit').click();
      writing.pen.instrument = 'Lead';
      writing.show();
      $('score').scrollIntoView({ block: 'nearest' });
    });
  }

  /** Instruments that a song needs but that are not in a file yet. */
  const unsavedPatches = () => [...new Set([...state.song.instruments.values()].filter(i => i.isUsed && i.amiga && i.patch).map(i => i.patch))]
    .filter(({ id, source }) => (source && !source.isSaved && /^(made|demo):/.test(id)) || edits.get(id)?.saved === false);

  async function saveSong() {
    const { entry, bytes, score: { title } } = state.song;
    const stem = entry.isNew ? title || 'Untitled' : entry.name.replace(/\.smus$/i, '');
    const name = await saveFile(bytes, `${stem.replace(/[/\\:]/g, '-')}.smus`);
    if (!name) return;
    entry.draft ??= { bytes, saved: bytes, past: [], future: [] };
    entry.draft.saved = bytes;
    present(false);
    const needed = unsavedPatches();
    const where = name.isDownload ? `${name.text} went to your downloads.` : `${name.text} is saved.`;
    if (needed.length) {
      say(`${where} It also needs ${needed.length === 1 ? 'an instrument that is' : 'instruments that are'} not in a file yet: ${needed.map(p => p.name).join(', ')}. Keep them in an Instruments folder beside your songs.`, 'save');
    } else say(where);
  }

  // ---- Page ----------------------------------------------------------------

  /** `asks` offers a button: "instruments" to choose a folder, "save" to write new instruments. */
  function say(text, asks = '') {
    $('message-text').textContent = text;
    $('message').hidden = !text;
    $('message').dataset.asks = asks;
    $('message-action').hidden = !asks;
    $('message-action').textContent = asks === 'save' ? 'Save instruments…' : 'Choose Instruments folder…';
  }

  function showTempo() {
    const system = $('system').value, { clock } = state.song;
    $('tempo').textContent = `${clock.beatsPerMinute(system).toFixed(1)} BPM`;
  }

  function showLibrary() {
    const wanted = $('search').value.trim().toLowerCase();
    $('library').hidden = files.smus.length < 2 && !files.smus.some(f => f.isNew);
    $('song-count').textContent = `(${files.smus.length})`;
    $('songs').replaceChildren(...files.smus.filter(f => f.path.toLowerCase().includes(wanted)).map(entry => {
      const item = document.createElement('li'), button = document.createElement('button');
      button.type = 'button';
      button.textContent = entry.name.replace(/\.smus$/i, '');
      const place = document.createElement('small');
      place.textContent = folderOf(entry.path) + (isUnsaved(entry) ? ' (changed)' : '');
      button.append(place);
      if (state.song?.entry === entry) button.setAttribute('aria-current', 'true');
      button.onclick = () => openSong(entry);
      item.append(button);
      return item;
    }));
  }

  let meters = [];
  function showLanes() {
    const ids = state.song.tracks.map((t, i) => i).filter(i => (writing.isOn && i < 4) || state.song.tracks[i].notes.some(n => n.key !== null));
    tracks.setSong(state.song, ids);
    meters = [];
    $('lanes').replaceChildren(...ids.map(id => {
      const lane = document.createElement('div'), text = document.createElement('div');
      const name = document.createElement('b'), instrument = document.createElement('span'), meter = document.createElement('i');
      lane.className = 'lane';
      lane.style.setProperty('--color', TRACK_COLORS[id]);
      name.textContent = id < 4 ? `Track ${id + 1}` : `Track ${id + 1} (MIDI)`;
      text.append(name, instrument, meter);
      lane.append(text);
      if (id < 4) {
        for (const [kind, label] of [['mute', 'Mute'], ['solo', 'Solo']]) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = label[0];
          button.title = `${label} track ${id + 1}`;
          button.setAttribute('aria-label', button.title);
          button.setAttribute('aria-pressed', String(state[kind][id]));
          button.onclick = () => {
            state[kind][id] = !state[kind][id];
            button.setAttribute('aria-pressed', String(state[kind][id]));
            send({ muted: muted().slice(0, 4) });
            changed();
          };
          lane.append(button);
        }
      } else {
        instrument.textContent = 'Not played';
      }
      meters.push({ id, instrument, meter });
      return lane;
    }));
  }

  function wavePath(voice) {
    // One stored cycle, or the outline of the start of a sample.
    const data = voice.type === 'synthesis' ? voice.wave : voice.memory.subarray(voice.type === 'sampled' ? 0x3E : 0);
    const count = 56, size = data.length / count;
    return Array.from({ length: count }, (_, i) => `${i ? 'L' : 'M'}${i} ${(15 - data[Math.floor(i * size)] / 128 * 14).toFixed(1)}`).join('');
  }

  const KINDS = { synthesis: 'Synthesis', sampled: 'Sampled sound', '8svx': 'IFF sample' };
  const sampleSize = voice => (voice.type === 'synthesis' ? '' : `${E.sampleBytes(voice).toLocaleString('en')} bytes`);
  let cards = [];

  function showInstruments() {
    cards = [...state.song.instruments.values()].map(({ number, name, patch, missing, amiga, isUsed }) => {
      const item = document.createElement('li'), button = document.createElement('button'), text = document.createElement('span');
      const index = document.createElement('span'), title = document.createElement('b'), kind = document.createElement('small');
      const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
      button.type = 'button';
      index.className = 'index';
      index.textContent = number;
      title.textContent = title.title = name;
      text.append(title, kind);
      button.append(index, text);
      item.append(button);
      if (patch && amiga) {
        svg.setAttribute('viewBox', '0 0 56 30');
        svg.setAttribute('aria-hidden', 'true');
        svg.append(path);
        button.append(svg);
        button.onclick = () => (editing === patch ? closeEditor() : openEditor(patch));
      } else {
        button.disabled = true;
      }
      return { item, button, kind, path, patch: amiga ? patch : null, missing, isUsed };
    });
    $('instruments').replaceChildren(...cards.map(c => c.item));
    updateCards();
  }

  function updateCards() {
    for (const { item, button, kind, path, patch, missing, isUsed } of cards) {
      if (!patch) { kind.textContent = 'MIDI'; continue; }
      const isEdited = edits.has(patch.id);
      kind.textContent = (missing ? (isEdited ? 'Yours' : 'Not found') : patch.voice.type === 'synthesis' ? KINDS.synthesis : `Sample, ${sampleSize(patch.voice)}`) + (isEdited ? ', edited' : '') + (isUsed ? '' : ', not used');
      kind.title = kind.textContent;
      item.className = missing && !isEdited ? 'missing' : '';
      button.setAttribute('aria-pressed', String(editing === patch));
      path.setAttribute('d', wavePath(patch.voice));
    }
  }

  // ---- Instrument editor ---------------------------------------------------

  let editing = null, sending = false;

  /** Hears a note for a moment, for the score editor. */
  let sounding = 0;
  async function hearNote(name, key) {
    const voice = state.song.voices[name];
    if (!voice || !E.canPlay(voice, key)) return;
    try { await ready(); } catch { return; }                          // Play reports this.
    send({ note: { key, name }, options: options() });
    clearTimeout(sounding);
    sounding = setTimeout(() => send({ note: { key: null } }), 260);
  }

  /** Makes an instrument ready for the open song. */
  function addPatch(name, source) {
    const { song } = state, patch = prepare({ [name]: source }, 'new')[name];
    song.patches[name] = patch;
    song.voices[name] = patch.voice;
    song.entry.extras.add(name);
    send({ instrument: { name, voice: patch.voice } });
    state.song = { ...build(song.entry, song.bytes, song.score, song.patches), id: song.id };
    score.song = state.song;
    showLanes();
    showInstruments();
    return patch;
  }

  const inSong = name => Object.keys(state.song.patches).find(n => n.toLowerCase() === name.toLowerCase());

  function instrumentGroups() {
    const { song } = state, demo = sonixDemo().instruments, seen = new Set(), library = [];
    for (const { name, file } of files.instr) {
      const short = name.replace(/\.instr$/i, ''), key = short.toLowerCase();
      if (seen.has(key) || inSong(short) || short.length > 25 || !file.size) continue;
      seen.add(key);
      library.push({ name: short });
    }
    library.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return [
      { label: 'In this song', kind: 'song', items: [...song.instruments.values()].filter(i => i.amiga).map(({ name, number }) => ({ name, text: `${number} ${name}` })) },
      { label: 'Made here', kind: 'any', items: [...made.values()].filter(m => !inSong(m.name)).map(({ name }) => ({ name })) },
      { label: 'Your Instruments folder', kind: 'any', items: library },
      { label: 'From the demo song', kind: 'demo', items: Object.keys(demo).filter(n => !inSong(n) && !seen.has(n.toLowerCase())).map(name => ({ name })) },
    ];
  }

  /** Loads an instrument for writing. Returns its name in the song, or null. */
  async function chooseInstrument(value) {
    const at = value.indexOf(':'), kind = value.slice(0, at), name = value.slice(at + 1), present = name && inSong(name);
    if (present) return present;
    if (!name) return null;
    const { song } = state;
    let source = null;
    if (kind === 'demo') source = { ...sonixDemo().instruments[name], id: `demo:${name}` };
    else {
      try { source = await loadInstrument(name, folderOf(song.entry.path)); } catch { /* Reported below. */ }
    }
    if (state.song.entry !== song.entry) return null;
    if (!source) { say(`${name} could not be read. A sampled instrument also needs its .ss file.`); return null; }
    if (kind === 'demo') song.entry.pinned.set(name, source);
    addPatch(name, source);
    return name;
  }

  function createInstrument(name, from) {
    const patch = state.song.patches[from], isSampled = patch?.voice.type === 'sampled';
    const bytes = patch ? patch.bytes.slice() : InstrumentFile.plain();
    if (!isSampled) InstrumentFile.rename(bytes, name);
    const source = { id: `made:${name}`, name, bytes, sample: patch?.sample ?? null, isSaved: false };
    made.set(name.toLowerCase(), source);
    const added = addPatch(name, source);
    writing.pen.instrument = name;
    writing.show();
    openEditor(added);
  }

  const editor = new InstrumentEditor($('editor'), E, {
    timing() {
      const { clock } = state.song, system = $('system').value;
      return { timebase: clock.timebase, secondsPerUpdate: clock.secondsPerTick(system) / clock.updatesPerTick };
    },
    changed(bytes) {
      edits.set(editing.id, { name: editing.name, bytes: bytes.slice(), saved: false });
      return hear(editing);
    },
    async note(key) {
      if (key === null) { send({ note: { key } }); return; }
      const { name } = editing;
      try {
        await ready();
      } catch (error) { say(`This browser could not start the audio player. ${error.message}`); return; }
      if (editor.held === key) send({ note: { key, name }, options: options() });
    },
    revert() {
      edits.delete(editing.id);
      editing.bytes.set(editing.original);
      hear(editing);
      openEditor(editing);
    },
    save: () => saveInstrument(editing),
    close: closeEditor,
  });

  /** Uses the changed bytes at once, at most one time for each frame. */
  function hear(patch) {
    patch.voice = E.parseInstrument(patch.bytes, patch.sample);
    state.song.voices[patch.name] = patch.voice;
    if (!sending) {
      sending = true;
      requestAnimationFrame(() => {
        sending = false;
        if (state.song.voices[patch.name] === patch.voice) send({ instrument: { name: patch.name, voice: patch.voice } });
        updateCards();
      });
    }
    return patch.voice;
  }

  function openEditor(patch) {
    editing = patch;
    editor.open({
      name: patch.name, kind: [KINDS[patch.voice.type], sampleSize(patch.voice)].filter(Boolean).join(', '), voice: patch.voice, bytes: patch.bytes, isEdited: edits.has(patch.id),
      note: patch.missing ? 'This instrument was not found. You can choose its folder, or make a replacement here from a plain tone.' : '',
    });
    updateCards();
    $('editor').scrollIntoView({ block: 'nearest' });
  }

  function closeEditor() {
    editor.close();
    editing = null;
    updateCards();
  }

  // Browsers refuse these windows to a page inside another site, such as itch.io.
  const canPick = picker => picker in window && window.top === window;

  /** Returns { text, isDownload }, or null if nothing was written. */
  async function saveFile(bytes, filename) {
    if (canPick('showSaveFilePicker')) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: filename });
        await writeTo(handle, bytes);
        return { text: handle.name, isDownload: false };
      } catch (error) {
        if (error.name !== 'AbortError') say(`${filename} could not be saved. ${error.message}`);
        return null;
      }
    }
    download(bytes, filename);
    return { text: filename, isDownload: true };
  }

  async function writeTo(handle, bytes) {
    const stream = await handle.createWritable();
    await stream.write(bytes);
    await stream.close();
  }

  function download(bytes, filename) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }

  /** The files of an instrument. New ones bring their recording along. */
  function instrumentFiles(patch) {
    const list = [[`${patch.name.replace(/[/\\:]/g, '-')}.instr`, patch.bytes.slice()]], reference = E.sampleReference(patch.bytes);
    if (reference && /^(made|demo):/.test(patch.id)) list.push([`${reference.replace(/\.ss$/i, '')}.ss`, patch.sample]);
    return list;
  }

  function markSaved(patch, bytes) {
    const edit = edits.get(patch.id);
    if (edit && edit.bytes.every((b, i) => b === bytes[i])) edit.saved = true;
    if (patch.source) patch.source.isSaved = true;
  }

  async function saveInstrument(patch) {
    const [[filename, bytes], recording] = instrumentFiles(patch);
    if (recording) { await saveInstruments([patch]); return; }
    const name = await saveFile(bytes, filename);
    if (!name) return;
    markSaved(patch, bytes);
    say(name.isDownload ? `${name.text} went to your downloads. Move it to your Instruments folder to use it later.` : `${name.text} is saved.`);
  }

  /** Writes several instruments to one folder, or to the downloads. */
  async function saveInstruments(patches) {
    const all = new Map(patches.flatMap(instrumentFiles)), saved = patches.map(p => [p, p.bytes.slice()]);
    const list = [...all.keys()].join(', ');
    if (canPick('showDirectoryPicker')) {
      try {
        const folder = await window.showDirectoryPicker({ mode: 'readwrite' }), names = new Set();
        for await (const name of folder.keys()) names.add(name.toLowerCase());
        const old = [...all.keys()].filter(n => names.has(n.toLowerCase()));
        if (old.length && !confirm(`Replace ${old.join(', ')} in ${folder.name}?`)) return;
        for (const [name, bytes] of all) await writeTo(await folder.getFileHandle(name, { create: true }), bytes);
        say(`Saved in ${folder.name}: ${list}.`);
      } catch (error) {
        if (error.name !== 'AbortError') say(`The instruments could not be saved. ${error.message}`);
        return;
      }
    } else {
      for (const [name, bytes] of all) download(bytes, name);
      say(`These went to your downloads: ${list}. Move them to your Instruments folder to use them later.`);
    }
    for (const [patch, bytes] of saved) markSaved(patch, bytes);
  }

  window.addEventListener('beforeunload', event => {
    if ([...edits.values()].some(e => !e.saved) || [...made.values()].some(m => !m.isSaved) || [demoEntry, ...files.smus].some(isUnsaved)) event.preventDefault();
  });

  // ---- Score editor --------------------------------------------------------

  const writing = new ScoreEditor(score, $('score-tools'), {
    song: () => state.song, commit, say, seek, changed, hear: hearNote,
    instruments: instrumentGroups, choose: chooseInstrument,
    history: () => { const d = state.song.entry.draft; return { canUndo: !!d?.past.length, canRedo: !!d?.future.length }; },
    undo: () => travel('past', 'future'), redo: () => travel('future', 'past'), save: saveSong,
  });

  const clockText = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

  let scheduled = false;
  function changed() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(frame);
  }

  function frame() {
    scheduled = false;
    const { song } = state;
    if (!song) return;
    const now = position();
    if (state.playing) state.tick = now;
    if (state.playing && $('follow').checked) score.reveal(now);
    const isScoreOpen = $('score').clientWidth > 0;
    if (isScoreOpen) score.draw(now, state.playing);
    if ($('track-canvas').parentElement.clientWidth) tracks.draw(now, isScoreOpen ? score.window : null, muted());
    const second = song.clock.secondsPerTick($('system').value);
    const bar = Math.floor(now / score.barTicks) + 1;
    $('time').textContent = clockText(now * second);
    $('length').textContent = clockText(song.ticks * second);
    if (state.scrub !== null || document.activeElement !== $('position') || state.playing) $('position').value = now;
    $('position').setAttribute('aria-valuetext', `Bar ${bar}, ${clockText(now * second)}`);
    if (document.activeElement !== $('bar')) $('bar').value = bar;
    for (const { id, instrument, meter } of meters) {
      if (id > 3) continue;
      const changes = song.tracks[id].changes, at = firstAfter(changes, now, c => c.tick) - 1;
      const text = at < 0 ? 'No instrument yet' : song.instruments.get(changes[at].slot).name;
      if (instrument.textContent !== text) instrument.textContent = text;
      if (!state.playing) state.levels[id] = 0;
      meter.style.transform = `scaleX(${Math.min(1, state.levels[id] * 2)})`;
    }
    if (state.playing) changed();
  }

  const inView = tick => tick >= score.window[0] && tick <= score.window[1];

  $('play').onclick = () => (state.playing ? pause() : play());
  $('rewind').onclick = () => { seek(0); $('score').scrollLeft = 0; };
  $('stop').onclick = stop;
  $('back').onclick = () => {
    // Early in a bar, go to the one before.
    const { barTicks } = score, now = position(), start = Math.floor(now / barTicks) * barTicks;
    seek(now - start < (state.playing ? 4 : 0.5) ? start - barTicks : start);
  };
  $('forward').onclick = () => seek((Math.floor(position() / score.barTicks) + 1) * score.barTicks);
  $('position').oninput = () => scrub(Number($('position').value), false);
  $('position').onchange = () => scrub(Number($('position').value), true);
  $('position').onkeydown = event => {
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key] * score.beatTicks || { PageDown: -1, PageUp: 1 }[event.key] * score.barTicks;
    if (!by) return;
    event.preventDefault();
    scrub(position() + by, true);
    $('position').value = state.tick;
  };
  $('bar').onchange = () => { if ($('bar').value) seek((Math.max(1, Math.min(lastBar(), Math.floor(Number($('bar').value)))) - 1) * score.barTicks); };
  $('new-song').onclick = newSong;
  $('open-demo').onclick = () => openSong(demoEntry);
  $('edit').onclick = () => {
    const isOn = !writing.isOn;
    $('edit').setAttribute('aria-pressed', String(isOn));
    $('edit').textContent = isOn ? 'Finish editing' : 'Edit score';
    writing.turn(isOn);
    if (state.song) showLanes();
  };

  // ---- Sizes of the sections ----

  const layout = { score: 1, tracks: 46, closed: [] };
  try { Object.assign(layout, JSON.parse(localStorage.getItem('sonix-layout'))); } catch { /* Not kept in this browser. */ }
  const SCALES = [0.5, 0.65, 0.8, 1, 1.25, 1.5, 2], HEIGHTS = [18, 26, 36, 46, 64, 90, 130];
  const nearest = (list, value) => list.reduce((best, v, i) => (Math.abs(v - value) < Math.abs(list[best] - value) ? i : best), 0);
  function applyLayout() {
    const tick = score.song ? score.window[0] : 0, s = nearest(SCALES, layout.score), t = nearest(HEIGHTS, layout.tracks);
    score.scale = SCALES[s];
    if (score.song) { score.layout(); $('score').scrollLeft = tick * ScoreView.TICK * score.scale; }
    tracks.lane = HEIGHTS[t];
    $('track-content').style.setProperty('--lane', `${HEIGHTS[t]}px`);
    $('track-content').classList.toggle('low', HEIGHTS[t] < 40);
    $('score-smaller').disabled = s === 0;
    $('score-larger').disabled = s === SCALES.length - 1;
    $('tracks-smaller').disabled = t === 0;
    $('tracks-larger').disabled = t === HEIGHTS.length - 1;
    for (const fold of document.querySelectorAll('.fold')) {
      const id = fold.getAttribute('aria-controls'), isOpen = !layout.closed.includes(id);
      fold.setAttribute('aria-expanded', String(isOpen));
      $(id).hidden = !isOpen;
      fold.closest('section').classList.toggle('closed', !isOpen);
    }
    try { localStorage.setItem('sonix-layout', JSON.stringify(layout)); } catch { /* Not kept in this browser. */ }
    changed();
  }
  const size = (key, list, by) => () => { layout[key] = list[Math.max(0, Math.min(list.length - 1, nearest(list, layout[key]) + by))]; applyLayout(); };
  $('score-smaller').onclick = size('score', SCALES, -1);
  $('score-larger').onclick = size('score', SCALES, 1);
  $('tracks-smaller').onclick = size('tracks', HEIGHTS, -1);
  $('tracks-larger').onclick = size('tracks', HEIGHTS, 1);
  for (const fold of document.querySelectorAll('.fold')) {
    fold.onclick = () => {
      const id = fold.getAttribute('aria-controls');
      layout.closed = layout.closed.includes(id) ? layout.closed.filter(c => c !== id) : [...layout.closed, id];
      applyLayout();
    };
  }

  // ---- New instrument ----

  $('new-instrument').onclick = () => {
    if (!state.song) return;
    const copies = Object.values(state.song.patches).filter(p => !p.missing && p.voice.type !== '8svx');
    $('create-from').replaceChildren(new Option('A plain tone', ''), ...copies.map(p => new Option(`A copy of ${p.name}`, p.name)));
    $('create').hidden = false;
    $('create-name').value = '';
    $('create-name').setCustomValidity('');
    $('create-name').focus();
  };
  $('create-cancel').onclick = () => { $('create').hidden = true; };
  $('create-name').oninput = () => $('create-name').setCustomValidity('');
  $('create').onsubmit = event => {
    event.preventDefault();
    const input = $('create-name'), name = input.value.trim(), key = name.toLowerCase();
    const isTaken = inSong(name) || made.has(key) || files.instr.some(f => stem(f.name) === key);
    const problem = !/^[ -~\u00a1-\u00ff]+$/.test(name) || /[/\\:]/.test(name) ? 'Use plain letters and numbers, without / or :'
      : isTaken ? 'There is already an instrument with this name.' : '';
    input.setCustomValidity(problem);
    if (problem) { input.reportValidity(); return; }
    $('create').hidden = true;
    createInstrument(name, $('create-from').value);
  };
  $('open-folder').onclick = () => $('folder').click();
  $('open-files').onclick = () => $('files').click();
  $('open-instruments').onclick = () => $('instrument-folder').click();
  $('message-action').onclick = () => ($('message').dataset.asks === 'save' ? saveInstruments(unsavedPatches()) : $('instrument-folder').click());
  for (const id of ['folder', 'files', 'instrument-folder']) {
    $(id).onchange = event => {
      addFiles([...event.target.files].map(file => ({ file, path: file.webkitRelativePath || file.name })), id === 'instrument-folder');
      event.target.value = '';
    };
  }
  $('search').oninput = showLibrary;
  for (const id of ['filter', 'system', 'width']) {
    $(id).onchange = () => { send({ options: options() }); showTempo(); changed(); };
  }
  $('loop').onchange = () => send({ loop: $('loop').checked });
  $('volume').oninput = () => audio.gain?.gain.setTargetAtTime(Number($('volume').value), audio.context.currentTime, 0.02);
  $('staves').onchange = () => { score.together = $('staves').value === 'together'; score.layout(); changed(); };
  $('midi').onchange = () => { score.showMIDI = $('midi').checked; score.layout(); changed(); };
  $('follow').onchange = changed;
  // Moving the score by hand stops it from jumping back.
  const release = () => { if (state.playing) $('follow').checked = false; };
  $('score').addEventListener('wheel', event => { if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) release(); }, { passive: true });
  $('score').addEventListener('touchmove', release, { passive: true });
  $('score').addEventListener('scroll', changed);
  new ResizeObserver(changed).observe($('score'));

  document.addEventListener('keydown', event => {
    if (event.code !== 'Space' || event.target.closest('button, select, input:not([type=range])')) return;
    event.preventDefault();
    $('play').click();
  });

  // ---- Drag and drop -------------------------------------------------------

  async function walk(entry, out) {
    if (entry.isFile) {
      const file = await new Promise((done, fail) => entry.file(done, fail));
      out.push({ file, path: entry.fullPath.replace(/^\//, '') });
    } else {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((done, fail) => reader.readEntries(done, fail));
        if (!batch.length) break;
        for (const child of batch) await walk(child, out);
      }
    }
  }
  let depth = 0;
  const dropping = on => { $('drop').hidden = !on; };
  document.addEventListener('dragenter', event => { event.preventDefault(); depth++; dropping(true); });
  document.addEventListener('dragover', event => event.preventDefault());
  document.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; dropping(false); } });
  document.addEventListener('drop', async event => {
    event.preventDefault();
    depth = 0;
    dropping(false);
    const entries = [...event.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean), out = [];
    try {
      for (const entry of entries) await walk(entry, out);
      addFiles(out);
    } catch (error) { say(`The files could not be read. ${error.message}`); }
  });

  applyLayout();
  openSong(demoEntry);
})();
