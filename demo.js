// A short original song with four original instruments, built as real SMUS and
// Sonix instrument files so that it goes through the same reader as any other.
function sonixDemo() {
  'use strict';
  const ascii = s => [...s].map(c => c.charCodeAt(0));
  const word = v => [(v >> 8) & 255, v & 255];
  const long = v => [...word(v >>> 16), ...word(v)];
  const chunk = (id, data) => [...ascii(id), ...long(data.length), ...data, ...(data.length & 1 ? [0] : [])];

  const LENGTHS = { w: 0, h: 1, q: 2, e: 3, s: 4 }, LETTERS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  /** "A4q" is a quarter note, "Rh." a dotted half rest, "@2" an instrument change. */
  const track = source => source.trim().split(/\s+/).flatMap(token => {
    if (token[0] === '@') return [0x81, Number(token.slice(1))];
    const [, letter, sharp, octave, length, dot] = /^([A-GR])(#?)(\d?)([whqes])(\.?)$/.exec(token);
    const pitch = letter === 'R' ? 0x80 : LETTERS[letter] + (sharp ? 1 : 0) + (Number(octave) + 1) * 12;
    return [pitch, LENGTHS[length] | (dot ? 8 : 0)];
  });
  const times = (n, s) => Array(n).fill(s).join(' ');

  const lead = track(`@0
    A4q E5e D5e C5q E5e B4e   A4q. C5e F5q E5q   G5e E5e C5e E5e G5q E5q   D5h B4e C5e D5q
    A4q E5e D5e C5q E5e B4e   A4q. C5e F5q A5q   G5q E5e C5e D5e E5e C5e B4e   A4h. Rq
    @1 E5h C5h   A5h F5h   G5h. E5q   D5w
    @0 A5s G5s E5q. D5e E5e C5q   F5e E5e D5e C5e A4h   G4e C5e E5e G5e B5q. A5e   A5h. Rq`);
  const harmony = track(`@1
    C4w A3w G3w B3w   C4w A3w G3h B3h C4h. Rq
    @3 ${times(2, 'A3s C4s E4s A4s')} ${times(2, 'C4s E4s A4s C5s')} ${times(2, 'F3s A3s C4s F4s')} ${times(2, 'A3s C4s F4s A4s')}
    ${times(2, 'G3s C4s E4s G4s')} ${times(2, 'C4s E4s G4s C5s')} ${times(2, 'G3s B3s D4s G4s')} ${times(2, 'B3s D4s G4s B4s')}
    @1 C4w A3w G3h B3h C4h. Rq`);
  const bass = track(`@2
    ${['A2', 'F2', 'C3', 'G2', 'A2', 'F2'].map(n => `${n}q. ${n}e Re ${n}e ${n}q`).join(' ')} C3h G2h A2h. E2q
    ${['A2', 'F2', 'C3', 'G2', 'A2', 'F2'].map(n => times(2, `${n}e. ${n}s ${n}q`)).join(' ')} C3h G2h A2h. Rq`);
  const beat = '@4 C4q @5 C4e @4 C4e C4q @5 C4q', fill = '@4 C4q @5 C4e C4e @4 C4e @5 C4s C4s C4q';
  const busy = '@4 C4e @6 C4s C4s @5 C4e @6 C4e @4 C4e C4e @5 C4e @6 C4e';
  const drums = track(`${times(3, beat)} ${fill} ${times(3, beat)} @4 C4h. Rq ${times(3, busy)} ${fill} ${times(3, busy)} @4 C4h. Rq`);

  // Controls in file order: volume, envelope on, volume LFO, glide, pitch LFO,
  // filter, filter envelope, filter LFO, LFO speed, sync, delay, phase speed,
  // phase depth, four levels, four rates. Four editor values come first.
  const synthesis = (name, shape, controls) => {
    const bytes = new Uint8Array(502);
    bytes.set(ascii('Synthesis'));
    bytes.set(ascii(name), 0x24);
    for (let i = 0; i < 128; i++) bytes[0x44 + i] = Math.round(100 * shape(i / 128)) & 255;
    for (let i = 0; i < 256; i++) bytes[0xC4 + i] = Math.round(127 * Math.sin(2 * Math.PI * i / 256)) & 255;
    controls.forEach((value, i) => bytes.set(word(value), 0x1CC + i * 2));
    return { bytes };
  };
  const drum = (name, sound) => {
    const record = new Uint8Array(128), length = 64, low = 4, high = 6, bank = [];
    record.set(ascii('SampledSound'));
    record.set(ascii(name), 0x44);
    [255, 255, 255, 255, 0, 255, 255, 255, 170, 0, 0, 0].forEach((v, i) => record.set(word(v), 0x68 + i * 2));
    for (let shift = low; shift <= high; shift++) {
      const count = length << shift;
      for (let i = 0; i < count; i++) bank.push(Math.round(120 * sound(i / count)) & 255);
    }
    const sample = new Uint8Array(0x3E + bank.length);
    sample.set([...word(length), ...word(length), low, high]);
    sample.set(bank, 0x3E);
    return { bytes: record, sample };
  };
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 1073741823.5) - 1;

  const names = ['Lead', 'Glass', 'Bass', 'Pluck', 'Kick', 'Snare', 'Hat'];
  const instruments = {
    Lead: synthesis('Lead', t => 1 - 2 * t, [190, 1, 0, 0, 5, 150, 70, 0, 90, -1, 90, 40, 90, 255, 190, 170, 0, 235, 90, 60, 105]),
    Glass: synthesis('Glass', t => Math.sin(2 * Math.PI * t) * 0.7 + Math.sin(6 * Math.PI * t) * 0.3,
      [150, 1, 40, 0, 0, 230, 0, 0, 60, 0, 0, 25, 0, 255, 210, 180, 0, 130, 70, 40, 80]),
    Bass: synthesis('Bass', t => (t < 0.4 ? 0.9 : -0.6), [230, 1, 0, 0, 0, 90, 130, 0, 0, 0, 0, 0, 0, 255, 120, 90, 0, 250, 110, 70, 140]),
    Pluck: synthesis('Pluck', t => (t < 0.25 ? 0.9 : -0.3), [150, 1, 0, 0, 0, 130, 110, 0, 0, 0, 0, 30, 60, 255, 60, 0, 0, 255, 140, 90, 140]),
    Kick: drum('Kick', t => Math.sin(2 * Math.PI * (4 * t + 5 * (1 - Math.exp(-7 * t)))) * (1 - t) ** 2),
    Snare: drum('Snare', t => (noise() * 0.8 + Math.sin(90 * t) * 0.3) * (1 - t) ** 3),
    Hat: drum('Hat', t => noise() * 0.6 * Math.exp(-14 * t) * (1 - t)),
  };
  const body = [
    ...ascii('SMUS'), ...chunk('NAME', ascii('Power Light')),
    ...chunk('SHDR', [...word(112 * 128), 120, 4]),
    ...names.flatMap((name, i) => chunk('INS1', [i, 0, 0, 0, ...ascii(name)])),
    ...[lead, harmony, bass, drums].flatMap(t => chunk('TRAK', [0x82, (3 << 3) | 2, ...t])),
  ];
  return { song: Uint8Array.from([...ascii('FORM'), ...long(body.length), ...body]), instruments };
}

if (typeof module !== 'undefined') module.exports = sonixDemo;
