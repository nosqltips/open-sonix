# Sonix files and playback

These notes describe what `engine.js` implements. They come from studying song and
instrument files and how the original program behaves. Numbers in files are big-endian.

## Songs (`.smus`)

An IFF `SMUS` file. Sonix reads it in its own way:

- **Tempo.** `SHDR` holds the tempo in 1/128 beats per minute. It selects one of 128
  steps, `floor(65536 * 2^(-(i+1)/32))`. The step sets the number of updates in a score
  tick, the speed of envelopes and LFOs, and the timer. Updates run at about 30 to 60 Hz.
  Eight score ticks make a quarter note.
- **Notes.** A note sounds for three quarters of its length, rounded down to a tick. Tied
  notes start again. A chord keeps its last note. Tuplets are skipped and take no time.
  Only the first volume event in a track counts. Tempo events do nothing.
- **Setup.** `SNX1` to `SNX9` hold the transpose, the tuning and the state of eight
  tracks: off, full or half volume.
- **Tracks.** Tracks 1 to 4 each own one Amiga channel and play one note at a time.
  Tracks 5 to 8 went to MIDI equipment.
- **Long instrument entries.** Some early songs have `INS1` entries longer than the name.
  This engine always continues at the next chunk.

## Synthesis instruments (`.instr`, 502 bytes)

| Start | Bytes | Data |
| --- | ---: | --- |
| 0x000 | 32 | `Synthesis`, or empty in early files |
| 0x020 | 4 | Not used in the file |
| 0x024 | 32 | Instrument name |
| 0x044 | 128 | Waveform, one signed cycle |
| 0x0C4 | 256 | LFO, one signed cycle |
| 0x1C4 | 50 | 25 words, below |

| Word at | Controls, two bytes apart |
| --- | --- |
| 0x1C4 | Four editor settings; they do not change the sound |
| 0x1CC | Volume, volume envelope on, volume LFO depth |
| 0x1D2 | Glide, pitch LFO depth |
| 0x1D6 | Filter frequency, filter envelope depth, filter LFO depth |
| 0x1DC | LFO speed, sync (-1 on, 0 off, 1 once), LFO delay |
| 0x1E2 | Phase speed, phase depth |
| 0x1E6 | Four envelope levels; the last is the release target |
| 0x1EE | Four envelope rates |

The filter is prepared as 64 cycles of 128 bytes, one for each cutoff. It keeps its state
from one cycle to the next. An update chooses a cycle, takes every 1st to 32nd point for
the octave, and applies the phase effect. A positive LFO lowers the pitch and the volume.

## Sampled instruments (`.instr` and `.ss`)

The `.instr` file has 128 bytes and starts with `SampledSound`.

| Start | Data |
| --- | --- |
| 0x44 | Sample name, 32 bytes |
| 0x64 | Not used in the file |
| 0x68 | Volume |
| 0x6A | Four envelope levels |
| 0x72 | Four envelope rates |
| 0x7A | Vibrato depth, speed and delay |

The `.ss` file starts with two words: the length of the sound at octave step 0, and of the
part of it that plays once. Bytes 4 and 5 are the first and last octave step in the file.
The sound starts at 0x3E. Each step doubles the length and sounds an octave lower. If the two lengths are equal, the
sound does not loop. Keys outside the stored octaves are silent.

Instruments that start with `FORM` hold an IFF 8SVX sample. They have no envelope.

## Sound

- Pitch is the color clock divided by the period: 3,579,545 Hz on NTSC and 3,546,895 Hz on
  PAL. A PAL Amiga plays about 0.9% slower and 16 cents lower.
- Channels 1 and 4 are on the left, 2 and 3 on the right.
- The output models an Amiga 500: a 4,421 Hz low-pass, the 3,090 Hz filter that belongs to
  the power light, and a 5.2 Hz high-pass. Real machines differ a little.
