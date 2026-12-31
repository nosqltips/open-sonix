# Open Sonix

A web page that plays, shows and edits songs made with Sonix on the Amiga. It has no
packages and no build step. Open `index.html` in a current browser, or put this folder
on any web server.

Open Sonix is an independent project. It is not connected with the makers or publisher
of Sonix.

Use it at [opensonix.com](https://opensonix.com) or
[on itch.io](https://nosqltips.itch.io/open_sonix).

- **Open song…** opens one or more `.smus` files.
- **Instruments folder…** reads the instruments (`.instr`, `.ss`) for your songs.
  A web page can read only what you choose, so it cannot find this folder by
  itself. Choose it once; it stays until you close or reload the page.
- **Open all music…** does both. Choose the folder that holds `Scores` and
  `Instruments`, and pick songs from the list.
- Your browser may call this an upload. Files stay on your computer; nothing is
  sent anywhere.
- **Stop** goes back to the start. Drag the position slider, the bar numbers over
  the score or the track display to move the playhead, or enter a bar number.
- Click **Score**, **Tracks** or **Instruments** to fold a section away. The − and
  + buttons change its size. The browser remembers this.
- **Score** shows the notes on a staff, one for each track or all together. A
  flag marks every instrument change. Click to play from there.
- **Tracks** shows the whole song. Tracks 1 to 4 are the four Amiga voices.
  Tracks 5 to 8 went to MIDI equipment, so they are shown but not played.
- **Amiga audio filter** chooses the Amiga 500 output with the power light on
  (as Sonix leaves it), with the light off, or without either low-pass filter.
- **Instruments** opens the editor. Draw the waveform and LFO, set the envelope,
  filter, LFO and phase, and play with the mouse or the letter keys. You hear
  changes at once, also while the song plays. **Save instrument…** writes a
  `.instr` file; until then your files are not changed.
- **New instrument…** starts from a plain tone or a copy of an instrument in the song.
- **New song** and **Edit score** write music; see below.
- Sampled instruments show the bytes of recorded sound in all their octaves.
- If an instrument is missing, the page names it and plays a plain tone.

The demo song and its instruments were made for this page. Sonix program code,
songs and instruments are not included. Other people's songs belong to their authors,
also when they are free to download.

## Writing music

| To do this | Do this |
| --- | --- |
| Write a note | Choose **Write**, a length and an instrument, then click a staff |
| Write from the keyboard | Click the score, then type A to G, R for a rest, 1 to 5 for the length, `.` for dotted |
| Change the pitch | Drag the note, or select it and press up or down (with Shift, an octave) |
| Change length or instrument | Choose **Select**, select notes, then choose the length or instrument |
| Select | Choose **Select** and drag, also across tracks; Shift-click makes it longer |
| Move music | **Cut**, **Copy**, **Paste**. **Clear** leaves rests, **Delete** closes the gap |
| Keep other notes in place | Choose **Later notes stay** |
| Change the clef | Click it. This is for display only |

**Save song…** writes a `.smus` file. Instruments are separate files, as in Sonix,
so the page offers to save new ones too. Your original files stay as they are
until you save over them. Parts of a song that you do not change, also MIDI
tracks, are written back as they were.

## Files

| File | Purpose |
| --- | --- |
| `about.html` | The About page |
| `sitemap.xml`, `robots.txt` | Help search engines find the pages |
| `engine.js` | Reads songs and instruments, and renders the sound |
| `views.js` | Draws the score and the tracks |
| `editor.js` | Edits instrument files |
| `song.js` | Changes song files |
| `score-editor.js` | Writes notes on the score |
| `app.js` | Files, controls and the audio thread |
| `demo.js` | Builds the demo song |
| `test.cjs` | Tests, with Node.js: `node --test test.cjs` |
| `FORMAT.md` | The file formats and how Sonix plays them |

## Put it on GitHub Pages

1. Put the contents of this folder at the top of a public repository.
2. In the repository, open **Settings**, then **Pages**.
3. Choose **Deploy from a branch**, then `main` and `/ (root)`.

`.nojekyll` tells GitHub to serve the files as they are. `CNAME` holds the address of
this site, so delete it in your own copy. Also change the address in `sitemap.xml`,
`robots.txt` and the `canonical` lines.

## Limits

It cannot change the recording in a sampled instrument or make one from a new
recording, and it only plays IFF samples. MIDI tracks cannot be edited. Sonix has
128 tempo steps, so the tempo that plays can differ a little from the one you
enter. As in the original, tuplets are skipped and only the last note of a chord
sounds, so the editor does not write them.

## License

MIT, see `LICENSE`. This includes the demo song and its instruments.
