// Changes to song files. A track is a row of notes and rests, and each one knows
// its instrument. Chunks and tracks that were not changed are written back byte
// for byte. No page is needed, so the tests can use this file.
class SongFile {
  static LENGTHS = [[48, 8], [32, 0], [24, 9], [16, 1], [12, 10], [8, 2], [6, 11], [4, 3], [3, 12], [2, 4]];   // Ticks and code
  static EDITABLE = 4;           // Tracks 5 to 8 went to MIDI equipment.
  static NAME = 24;              // An Amiga file name holds 30 letters, and ".instr" needs six.
  static LONGEST = 32 * 1000;    // Ticks in one track

  static ascii(text) { return [...text].map(c => (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63)); }
  static word(v) { return [(v >> 8) & 255, v & 255]; }
  static long(v) { return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; }

  /** An empty song with four tracks. */
  static blank({ title = 'Untitled', tempo = 120 } = {}) {
    const S = SongFile, start = [0x82, 26, 0x83, 0];                 // Four quarter notes, C major
    const chunk = (id, data) => [...S.ascii(id), ...S.long(data.length), ...data, ...(data.length & 1 ? [0] : [])];
    const body = [...S.ascii('SMUS'), ...chunk('SHDR', [...S.word(tempo * 128), 127, 4]), ...chunk('NAME', S.ascii(title)),
      ...Array(4).fill(chunk('TRAK', start)).flat()];
    return Uint8Array.from([...S.ascii('FORM'), ...S.long(body.length), ...body]);
  }

  constructor(bytes) {
    this.chunks = [];
    const long = at => ((bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0);
    let at = 12, left = long(4) - 4;
    while (left !== 0 && at + 8 <= bytes.length) {
      const size = long(at + 4), data = bytes.slice(at + 8, Math.min(at + 8 + size, bytes.length));
      this.chunks.push({ id: String.fromCharCode(...bytes.subarray(at, at + 4)), data });
      at += 8 + size + (size & 1);
      left -= 8 + size + (size & 1);
    }
    this.names = Array(64).fill(null);
    for (const { id, data } of this.chunks) {
      const slot = data[0] + 1;
      if (id !== 'INS1' || data.length < 5 || slot >= 64 || this.names[slot] !== null || data[1] !== 0) continue;
      const end = data.indexOf(0, 4), name = String.fromCharCode(...data.subarray(4, Math.min(end < 0 ? data.length : end, 29)));
      this.names[slot] = name;
    }
    this.tracks = this.chunks.filter(c => c.id === 'TRAK').slice(0, 8).map(chunk => this.read(chunk));
  }

  /**
   * `before` holds what stands in front of a note and is not shown: signatures
   * and volume. `dropped` holds chord notes and tuplets, which Sonix skips.
   */
  read(chunk) {
    const track = { chunk, items: [], tail: [], changed: false }, { data } = chunk;
    let slot = 0, before = [], dropped = [];
    for (let i = 0; i < data.length; i += 2) {
      const command = data[i], value = data[i + 1] ?? 0;
      if (command <= 0x80) {
        const ticks = SongFile.LENGTHS.find(([, code]) => code === (value & 15))?.[0];
        if (value & 0xB0 || !ticks) { dropped.push([command, value]); continue; }
        track.items.push({ pitch: command < 0x80 ? command : null, ticks, slot, flags: value & 0x40, before, dropped });
        before = []; dropped = [];
      } else if (command === 0x81) {
        if (value + 1 < 64 && this.names[value + 1] !== null) slot = value + 1;
      } else {
        before.push([command, value]);
      }
    }
    track.tail = [...before, ...dropped];
    return track;
  }

  write(track) {
    const out = [];
    let slot = 0;
    for (const item of track.items) {
      for (const pair of item.before) out.push(...pair);
      if (item.pitch !== null && item.slot !== slot && item.slot > 0) { slot = item.slot; out.push(0x81, slot - 1); }
      for (const pair of item.dropped) out.push(...pair);
      const code = SongFile.LENGTHS.find(([ticks]) => ticks === item.ticks)[1];
      out.push(item.pitch ?? 0x80, code | item.flags);
    }
    for (const pair of track.tail) out.push(...pair);
    return Uint8Array.from(out);
  }

  bytes() {
    const S = SongFile, parts = [], put = (id, data) => {
      parts.push(S.ascii(id), S.long(data.length), data);
      if (data.length & 1) parts.push([0]);
    };
    for (const track of this.tracks) if (track.changed) track.chunk.data = this.write(track);
    for (const { id, data } of this.chunks) put(id, data);
    const size = parts.reduce((sum, p) => sum + p.length, 4), all = new Uint8Array(size + 8);
    let at = 0;
    for (const part of [S.ascii('FORM'), S.long(size), S.ascii('SMUS'), ...parts]) { all.set(part, at); at += part.length; }
    return all;
  }

  // ---- Song settings -------------------------------------------------------

  chunk(id, make) {
    let chunk = this.chunks.find(c => c.id === id);
    if (!chunk && make) {
      chunk = { id, data: Uint8Array.from(make) };
      const at = this.chunks.findIndex(c => c.id === 'TRAK');
      this.chunks.splice(at < 0 ? this.chunks.length : at, 0, chunk);
    }
    return chunk;
  }

  set title(text) { this.chunk('NAME', []).data = Uint8Array.from(SongFile.ascii(text)); }

  /** In quarter notes per minute. */
  set tempo(value) { this.chunk('SHDR', [60, 0, 127, 4]).data.set(SongFile.word(Math.max(28, Math.min(500, Math.round(value))) * 128)); }

  /** `count` over `unit`, such as 3 over 4. */
  set meter([count, unit]) { this.signature(0x82, ((count - 1) << 3) | Math.log2(unit)); }

  /** Sharps above zero, flats below. */
  set key(value) { this.signature(0x83, value < 0 ? 7 - value : value); }

  /** The page shows the first signature it finds, so every track starts with the new one. */
  signature(command, value) {
    this.track(0);
    this.tracks.forEach((track, index) => {
      const start = track.items.length ? track.items[0].before : track.tail, old = start.find(p => p[0] === command);
      if (old) old[1] = value; else if (index === 0) start.unshift([command, value]); else return;
      track.changed = true;
    });
  }

  /** The number of an instrument. It joins the song if it is not there yet. Zero means the song is full. */
  slot(name) {
    const same = this.names.findIndex(n => n !== null && n.toLowerCase() === name.toLowerCase());
    if (same > 0) return same;
    const free = this.names.indexOf(null, 1);
    if (free < 0) return 0;
    this.names[free] = name;
    const chunk = { id: 'INS1', data: Uint8Array.from([free - 1, 0, 0, 0, ...SongFile.ascii(name)]) };
    const last = this.chunks.findLastIndex(c => c.id === 'INS1'), track = this.chunks.findIndex(c => c.id === 'TRAK');
    const at = last >= 0 && (track < 0 || last < track) ? last + 1 : track < 0 ? this.chunks.length : track;
    this.chunks.splice(at, 0, chunk);
    return free;
  }

  /** A track to change. Missing ones are added, and one that is off is turned on. */
  track(index) {
    while (this.tracks.length <= index) {
      const chunk = { id: 'TRAK', data: new Uint8Array(0) }, last = this.chunks.findLastIndex(c => c.id === 'TRAK');
      this.chunks.splice(last < 0 ? this.chunks.length : last + 1, 0, chunk);
      this.tracks.push(this.read(chunk));
    }
    const header = this.chunk('SHDR', [60, 0, 127, 4]).data;
    if (header.length > 3 && header[3] <= index) header[3] = index + 1;
    for (const { id, data } of this.chunks) {
      const at = 8 + index * 4;
      if (/^SNX[1-9]$/.test(id) && data.length >= at + 4 && !data.subarray(at, at + 4).some(Boolean)) data[at + 3] = 1;
    }
    return this.tracks[index];
  }

  // ---- Notes ---------------------------------------------------------------

  static total(items) { return items.reduce((sum, i) => sum + i.ticks, 0); }
  static item(pitch, ticks, slot) { return { pitch, ticks, slot, flags: 0, before: [], dropped: [] }; }

  /** Rests that fill a time, or null for one single tick, which has no sign. */
  static rests(ticks) {
    const out = [];
    let left = ticks;
    while (left > 0) {
      const length = SongFile.LENGTHS.find(([n]) => n <= left && left - n !== 1)?.[0];
      if (!length) return null;
      out.push(SongFile.item(null, length, 0));
      left -= length;
    }
    return out;
  }

  /** The index of the first item that starts at or after a time, and its start. */
  static at(items, tick) {
    let index = 0, start = 0;
    while (index < items.length && start < tick) start += items[index++].ticks;
    return { index, start };
  }

  /** Signatures and volumes of removed items move to what follows. */
  static splice(track, index, count, items) {
    const removed = track.items.splice(index, count, ...items), kept = removed.flatMap(i => i.before);
    if (kept.length) {
      const next = items[0] ?? track.items[index];
      if (next) next.before = [...kept, ...next.before]; else track.tail = [...kept, ...track.tail];
    }
    // The start of the song keeps its signatures in front of what is new there.
    if (index === 0 && items.length && !count) {
      const old = track.items[items.length], start = old ? old.before : track.tail;
      if (start.length) { items[0].before = [...start, ...items[0].before]; if (old) old.before = []; else track.tail = []; }
    }
    track.changed = true;
    return removed;
  }

  /** Adds rests so that the track reaches a time. */
  static reach(track, tick) {
    const gap = tick - SongFile.total(track.items);
    if (gap <= 0) return true;
    const rests = SongFile.rests(gap);
    if (rests) SongFile.splice(track, track.items.length, 0, rests);
    return !!rests;
  }

  /** Puts items in at a time that is a boundary between two notes. What follows moves later. */
  insert(index, tick, items) {
    const S = SongFile, track = this.track(index);
    if (Math.max(tick, S.total(track.items)) + S.total(items) > S.LONGEST || !S.reach(track, tick)) return false;
    const { index: at, start } = S.at(track.items, tick);
    if (start !== tick) return false;
    S.splice(track, at, 0, items);
    return true;
  }

  /**
   * Puts items over what is there, so that nothing else moves. Notes that are
   * partly covered lose that part. Returns false if a rest of one tick would
   * be needed, because there is no sign for it.
   */
  overwrite(index, tick, items) {
    const S = SongFile, track = this.track(index), end = tick + S.total(items);
    if (end > S.LONGEST || !S.reach(track, tick)) return false;
    let first = 0, start = 0;
    while (first < track.items.length && start + track.items[first].ticks <= tick) start += track.items[first++].ticks;
    let last = first, stop = start;
    while (last < track.items.length && stop < end) stop += track.items[last++].ticks;
    const head = S.rests(tick - start), tail = stop > end ? S.rests(stop - end) : [];
    if (!head || !tail) return false;
    const old = track.items[first];
    if (head.length && old.pitch !== null) Object.assign(head[0], { pitch: old.pitch, slot: old.slot });
    S.splice(track, first, last - first, [...head, ...items, ...tail]);
    return true;
  }

  /** Runs through the items that start inside a time. */
  static within(track, from, to) {
    const { index, start } = SongFile.at(track.items, from);
    let count = 0, end = start;
    while (index + count < track.items.length && end < to) end += track.items[index + count++].ticks;
    return { index, count, start, end };
  }

  remove(index, from, to) {
    const track = this.track(index), { index: at, count } = SongFile.within(track, from, to);
    if (count) SongFile.splice(track, at, count, []);
    return count;
  }

  /** Turns notes into rests of the same length. */
  clear(index, from, to) {
    return this.change(index, from, to, item => { Object.assign(item, { pitch: null, flags: 0, dropped: [] }); });
  }

  /** `edit` changes each item. Returns how many there were. */
  change(index, from, to, edit) {
    const track = this.track(index), { index: at, count } = SongFile.within(track, from, to);
    for (const item of track.items.slice(at, at + count)) edit(item);
    if (count) track.changed = true;
    return count;
  }

  /** Gives the first note in a time another length. */
  resize(index, tick, ticks, movesLater) {
    const S = SongFile, track = this.track(index), { index: at, count, start } = S.within(track, tick, tick + 1);
    if (!count || start !== tick) return false;
    const item = track.items[at], old = item.ticks;
    if (ticks === old) return true;
    if (movesLater) {
      if (S.total(track.items) + ticks - old > S.LONGEST) return false;
    } else if (ticks < old) {
      const rests = S.rests(old - ticks);
      if (!rests) return false;
      S.splice(track, at + 1, 0, rests);
    } else {
      const fresh = { ...S.item(item.pitch, ticks, item.slot), before: [], dropped: item.dropped };
      return this.overwrite(index, tick, [fresh]);
    }
    item.ticks = ticks;
    item.flags = 0;
    track.changed = true;
    return true;
  }

  /** Copies notes with the empty time around them, so that tracks stay together. */
  copy(index, from, to) {
    const track = this.tracks[index];
    if (!track) return SongFile.rests(to - from) || [];
    const { index: at, count, start, end } = SongFile.within(track, from, to);
    const items = track.items.slice(at, at + count).map(i => SongFile.item(i.pitch, i.ticks, i.slot));
    if (!count) return SongFile.rests(to - from) || [];
    return [...(SongFile.rests(start - from) || []), ...items, ...(end < to ? SongFile.rests(to - end) || [] : [])];
  }
}

if (typeof module !== 'undefined') module.exports = SongFile;
