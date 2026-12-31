// Run with: node --test test.cjs   (no songs or packages needed)
const test = require('node:test'), assert = require('node:assert/strict');
const F = require('./editor.js'), S = require('./song.js');
const E = require('./engine.js')(), demo = require('./demo.js')();

const load = () => {
  const instruments = {};
  for (const [name, { bytes, sample }] of Object.entries(demo.instruments)) instruments[name] = E.parseInstrument(bytes, sample);
  return { instruments, score: E.parseScore(demo.song) };
};
const song = track => {
  const word = v => [v >> 8, v & 255], long = v => [...word(v >>> 16), ...word(v & 65535)];
  const id = s => [...Buffer.from(s)];
  const body = [...id('SMUS'), ...id('SHDR'), ...long(4), ...word(120 * 128), 127, 1,
    ...id('INS1'), ...long(8), 0, 0, 0, 0, ...id('Bass'), ...id('TRAK'), ...long(track.length), ...track];
  return Uint8Array.from([...id('FORM'), ...long(body.length), ...body]);
};

test('the demo reads as four tracks of equal length', () => {
  const { score, instruments } = load(), tracks = E.layoutTracks(score);
  assert.equal(score.title, 'Power Light');
  assert.deepEqual(tracks.slice(0, 4).map(t => t.ticks), [512, 512, 512, 512]);
  assert.ok(Object.values(instruments).every(Boolean));
  assert.deepEqual(tracks[0].changes.map(c => score.names[c.slot]), ['Lead', 'Glass', 'Lead']);
});

test('the score follows the Sonix reading rules', () => {
  // Chord note, its last note, a tuplet, a dotted quarter, a rest.
  const score = E.parseScore(song([0x81, 0, 60, 0x82, 64, 2, 62, 0x12, 65, 10, 0x80, 3]));
  const [track] = E.layoutTracks(score);
  assert.deepEqual(track.notes.map(n => [n.tick, n.ticks, n.key]), [[0, 8, 64], [8, 12, 65], [20, 4, null]]);
});

test('a missing instrument leaves its change out', () => {
  const score = E.parseScore(song([0x81, 0, 60, 2]), () => false);
  assert.deepEqual(score.missing, ['Bass']);
  assert.equal(E.layoutTracks(score)[0].changes.length, 0);
});

test('a song plays to its end, and seeking lands on the same registers', () => {
  const { score, instruments } = load(), rate = 24000;
  const a = new E.Renderer(score, instruments, { sampleRate: rate }), b = new E.Renderer(score, instruments, { sampleRate: rate });
  const block = new Float32Array(512), other = new Float32Array(512);
  let peak = 0;
  while (a.position < 200) { a.render(block, other); for (const v of block) peak = Math.max(peak, Math.abs(v)); }
  assert.ok(peak > 0.05 && peak <= 1);
  b.seek(a.updates / a.player.clock.updatesPerTick);
  assert.deepEqual(b.channels.map(c => [c.period, c.volume, c.words]), a.channels.map(c => [c.period, c.volume, c.words]));
  for (let i = 0; i < 4000 && a.isPlaying; i++) a.render(block, other);
  assert.equal(a.isPlaying, false);
});

test('a muted track is silent', () => {
  const { score, instruments } = load(), r = new E.Renderer(score, instruments);
  r.muted = [true, true, true, true];
  const left = new Float32Array(4800), right = new Float32Array(4800);
  r.render(left, right);
  assert.ok(left.every(v => v === 0) && right.every(v => v === 0));
});

test('damaged files are refused or read as far as they go', () => {
  assert.equal(E.parseScore(new Uint8Array(0)), null);
  assert.equal(E.parseScore(Uint8Array.from(Buffer.from('not a song at all'))), null);
  assert.ok(E.parseScore(demo.song.subarray(0, 400)));
  assert.equal(E.parseInstrument(new Uint8Array(40)), null);
});

test('an edit changes only its own control', () => {
  const bytes = demo.instruments.Bass.bytes.slice();
  F.set(bytes, F.synthesis.sync, -1);
  F.set(bytes, F.synthesis.levels + 4, 200);
  F.set(bytes, F.synthesis.filterLFO, 77);
  const voice = E.parseInstrument(bytes), before = E.parseInstrument(demo.instruments.Bass.bytes);
  assert.deepEqual([voice.lfoSync, voice.levels[2], voice.filterLFO], [-1, 200, 77]);
  assert.equal(F.get(bytes, F.synthesis.sync), -1);
  assert.equal(bytes.filter((b, i) => b !== demo.instruments.Bass.bytes[i]).length, 4);
  assert.equal(voice.volume, before.volume);

  const { bytes: drum, sample } = demo.instruments.Snare, copy = drum.slice();
  F.set(copy, F.sampled.volume, 120); F.set(copy, F.sampled.rates + 6, 33); F.set(copy, F.sampled.vibratoSpeed, 9);
  const edited = E.parseInstrument(copy, sample);
  assert.deepEqual([edited.volume, edited.rates[3], edited.vibratoSpeed], [120, 33, 9]);
});

test('drawing changes the waveform directly and keeps the LFO middle points', () => {
  const bytes = demo.instruments.Bass.bytes.slice(), redraw = which => F.setPoints(bytes, which, F.shaped(F.points(bytes, which), 'Sine').map((v, i) => [i, v]));
  redraw('wave');
  F.setPoints(bytes, 'wave', [[0, 300], [127, -300]]);
  redraw('lfo');
  F.setPoints(bytes, 'lfo', [[127, 90]]);
  const { wave, lfo } = E.parseInstrument(bytes);
  assert.deepEqual([wave[0], wave[32], wave[127]], [127, 127, -128]);
  assert.equal(lfo[254], 90);
  for (let i = 0; i < 256; i += 2) assert.equal(lfo[i + 1], (lfo[i] + lfo[(i + 2) % 256]) >> 1);
  const same = bytes.slice();
  for (const which of ['wave', 'lfo']) F.setPoints(same, which, F.points(bytes, which).map((v, i) => [i, v]));
  assert.deepEqual(same, bytes);
  for (const n of [1, 5, 16]) assert.ok(F.withHarmonic(F.points(bytes, 'wave'), n, 0.5).every(v => Math.abs(v) <= 127.001));
});

test('the envelope curve ends at the release level', () => {
  const curve = E.envelopeCurve([255, 190, 170, 0], [235, 90, 60, 105], 32768);
  assert.equal(curve.levels[curve.settled], 170);
  assert.equal(curve.levels.at(-1), 0);
  assert.ok(curve.release > curve.settled);
});

test('a single note sounds, changes while held, and stops after its release', () => {
  const { instruments } = load(), a = new E.Audition(instruments.Glass, {}, { sampleRate: 24000 });
  const peak = seconds => {
    let top = 0;
    for (let i = 0; i < seconds * 24000 / 256; i++) { const l = new Float32Array(256), r = new Float32Array(256); a.mix(l, r); for (const v of l) top = Math.max(top, Math.abs(v)); }
    return top;
  };
  assert.equal(a.isActive, false);
  a.press(60);
  const loud = peak(0.5);
  assert.ok(loud > 0.05 && a.isActive);
  const quiet = demo.instruments.Glass.bytes.slice();
  F.set(quiet, F.synthesis.volume, 0); F.set(quiet, F.synthesis.volumeLFO, 0);
  a.instrument = E.parseInstrument(quiet);
  peak(0.1);
  assert.ok(peak(0.2) < loud / 10);
  a.instrument = instruments.Glass;
  a.release();
  peak(7);
  assert.equal(a.isActive, false);
});

test('keys outside the range of an instrument are refused', () => {
  const { instruments } = load();
  assert.deepEqual([35, 36, 107, 108].map(k => E.canPlay(instruments.Bass, k)), [false, true, true, false]);
  assert.deepEqual([47, 48, 83, 84].map(k => E.canPlay(instruments.Kick, k)), [false, true, true, false]);
});

// ---- Song files ----

const notes = (bytes, track = 0) => E.layoutTracks(E.parseScore(bytes))[track].notes.map(n => [n.tick, n.ticks, n.key]);
const edited = (bytes, edit) => { const file = new S(bytes); assert.notEqual(edit(file), false); return file.bytes(); };
const row = (...lengths) => edited(S.blank(), f => f.insert(0, 0, lengths.map((n, i) => S.item(60 + i, n, f.slot('Lead')))));

test('a song file that is not changed stays the same', () => {
  assert.deepEqual(new S(demo.song).bytes(), demo.song);
  // A changed track keeps all that was not touched.
  const bytes = edited(demo.song, f => f.tracks.forEach(t => { t.changed = true; }));
  const sounds = b => E.layoutTracks(E.parseScore(b)).map(t => t.notes.map(n => [n.tick, n.ticks, n.key, n.key === null ? 0 : n.slot]));
  assert.deepEqual(sounds(bytes), sounds(demo.song));
});

test('a new song has four empty tracks and takes notes, with their instrument', () => {
  const blank = E.parseScore(S.blank({ title: 'Mine', tempo: 90 }));
  assert.deepEqual([blank.title, blank.meter, blank.key, blank.tracks.filter(t => t.state).length], ['Mine', [4, 4], 0, 4]);
  const bytes = edited(S.blank(), f => f.insert(2, 32, [S.item(64, 8, f.slot('Bass')), S.item(65, 12, f.slot('Lead'))]));
  assert.deepEqual(notes(bytes, 2), [[0, 32, null], [32, 8, 64], [40, 12, 65]]);
  const score = E.parseScore(bytes), [, , track] = E.layoutTracks(score);
  assert.deepEqual(track.changes.map(c => [c.tick, score.names[c.slot]]), [[32, 'Bass'], [40, 'Lead']]);
  assert.deepEqual([score.meter, score.key], [[4, 4], 0]);
});

test('writing moves later notes, or covers them', () => {
  const start = row(8, 8, 8);
  assert.deepEqual(notes(edited(start, f => f.insert(0, 8, [S.item(70, 4, 1)]))), [[0, 8, 60], [8, 4, 70], [12, 8, 61], [20, 8, 62]]);
  assert.deepEqual(notes(edited(start, f => f.overwrite(0, 12, [S.item(70, 8, 1)]))), [[0, 8, 60], [8, 4, 61], [12, 8, 70], [20, 4, null]]);
  assert.equal(new S(start).overwrite(0, 1, [S.item(70, 8, 1)]), false);   // No rest is that short.
  assert.equal(new S(start).insert(0, 4, [S.item(70, 8, 1)]), false);
});

test('deleting, clearing, resizing and copying keep the time right', () => {
  const start = row(8, 8, 8);
  assert.deepEqual(notes(edited(start, f => f.remove(0, 8, 16))), [[0, 8, 60], [8, 8, 62]]);
  assert.deepEqual(notes(edited(start, f => f.clear(0, 8, 16))), [[0, 8, 60], [8, 8, null], [16, 8, 62]]);
  assert.deepEqual(notes(edited(start, f => f.resize(0, 0, 12, true))), [[0, 12, 60], [12, 8, 61], [20, 8, 62]]);
  assert.deepEqual(notes(edited(start, f => f.resize(0, 0, 12, false))), [[0, 12, 60], [12, 4, null], [16, 8, 62]]);
  assert.deepEqual(notes(edited(start, f => f.resize(0, 8, 2, false))), [[0, 8, 60], [8, 2, 61], [10, 6, null], [16, 8, 62]]);
  assert.deepEqual(new S(start).copy(0, 4, 32).map(i => [i.pitch, i.ticks]), [[null, 4], [61, 8], [62, 8], [null, 8]]);
  assert.equal(S.total(new S(start).copy(3, 0, 64)), 64);
  for (const n of [2, 3, 4, 5, 6, 7, 9, 11, 13, 25, 33, 49, 97, 1001]) assert.equal(S.total(S.rests(n)), n);
  assert.equal(S.rests(1), null);
});

test('signatures and volume survive when the first note goes', () => {
  const words = [0x82, 18, 0x83, 2, 0x84, 100, 0x81, 0, 60, 2, 62, 2], bytes = edited(song(words), f => f.remove(0, 0, 8));
  const score = E.parseScore(bytes);
  assert.deepEqual([score.meter, score.key, score.tracks[0].gain], [[3, 4], 2, 200]);
  const empty = E.parseScore(edited(bytes, f => f.remove(0, 0, 8)));
  assert.deepEqual([empty.meter, empty.key, empty.tracks[0].gain], [[3, 4], 2, 200]);
  const again = E.parseScore(edited(bytes, f => f.overwrite(0, 0, [S.item(50, 4, 1)])));
  assert.deepEqual([again.meter, again.key, again.tracks[0].gain], [[3, 4], 2, 200]);
});

test('song settings are written where the reader finds them', () => {
  for (const source of [demo.song, song([60, 2]), S.blank()]) {
    const score = E.parseScore(edited(source, f => { f.title = 'Odd'; f.tempo = 96; f.meter = [6, 8]; f.key = -3; }));
    assert.deepEqual([score.title, score.meter, score.key], ['Odd', [6, 8], -3]);
    assert.ok(Math.abs(E.makeClock(score.tempo).beatsPerMinute('ntsc') - 96) < 3);
  }
});

test('an unused track is turned on, and a full song takes no more instruments', () => {
  const bytes = edited(song([0x81, 0, 60, 2]), f => f.insert(3, 0, [S.item(60, 8, f.slot('bass'))]));
  const score = E.parseScore(bytes);
  assert.equal(score.names.filter(n => n !== null).length, 1);         // The case of a name does not matter.
  assert.ok(score.tracks[3].state && notes(bytes, 3).length === 1);
  const file = new S(S.blank());
  for (let i = 1; i < 64; i++) assert.equal(file.slot(`I${i}`), i);
  assert.equal(file.slot('One more'), 0);
});

test('a new instrument can be played', () => {
  const bytes = F.plain();
  F.rename(bytes, 'My sound');
  const voice = E.parseInstrument(bytes);
  assert.equal(voice.type, 'synthesis');
  const a = new E.Audition(voice, {}, { sampleRate: 24000 }), l = new Float32Array(4800);
  a.press(60);
  a.mix(l, new Float32Array(4800));
  assert.ok(l.some(v => Math.abs(v) > 0.05));
});

test('an oversized instrument entry does not hide the tracks', () => {
  const long = v => [0, 0, v >> 8, v & 255], id = s => [...Buffer.from(s)];
  const entry = [0, 0, 0, 0, ...id('piano'), 0, ...id('icpiano'), ...Array(19).fill(0)];
  const body = [...id('SMUS'), ...id('SHDR'), ...long(4), 38, 22, 127, 1, ...id('INS1'), ...long(entry.length), ...entry, ...id('TRAK'), ...long(4), 0x81, 0, 60, 2];
  const bytes = Uint8Array.from([...id('FORM'), ...long(body.length), ...body]), score = E.parseScore(bytes);
  assert.equal(entry.length, 36);
  assert.equal(score.names[1], 'piano');
  assert.deepEqual(notes(bytes), [[0, 8, 60]]);
});

test('the size of a sample leaves out the file header', () => {
  const { instruments } = load();
  assert.equal(E.sampleBytes(instruments.Lead), 0);
  assert.equal(E.sampleBytes(instruments.Kick), demo.instruments.Kick.sample.length - 62);
});
