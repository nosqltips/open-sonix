// Plays Sonix songs: the score, the three instrument types, the Amiga timer,
// the four Paula channels and the Amiga 500 output filters.
//
// Everything is inside one function, because the audio thread loads a copy of
// its source text. That lets the page run straight from a folder on disk.
function SonixEngine() {
  'use strict';

  const TRACKS = 8, CHANNELS = 4, SLOTS = 64, TICKS_PER_QUARTER = 8;
  const NOTE_TICKS = [32, 16, 8, 4, 2, 0, 0, 0, 48, 24, 12, 6, 3, 0, 0, 0];
  const COLOR_CLOCK = { ntsc: 3579545, pal: 3546895 };
  const SEMITONES = Array.from({ length: 12 }, (_, i) => Math.round(32768 * 2 ** (-i / 12)));
  const TOP_PERIOD = 0xD5C8;
  const int8 = v => (v << 24) >> 24;
  const int16 = v => (v << 16) >> 16;
  const text = bytes => {
    let s = '';
    for (const b of bytes) { if (!b) break; s += String.fromCharCode(b); }
    return s;
  };

  // ---- Clock ---------------------------------------------------------------

  const RATES = Array.from({ length: 128 }, (_, i) => Math.floor(65536 * 2 ** (-(i + 1) / 32)));

  /** The header stores the tempo in 1/128 beats per minute. */
  function tempoSetting(header) {
    if (header < 0xE11) return 0;
    const rate = Math.floor(0xE100000 / header);
    const index = RATES.findIndex(r => rate >= r);
    return index < 0 ? 255 : index * 2;
  }

  function makeClock(setting) {
    const rate = RATES[Math.min(Math.max(setting >> 1, 0), 127)];
    const updatesPerTick = rate >> 12;
    const timebase = Math.floor(rate * 32768 / (updatesPerTick * 4096));
    const clocksPerUpdate = (Math.floor(timebase * 0x2E9C / 32768) + 1) * 5;
    return {
      updatesPerTick, timebase, clocksPerUpdate,
      secondsPerTick: system => updatesPerTick * clocksPerUpdate / COLOR_CLOCK[system],
      beatsPerMinute: system => 60 * COLOR_CLOCK[system] / (updatesPerTick * clocksPerUpdate * TICKS_PER_QUARTER),
    };
  }

  // ---- Score ---------------------------------------------------------------

  /**
   * Reads a SMUS file the way Sonix does. Like the original it drops tuplets,
   * ties, and all but the last note of a chord.
   * `isAvailable(name)` tells whether an instrument could be loaded.
   */
  function parseScore(bytes, isAvailable = () => true) {
    let pos = 0;
    const end = Symbol('end');
    const byte = () => {
      if (pos >= bytes.length + (bytes.length & 1)) throw end;
      return pos < bytes.length ? bytes[pos++] : (pos++, 0);
    };
    const word = () => { pos += pos & 1; const h = byte(); return h << 8 | byte(); };
    const long = () => { const h = word(); return h << 16 | word(); };

    const score = {
      title: '', tempo: 128, master: 255, transpose: 128, tuning: 128, meter: null, key: null,
      names: new Array(SLOTS).fill(null), missing: [],
      tracks: Array.from({ length: TRACKS }, () => ({ state: 0, gain: 255, events: [] })),
    };
    if (bytes.length < 12 || long() !== 0x464F524D) return null;
    let remaining = long() - 4;
    if (long() !== 0x534D5553) return null;
    try {
      score.tracks[0].state = 1;
      let trackIndex = 0;
      while (remaining !== 0) {
        const kind = long(), length = long();
        remaining -= 8 + (((length - 1) >> 1) + 1) * 2;
        const next = pos + length + (length & 1);
        let left = length;
        if (kind === 0x53484452 && left >= 4) {                       // SHDR
          const tempo = word(), volume = byte(), count = byte();
          score.tempo = tempoSetting(tempo);
          score.master = volume < 128 ? volume * 2 : volume;
          for (let i = 0; i < Math.min(count, TRACKS); i++) score.tracks[i].state = 1;
          left -= 4;
        } else if (kind >= 0x534E5831 && kind < 0x534E583A) {          // SNX1...SNX9
          let offset = 0;
          for (; offset < Math.min(length, 168); offset += 2) {
            const value = word();
            if (offset === 0) score.transpose = value;
            else if (offset === 2) score.tuning = value;
            else if (offset >= 8 && offset < 40) {
              const track = score.tracks[(offset - 8) >> 2];
              track.state = offset & 2 ? (track.state & ~0xFFFF) | value : (value << 16) | (track.state & 0xFFFF);
            }
          }
          left -= offset;
        } else if (kind === 0x4E414D45) {                             // NAME
          score.title = text(bytes.subarray(pos, pos + length));
        } else if (kind === 0x494E5331 && left >= 5) {                // INS1
          const slot = (byte() + 1) & 255;
          left--;
          if (slot < SLOTS && score.names[slot] === null) {
            const type = byte();
            left--;
            if (type === 0) {
              word();
              left -= 2;
              const name = [];
              do { name.push(byte()); left--; } while (left > 0 && name.length < 25);
              const value = text(name);
              if (isAvailable(value)) score.names[slot] = value;
              else if (value) score.missing.push(value);
            }
          }
        } else if (kind === 0x5452414B && trackIndex < TRACKS) {      // TRAK
          const track = score.tracks[trackIndex++];
          for (; left > 0; left -= 2) appendEvent(score, track, word());
        }
        for (; left > 0; left -= 2) word();
        // A long instrument entry holds more than the name, and its odd rest would
        // move the reader off the next chunk.
        if (length >= 0) pos = next;
      }
    } catch (error) {
      if (error !== end) throw error;                                 // A short file plays as far as it goes.
    }
    return score;
  }

  function appendEvent(score, track, value) {
    const command = value >> 8;
    if (command <= 0x80) {
      if (value & 0xB0) return;                                       // Chord flag or tuplet
      const ticks = NOTE_TICKS[value & 15];
      if (ticks) track.events.push([command, ticks]);
    } else if (command === 0x81) {
      const slot = (value & 255) + 1;
      if (slot < SLOTS && score.names[slot] !== null) track.events.push([0x81, slot]);
    } else if (command === 0x82) {
      score.meter ??= [((value >> 3) & 31) + 1, 1 << (value & 7)];      // For display only, like the key.
    } else if (command === 0x83) {
      const key = value & 255;                                        // 1...7 sharps, 8...14 flats
      if (key < 15) score.key ??= key < 8 ? key : 7 - key;
    } else if (command === 0x84 && track.gain & 1) {                  // Only the first dynamic counts.
      track.gain = (value & 127) * 2;
    }
  }

  /** Notes, rests and instrument changes with their times, for display. */
  function layoutTracks(score) {
    const offset = (score.transpose >> 4) - 8;
    return score.tracks.map(track => {
      const notes = [], changes = [];
      let tick = 0, slot = 0;
      for (const [command, value] of track.events) {
        if (command === 0x81) {
          if (value !== slot) {
            // Two changes at one time: only the last one is heard.
            if (changes.length && changes.at(-1).tick === tick) changes.pop();
            changes.push({ tick, slot: value });
          }
          slot = value;
          continue;
        }
        notes.push({ tick, ticks: value, key: command < 0x80 ? (offset + command) & 255 : null, written: command, slot });
        tick += value;
      }
      return { notes, changes, ticks: tick, isOn: track.state !== 0 };
    });
  }

  class Sequencer {
    constructor(score) {
      this.score = score;
      this.positions = score.tracks.map(() => ({ index: 0, gate: 0, wait: 0, slot: 0 }));
      this.isPlaying = true;
      this.keyOffset = (score.transpose >> 4) - 8;
    }

    /** A note sounds for three quarters of its length, then it is released. */
    advance(emit) {
      if (!this.isPlaying) return;
      let finished = 0;
      this.positions.forEach((p, index) => {
        const { state, gain, events } = this.score.tracks[index];
        if (p.gate > 0) {
          if (--p.gate === 0 && state !== 0) emit(index, { off: true });
          return;
        }
        if (p.wait > 0 && --p.wait > 0) return;
        finished++;
        while (p.index < events.length) {
          const [command, value] = events[p.index++];
          if (command === 0x81) { p.slot = value; continue; }
          finished--;
          if (command < 0x80 && state !== 0 && p.slot !== 0) {
            emit(index, {
              key: (this.keyOffset + command) & 255,
              gain: (state & 0xFFFF) === 1 ? gain : gain >> 1,
              slot: p.slot,
            });
            p.gate = (value * 3) >> 2;
            p.wait = value - p.gate;
          } else {
            p.wait = value;
          }
          break;
        }
      });
      if (finished === this.positions.length) this.isPlaying = false;
    }
  }

  // ---- Instruments ---------------------------------------------------------

  const envelopeStep = (rate, scale) => (((rate & 31) + 33) * scale * 8) >> ((rate >> 5) ^ 7);

  function advanceEnvelope(state, levels, rates, scale) {
    const target = levels[state.stage] << 16, step = envelopeStep(rates[state.stage], scale);
    if (Math.abs(target - state.level) <= step) {
      state.level = target;
      if (state.stage < 2) state.stage++;
    } else {
      state.level += state.level < target ? step : -step;
    }
  }

  /** The 502-byte "Synthesis" file: a waveform, an LFO table and 25 controls. */
  function parseSynthesis(bytes) {
    if (bytes.length !== 502) return null;
    const named = text(bytes) === 'Synthesis';
    if (!named && bytes.subarray(0, 32).some(b => b)) return null;
    const c = Array.from({ length: 25 }, (_, i) => int16(bytes[0x1C4 + i * 2] << 8 | bytes[0x1C5 + i * 2]));
    for (let i = 4; i < 25; i++) {
      const [low, high] = i === 5 ? [0, 1] : i === 13 ? [-1, 1] : [0, 255];
      if (c[i] < low || c[i] > high) return null;
    }
    const wave = Int8Array.from(bytes.subarray(0x44, 0xC4));
    const patch = {
      type: 'synthesis', wave, lfo: Int8Array.from(bytes.subarray(0xC4, 0x1C4)),
      volume: c[4], amplitudeEnvelope: c[5], amplitudeLFO: c[6], portamento: c[7], pitchLFO: c[8],
      filterFrequency: c[9], filterEnvelope: c[10], filterLFO: c[11],
      lfoSpeed: c[12], lfoSync: c[13], lfoDelay: c[14], phaseSpeed: c[15], phaseDepth: c[16],
      levels: c.slice(17, 21), rates: c.slice(21, 25),
    };
    // Sonix sweeps its filter over 64 successive cycles and keeps them all.
    const bank = patch.bank = new Int8Array(64 * 128);
    let position = wave[127] << 7, velocity = 0, out = 0;
    for (let index = 0; index < 64; index++) {
      const cutoff = Math.floor(32768 * 2 ** (-index / 9));
      const damping = ((32768 - cutoff) * 0xE666) >> 16;
      for (const sample of wave) {
        const error = int16((sample << 7) - position);
        velocity = int16(velocity + ((error * (cutoff >> 1)) >> 14));
        position = int16(position + velocity);
        bank[out++] = position >> 7;
        velocity = (velocity * damping) >> 15;
      }
    }
    return patch;
  }

  /** The 128-byte "SampledSound" file and its ".ss" bank of octaves. */
  function parseSampled(bytes, sample) {
    if (bytes.length !== 128 || !sample || sample.length <= 0x3E || text(bytes.subarray(0, 12)) !== 'SampledSound') return null;
    const w = offset => bytes[offset] << 8 | bytes[offset + 1];
    const s = {
      type: 'sampled', memory: new Int8Array(sample),
      volume: w(0x68), levels: [w(0x6A), w(0x6C), w(0x6E), w(0x70)], rates: [w(0x72), w(0x74), w(0x76), w(0x78)],
      vibratoDepth: w(0x7A), vibratoSpeed: w(0x7C), vibratoDelay: w(0x7E),
      length: sample[0] << 8 | sample[1], loop: sample[2] << 8 | sample[3],
      low: int8(sample[4]), high: int8(sample[5]),
    };
    return s.length > 0 && s.loop <= s.length && s.low >= 0 && s.low <= s.high && s.high <= 10 ? s : null;
  }

  /** An uncompressed IFF 8SVX file. */
  function parse8SVX(bytes) {
    const long = o => (bytes[o] << 24 | bytes[o + 1] << 16 | bytes[o + 2] << 8 | bytes[o + 3]);
    if (bytes.length < 12 || long(0) !== 0x464F524D || long(8) !== 0x38535658) return null;
    let header = -1, body = null;
    for (let pos = 12; pos + 8 <= bytes.length && !body;) {
      const kind = long(pos), size = long(pos + 4);
      pos += 8;
      if (kind === 0x56484452 && size >= 20 && pos + 20 <= bytes.length) header = pos;
      if (size < 0 || size > bytes.length - pos) break;
      if (kind === 0x424F4459) body = bytes.subarray(pos, pos + size);
      pos += size + (size & 1);
    }
    if (header < 0 || !body || bytes[header + 15] !== 0 || bytes[header + 14] === 0) return null;
    const s = {
      type: '8svx', memory: new Int8Array(body), once: long(header), repeat: long(header + 4),
      octaves: bytes[header + 14], volume: long(header + 16), offset: 0,
    };
    if (s.once < 0 || s.repeat < 0 || s.once + s.repeat <= 0 || s.octaves > 8
      || (s.once + s.repeat) * 2 ** (s.octaves - 1) > 1 << 24) return null;
    let once = s.once, loop = s.repeat, cycle = long(header + 8);
    do {
      once >>= 1; loop >>= 1; cycle >>= 1; s.offset++;
    } while (((once | loop) & 1) === 0 && cycle !== 1 && s.offset + s.octaves < 8);
    return s;
  }

  /** The bytes of recorded sound in an instrument, without the file header. */
  const sampleBytes = voice => (voice.type === 'synthesis' ? 0 : voice.memory.length - (voice.type === 'sampled' ? 0x3E : 0));

  /** The name of the sample file that a "SampledSound" instrument needs. */
  function sampleReference(bytes) {
    return bytes.length === 128 && text(bytes.subarray(0, 12)) === 'SampledSound'
      ? text(bytes.subarray(0x44, 0x64)).split(/[/:]/).pop().trim() : null;
  }

  /** The envelope of a held and then released note, one level per update. */
  function envelopeCurve(levels, rates, timebase) {
    const state = { stage: 0, level: 0 }, curve = [0], limit = 2000;
    const run = done => { for (let i = 0; i < limit && !done(); i++) { advanceEnvelope(state, levels, rates, timebase); curve.push(state.level / 65536); } };
    run(() => state.stage === 2 && state.level === levels[2] << 16);
    const settled = curve.length - 1, hold = Math.max(4, settled >> 2);
    for (let i = 0; i < hold; i++) curve.push(state.level / 65536);
    const release = curve.length - 1;
    state.stage = 3;
    run(() => state.level === levels[3] << 16);
    return { levels: curve, settled, release };
  }

  /** Sonix ignores keys outside the range of an instrument. */
  function canPlay(instrument, key) {
    if (instrument.type === 'synthesis') return key >= 36 && key < 108;
    const shift = 10 - Math.floor(key / 12);
    return instrument.type === 'sampled' ? shift >= instrument.low && shift <= instrument.high
      : shift - instrument.offset >= 0 && shift - instrument.offset < instrument.octaves;
  }

  const parseInstrument = (bytes, sample) =>
    parseSynthesis(bytes) || parseSampled(bytes, sample) || parse8SVX(bytes);

  // ---- Voices --------------------------------------------------------------

  class SynthesisVoice {
    constructor() {
      Object.assign(this, {
        gate: false, phase: 0, direction: 1, glide: 0, glideLeft: 0, base: 0,
        envelope: { stage: 0, level: 0 }, lfoPhase: 0, lfoDelay: 0, lfoValue: 0,
      });
    }

    silence() { this.gate = false; this.envelope.level = 0; }

    /** Writes one waveform cycle and returns the period, volume and length. */
    advance(p, tick, key, releases, cycle) {
      const scale = tick.timebase;
      if (key !== null) this.start(p, key, scale);
      else if (releases) { this.envelope.stage = 3; this.gate = false; }
      if (this.base === 0) return null;
      this.advanceLFO(p, scale);
      advanceEnvelope(this.envelope, p.levels, p.rates, scale);
      if (this.glideLeft > 0) { this.base += this.glide; this.glideLeft--; }
      let period = this.base, shift = 5;
      while (period > 428) { period >>= 1; shift--; }
      const lfo = this.lfoValue, level = this.envelope.level >> 16;
      period = (period * ((4096 + ((lfo * p.pitchLFO) >> 7) - (tick.tuning - 128)) & 0xFFFF)) >> 12;
      let amplitude = p.volume + ((-lfo * p.amplitudeLFO) >> 8);
      if (p.amplitudeEnvelope) amplitude = (amplitude * level) >> 8;
      else if (this.envelope.stage === 3) amplitude = 0;
      const master = (((amplitude & 255) + 1) * tick.master) >> 8;
      const volume = ((((master + 1) * tick.gain) >> 8) + 1) >> 2;
      const filter = 255 - p.filterFrequency - ((level * p.filterEnvelope) >> 8) + ((lfo * p.filterLFO) >> 8);
      this.advancePhase(p, scale);
      return { period, volume, words: this.writeCycle(p, (filter & 255) >> 2, shift, cycle) };
    }

    start(p, key, scale) {
      const offset = key - 36;
      const target = (TOP_PERIOD * SEMITONES[offset % 12]) >> (17 + Math.floor(offset / 12));
      if (this.base === 0) {
        this.base = target;
      } else {
        this.glideLeft = 1 + (Math.floor(p.portamento * 32768 / scale) >> 3);
        this.glide = Math.trunc((target - this.base) / this.glideLeft);
        this.base = target - this.glide * this.glideLeft;
      }
      if (!this.gate) this.envelope.stage = 0;
      this.gate = true;
      this.direction = 1;
      if (p.phaseSpeed === 0) this.phase = 0;
      this.lfoDelay = 0;
      if (p.lfoSync !== 0) {
        this.lfoPhase = 0;
        this.lfoDelay = Math.floor(p.lfoDelay * 32768 / scale) >> 2;
        this.lfoValue = p.lfo[0];
      }
    }

    advanceLFO(p, scale) {
      if (this.lfoDelay < 0) return;
      if (this.lfoDelay > 0) { this.lfoDelay--; return; }
      const phase = this.lfoPhase + ((p.lfoSpeed * scale) >> 10);
      if (phase > 0xFFFF && p.lfoSync === 1) { this.lfoDelay = -1; return; }
      this.lfoPhase = phase & 0xFFFF;
      this.lfoValue = p.lfo[this.lfoPhase >> 8];
    }

    advancePhase(p, scale) {
      if (p.phaseSpeed <= 0) return;
      if (p.phaseDepth === 0) {
        this.phase = int16(this.phase + ((p.phaseSpeed * scale) >> 13));
        return;
      }
      const next = this.phase + this.direction * ((p.phaseSpeed * scale) >> 11);
      this.phase = int16(next);
      if (next !== this.phase) {
        if (this.phase === -32768) this.phase += this.direction;
        this.phase = -this.phase;
        this.direction = -this.direction;
      }
    }

    writeCycle(p, filterIndex, shift, cycle) {
      const words = 64 >> shift, count = words * 2, base = filterIndex * 128, step = 1 << shift;
      if (p.phaseSpeed === 0) {
        for (let i = 0; i < count; i++) cycle[i] = p.bank[base + i * step];
      } else if (p.phaseDepth === 0) {
        const offset = (this.phase & 0xFFFF) >> 9;
        for (let i = 0; i < count; i++) {
          cycle[i] = (p.bank[base + i * step] + p.bank[base + ((i * step + offset) & 127)]) >> 1;
        }
      } else {
        const split = words + ((this.phase * p.phaseDepth) >> (17 + shift));
        for (let i = 0; i < count; i++) {
          const first = i < split, width = first ? split : count - split, local = first ? i : i - split;
          cycle[i] = p.bank[base + (first ? 0 : 64) + Math.floor((local * 64 + width - 1) / width)] ?? 0;
        }
      }
      return words;
    }
  }

  /** The block played once, then the block that Paula repeats. */
  class Blocks {
    constructor() { this.attack = null; this.sustain = null; this.pending = 0; }
    next() {
      if (this.pending === 0) return null;
      return --this.pending === 1 ? this.attack : this.sustain;
    }
  }

  class SampledVoice {
    constructor() {
      Object.assign(this, { envelope: { stage: 0, level: 0 }, base: 0, phase: 0, delay: 0, blocks: new Blocks() });
    }

    start(s, key, timebase, previous) {
      const shift = 10 - Math.floor(key / 12);
      if (shift < s.low || shift > s.high) return false;              // No octave for this key
      if (previous === 'idle') this.envelope.level = 0;
      if (previous !== 'held') this.envelope.stage = 0;
      this.base = (TOP_PERIOD * SEMITONES[key % 12]) >> 15;
      const octave = 1 << shift, from = 0x3E + ((octave - (1 << s.low)) & 0xFFFF) * s.length;
      this.blocks.attack = { offset: from, words: ((s.length * octave) >> 1) & 0xFFFF };
      this.blocks.sustain = s.loop === s.length ? { offset: -1, words: 4 }
        : { offset: from + s.loop * octave, words: (((s.length - s.loop) * octave) >> 1) & 0xFFFF };
      this.blocks.pending = 2;
      this.phase = 0;
      this.delay = Math.floor(s.vibratoDelay * 32768 / timebase) >> 1;
      return true;
    }

    release() { this.envelope.stage = 3; }

    advance(s, tick) {
      if (this.delay > 0) this.delay--;
      else this.phase = (this.phase + Math.floor(s.vibratoSpeed * tick.timebase / 512) + 64) & 0xFFFF;
      let triangle = (this.phase >> 7) + 128;
      if (triangle & 256) triangle ^= 255;
      const vibrato = -int8(triangle ^ 128);
      advanceEnvelope(this.envelope, s.levels, s.rates, tick.timebase);
      const bend = 4096 + ((vibrato * s.vibratoDepth) >> 7) - (tick.tuning - 128);
      let volume = (((tick.master + 1) * tick.gain) >> 8) + 1;
      volume = (volume * s.volume) >> 8;
      volume = (volume * (this.envelope.level >> 16)) >> 10;
      return { period: Math.floor(this.base * (bend & 0xFFFF) / 524288), volume, block: this.blocks.next() };
    }
  }

  class IFFVoice {
    constructor() { Object.assign(this, { base: 0, gate: false, blocks: new Blocks() }); }

    start(s, key) {
      this.base = (TOP_PERIOD * SEMITONES[key % 12]) >> 15;
      const shift = 10 - Math.floor(key / 12) - s.offset;
      if (shift < 0 || shift >= s.octaves) return false;
      const total = s.once + s.repeat, from = total * 2 ** shift - total;
      const once = s.once * 2 ** shift, loop = s.repeat * 2 ** shift;
      this.blocks.attack = { offset: from, words: ((once & 0xFFFF ? once : loop) & 0xFFFF) >> 1 };
      this.blocks.sustain = (loop & 0xFFFF) === 0 ? { offset: -1, words: 4 }
        : { offset: from + int16(once), words: (loop & 0xFFFF) >> 1 };
      this.blocks.pending = 2;
      this.gate = true;
      return true;
    }

    release() { this.gate = false; }

    advance(s, tick) {
      const period = Math.floor(((0x1080 - tick.tuning) & 0xFFFF) * this.base / 524288);
      let volume = (((tick.master + 1) * tick.gain) >> 8) + 1;
      volume = Math.floor(volume * ((s.volume >> 1) & 0xFFFF) / 131072);
      return { period, volume: this.gate ? volume : 0, block: this.blocks.next() };
    }
  }

  // ---- Player: one call per timer interrupt --------------------------------

  class Player {
    constructor(score, instruments) {
      this.score = score;
      this.clock = makeClock(score.tempo);
      this.instruments = score.names.map(name => (name !== null && instruments[name]) || null);
      this.sequencer = new Sequencer(score);
      this.countdown = 0;
      this.tick = 0;
      this.channels = Array.from({ length: CHANNELS }, () => ({
        state: 'idle', slot: 0, owner: 0, gain: 255, command: null,
        voices: { synthesis: new SynthesisVoice(), sampled: new SampledVoice(), '8svx': new IFFVoice() },
        cycles: [new Int8Array(128), new Int8Array(128)], cycle: 0,
      }));
    }

    get isPlaying() { return this.sequencer.isPlaying; }

    advance(paula) {
      const stops = [false, false, false, false];
      if (this.countdown === 0) {
        const commands = [null, null, null, null];
        if (this.isPlaying) this.tick++;
        this.sequencer.advance((track, command) => { if (track < CHANNELS) commands[track] = command; });
        commands.forEach((command, i) => { stops[i] = this.accept(this.channels[i], command); });
        this.countdown = this.clock.updatesPerTick;
      }
      this.countdown--;
      this.channels.forEach((channel, i) => {
        const update = this.update(channel) || {};
        if (stops[i]) {
          update.stops = true;
          update.period ??= 2;
        }
        paula.write(i, update);
      });
    }

    /** Returns true when another instrument type takes over: stop at once. */
    accept(channel, command) {
      channel.command = null;
      if (!command) return false;
      if (command.off) {
        if (channel.state === 'held') channel.command = command;
        return false;
      }
      const old = this.instruments[channel.slot], next = this.instruments[command.slot];
      const stops = channel.state !== 'idle' && !!old && !!next && old.type !== next.type;
      if (stops) {
        channel.voices.synthesis.silence();
        channel.state = 'idle';
      }
      channel.slot = command.slot;
      channel.gain = command.gain;
      channel.command = command;
      return stops;
    }

    update(channel) {
      const instrument = this.instruments[channel.slot], command = channel.command;
      if (!instrument) return null;
      channel.command = null;
      if (!command && channel.state === 'idle') return null;
      const tick = {
        timebase: this.clock.timebase, tuning: this.score.tuning, master: this.score.master, gain: channel.gain,
      };
      const releases = !!command?.off, key = command && !releases ? command.key : null;
      const voice = channel.voices[instrument.type];
      let accepted = false, result = null;

      if (instrument.type === 'synthesis') {
        accepted = key !== null && key >= 36 && key < 108;
        if (accepted) channel.state = 'held';
        if (channel.state === 'idle') return null;
        const memory = channel.cycles[channel.cycle ^= 1];
        const out = voice.advance(instrument, tick, accepted ? key : null, releases, memory);
        if (!out) return null;
        result = { period: out.period, volume: out.volume, starts: accepted, block: { memory, offset: 0, size: out.words * 2, words: out.words } };
      } else {
        if (key !== null) accepted = voice.start(instrument, key, tick.timebase, channel.state);
        if (releases) voice.release();
        if (accepted) channel.state = 'held';
        if (channel.state === 'idle') return null;
        const out = voice.advance(instrument, tick);
        if (accepted) channel.owner = channel.slot;
        result = { period: out.period, volume: out.volume, starts: accepted, stops: accepted };
        if (out.block) {
          const memory = this.instruments[channel.owner]?.memory;
          const silent = out.block.offset < 0 || !memory || out.block.offset >= memory.length;
          result.block = {
            memory: silent ? null : memory, offset: Math.max(out.block.offset, 0),
            size: silent ? 0 : memory.length - out.block.offset, words: out.block.words,
          };
        }
      }
      if (releases) channel.state = 'released';
      return result;
    }
  }

  // ---- Paula and the output filters ----------------------------------------

  class PaulaChannel {
    constructor() {
      Object.assign(this, {
        memory: null, offset: 0, size: 0, words: 0, period: 65536, volume: 0,
        running: false, reading: null, from: 0, readable: 0, position: 0, length: 0, left: 0, sample: 0,
      });
    }

    reload() {
      this.reading = this.memory; this.from = this.offset; this.readable = this.size;
      this.position = 0;
      this.length = (this.words === 0 ? 65536 : this.words) * 2;
    }

    fetch() {
      if (this.position >= this.length) this.reload();
      this.sample = this.reading && this.position < this.readable ? this.reading[this.from + this.position] : 0;
      this.position++;
      this.left += Math.max(this.period, 124);                        // DMA cannot go faster.
    }

    /** The held samples, summed exactly over a time in color clocks. */
    integrate(clocks) {
      if (!this.running) return this.sample * this.volume * clocks;
      let left = clocks, area = 0;
      while (this.left <= left) {
        area += this.sample * this.volume * this.left;
        left -= this.left;
        this.left = 0;
        this.fetch();
      }
      this.left -= left;
      return area + this.sample * this.volume * left;
    }
  }

  const OVERSAMPLING = 4;

  /** The Amiga 500 output network, then a linear-phase filter to the output rate. */
  class OutputFilter {
    constructor(rate, mode) {
      this.mode = mode;
      const fixed = 1 / (2 * Math.PI * 360 * 0.1e-6);
      const led = 1 / (2 * Math.PI * Math.sqrt(10000 * 10000 * 6.8e-9 * 3.9e-9));
      const quality = Math.sqrt(6.8e-9 / 3.9e-9) / 2;
      this.fixed = 1 - Math.exp(-2 * Math.PI * fixed / rate);
      this.high = 1 - Math.exp(-2 * Math.PI / (2 * Math.PI * 1390 * 22e-6) / rate);
      const w = Math.tan(Math.PI * led / rate), norm = 1 / (1 + w / quality + w * w);
      this.b = w * w * norm;
      this.a1 = 2 * (w * w - 1) * norm;
      this.a2 = (1 - w / quality + w * w) * norm;
      const count = 24 * OVERSAMPLING, cutoff = 0.42 / OVERSAMPLING;
      const raw = Array.from({ length: count + 1 }, (_, i) => {
        const x = i - count / 2, t = i / count;
        const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
        return sinc * (0.42 - 0.5 * Math.cos(2 * Math.PI * t) + 0.08 * Math.cos(4 * Math.PI * t));
      });
      const sum = raw.reduce((a, b) => a + b, 0);
      this.taps = Float64Array.from(raw, v => v / sum);
      this.count = raw.length;
      this.reset();
    }

    reset() {
      this.low = this.slow = this.z1 = this.z2 = 0;
      this.history = new Float64Array(this.count * 2);
      this.head = 0;
    }

    push(input) {
      let value = input;
      if (this.mode !== 'none') value = this.low += (input - this.low) * this.fixed;
      if (this.mode === 'led') {
        const y = this.b * value + this.z1;
        this.z1 = 2 * this.b * value - this.a1 * y + this.z2;
        this.z2 = this.b * value - this.a2 * y;
        value = y;
      }
      this.slow += (value - this.slow) * this.high;
      this.history[this.head] = this.history[this.head + this.count] = value - this.slow;
      this.head = this.head + 1 === this.count ? 0 : this.head + 1;
    }

    output() {
      const { history, taps, head, count } = this, half = count >> 1, last = head + count - 1;
      let sum = history[head + half] * taps[half];
      for (let i = 0; i < half; i++) sum += (history[head + i] + history[last - i]) * taps[i];
      return sum;
    }
  }

  /** Renders a song. Channels 1 and 4 go left, 2 and 3 go right. */
  class Renderer {
    constructor(score, instruments, { sampleRate = 48000, system = 'ntsc', filter = 'led' } = {}) {
      this.score = score;
      this.instruments = instruments;
      this.sampleRate = sampleRate;
      this.system = system;
      this.muted = [false, false, false, false];
      this.peaks = new Float64Array(CHANNELS);
      this.width = 1;
      this.left = new OutputFilter(sampleRate * OVERSAMPLING, filter);
      this.right = new OutputFilter(sampleRate * OVERSAMPLING, filter);
      this.restart();
    }

    restart() {
      this.player = new Player(this.score, this.instruments);
      this.channels = Array.from({ length: CHANNELS }, () => new PaulaChannel());
      this.untilUpdate = 0;
      this.updates = 0;
      this.left.reset();
      this.right.reset();
    }

    set filter(mode) { this.left.mode = this.right.mode = mode; }

    get isPlaying() { return this.player.isPlaying; }

    /** Changes an instrument of the same type while the song plays. */
    replaceInstrument(name, instrument) {
      this.instruments[name] = instrument;
      this.score.names.forEach((n, i) => { if (n === name) this.player.instruments[i] = instrument; });
    }

    /** The song position in score ticks, including the part of a tick. */
    get position() {
      const { updatesPerTick, clocksPerUpdate } = this.player.clock;
      return Math.max(0, (this.updates - this.untilUpdate / clocksPerUpdate) / updatesPerTick);
    }

    write(index, update) {
      const channel = this.channels[index];
      if (update.stops) channel.running = false;
      if (update.period !== undefined) channel.period = update.period || 65536;
      if (update.volume !== undefined) channel.volume = Math.min(Math.max(update.volume, 0), 64);
      if (update.block) {
        channel.memory = update.block.memory; channel.offset = update.block.offset;
        channel.size = update.block.size; channel.words = update.block.words;
      }
      if (update.starts && !channel.running) {
        channel.running = true;
        channel.reload();
        channel.left = 0;
      }
    }

    timer() {
      this.player.advance(this);
      this.updates++;
      this.untilUpdate += this.player.clock.clocksPerUpdate;
    }

    /** Runs the same state forward without sound, so a seek lands inside notes. */
    seek(tick) {
      this.restart();
      const { updatesPerTick, clocksPerUpdate } = this.player.clock;
      const target = Math.max(0, Math.round(tick * updatesPerTick));
      while (this.updates < target && this.isPlaying) {
        this.timer();
        for (const channel of this.channels) channel.integrate(clocksPerUpdate);
        this.untilUpdate = 0;
      }
    }

    render(left, right, from = 0, count = left.length) {
      const clocks = COLOR_CLOCK[this.system] / (this.sampleRate * OVERSAMPLING);
      const scale = 1 / (clocks * 128 * 64 * 2);
      const own = (1 + this.width) / 2, other = 1 - own;
      const areas = new Float64Array(CHANNELS);
      for (let i = from; i < from + count; i++) {
        for (let n = 0; n < OVERSAMPLING; n++) {
          let step = clocks;
          areas.fill(0);
          while (step > 0) {
            if (this.untilUpdate <= 0) this.timer();
            const part = Math.min(step, this.untilUpdate);
            for (let c = 0; c < CHANNELS; c++) areas[c] += this.channels[c].integrate(part);
            step -= part;
            this.untilUpdate -= part;
          }
          for (let c = 0; c < CHANNELS; c++) {
            areas[c] = this.muted[c] ? 0 : areas[c] * scale;
            const level = Math.abs(areas[c]);
            if (level > this.peaks[c]) this.peaks[c] = level;
          }
          this.left.push(areas[0] + areas[3]);
          this.right.push(areas[1] + areas[2]);
        }
        const l = this.left.output(), r = this.right.output();
        left[i] = l * own + r * other;
        right[i] = r * own + l * other;
      }
    }
  }

  /** Plays single notes of one instrument, with the timing of a song. */
  class Audition {
    constructor(instrument, { tempo = 128, tuning = 128 } = {}, options = {}) {
      const score = {
        tempo, tuning, master: 255, transpose: 128, names: [null, 'it'],
        tracks: Array.from({ length: TRACKS }, () => ({ state: 1, gain: 255, events: [] })),
      };
      const renderer = this.renderer = new Renderer(score, { it: instrument }, options), { player } = renderer;
      renderer.width = 0;
      this.next = null;
      this.after = Infinity;                                          // Samples since the release
      player.clock = { ...player.clock, updatesPerTick: 1 };          // Answer a key at the next update.
      player.sequencer = { isPlaying: true, advance: emit => { if (this.next) emit(0, this.next); this.next = null; } };
    }

    set instrument(value) { this.renderer.player.instruments[1] = value; }

    press(key) { this.next = { key, gain: 255, slot: 1 }; this.after = -1; }
    release() { this.next = { off: true }; this.after = 0; }

    get isActive() { return this.after < this.renderer.sampleRate * 6; }

    /** Adds its sound to the output. */
    mix(left, right) {
      const count = left.length;
      if (this.block?.length !== count) this.block = new Float32Array(count), this.other = new Float32Array(count);
      this.renderer.render(this.block, this.other);
      // Two times, because one voice in both speakers is at half level.
      for (let i = 0; i < count; i++) { left[i] += this.block[i] * 2; if (right) right[i] += this.block[i] * 2; }
      if (this.after >= 0) this.after += count;
    }
  }

  return {
    CHANNELS, TICKS_PER_QUARTER, makeClock, parseScore, layoutTracks,
    parseInstrument, sampleReference, sampleBytes, envelopeCurve, canPlay, Player, Renderer, Audition,
  };
}

if (typeof module !== 'undefined') module.exports = SonixEngine;
