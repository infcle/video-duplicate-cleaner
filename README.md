# video-duplicate-cleaner

Find duplicate videos in a folder, review them side by side in your browser, and
delete the copies you do not want.

Built for the case where a downloader (Telegram, a browser, a backup tool) left
you with hundreds of gigabytes of the same videos over and over under different
names. It reads the media container directly, so it needs no ffmpeg, and it never
destroys a file on a single click.

![review interface](https://img.shields.io/badge/interface-browser%20player%20%2B%20delete-5aa9ff)

## What it does

Three criteria run over the same scan:

| Criterion | How it decides | Confidence |
| --- | --- | --- |
| Identical | size pre-filter → head+tail hash → full SHA-256 | byte-for-byte equal |
| Near duplicate | same duration ±0.5s and same resolution, sizes within 1.35x | same video, different encoding |
| Duration only | same duration regardless of resolution | a possibility to look at, never a deletion target on its own |

Every file also gets a **graded candidate list**: the other files it could match,
marked `identical`, `likely` or `possible`, with the reasons. So you see every
possibility found, not only the pairing the tool recommends.

A group can hold **two or more copies**. Nothing assumes a pair.

Zero-byte files are never treated as duplicates of each other — they are listed
separately as failed downloads.

## Requirements

- Node.js 22.19 or newer
- No dependencies, no ffmpeg

## Install

```bash
git clone https://github.com/infcle/video-duplicate-cleaner.git
cd video-duplicate-cleaner
node src/cli.mjs --help
```

Optionally link it globally:

```bash
npm link           # then `vdc` works anywhere
```

## Use

### 1. Scan and organise

```bash
vdc organize /path/to/videos --dry-run   # see what it would do
vdc organize /path/to/videos             # move duplicates into review folders
```

Every copy of a group is renamed into `<media-root>/.vdc/review/<group-id>/`, so
the original and its duplicates sit side by side. Moves are renames inside the
same volume: no bytes are copied and nothing is deleted.

The scan reads box headers only, so a 4 GB file costs a handful of small reads.

### 2. Review and delete

```bash
vdc serve                 # start empty and pick the folder in the interface
vdc serve /path/to/videos # or name it up front
```

The menu bar holds the active folder and a folder picker with three ways to choose:
the **system dialog**, typing or pasting a full path, and browsing sub-folders
(with recent folders and your drives). It also has a **Scan folder** button, so you can change what you are
reviewing without restarting the server. Nothing is scanned until you ask.

Open the URL it prints. For each group you get:

- **a player** — click any copy to play it, `Stop` releases the file
- **duration and resolution** as the browser reports them, to compare at a glance
- **Trash** — moves that copy to a trash folder, one click, undoable
- **Delete** — removes it permanently after a confirmation; the space is freed
  at once
- **Empty trash** — reclaims the space held by everything you trashed, and asks
  for confirmation
- **live counters** — groups left, files left, bytes in review, bytes in trash,
  bytes freed for good
- **muted by default** — you are comparing footage, not listening to it
- **covers** — a frame from each group is shown until you press play, generated
  in the browser and cached, so no ffmpeg is needed and nothing is decoded twice

When a group drops to a single copy, that copy returns to your media folder
automatically and the group leaves the list. You never leave a file stranded in
a review folder.

### 3. Other commands

```bash
vdc status /path/to/videos    # what is under review right now
vdc report /path/to/videos    # write a text report next to the state
vdc adopt  /path/to/videos    # take over a legacy _duplicados layout
```

## Safety

This tool deletes files, so the defaults assume a mistake will happen.

- **Two kinds of delete.** `Trash` renames the file into `.vdc/trash/` and shows
  an `Undo` toast; `Delete` unlinks it permanently and asks first, naming the
  file and its size. Only those two and `Empty trash` remove bytes.
- **Loopback only.** The server binds to `127.0.0.1`, never to a network address.
- **Path containment.** Every path a request names is resolved against the media
  root; `..`, absolute paths and symlinks that point outside are refused.
- **Browsing is not writing.** The picker may list any folder your account can
  read, because that is what choosing a folder means. Every mutation stays
  confined to the folder you selected.
- **Action token.** Mutating requests need a per-launch token in a custom header.
  A random website you have open cannot POST to your local server, because the
  custom header forces a preflight the server never answers.
- **Nothing is guessed.** A file that cannot be read or parsed is reported as
  such; it never silently joins a group.

State lives in `<media-root>/.vdc/`. Deleting that folder forgets the review, so
keep it while you are deciding.

## How the analysis avoids false positives

- A file belongs to at most one group, and a file recommended for keeping can
  never be moved as a victim of another group.
- Near duplicates need agreement on **both** duration and resolution, plus a size
  band; rounding a duration alone would group unrelated short clips together.
- A duration parsed as zero means the container carried no usable time, so the
  file cannot build a duration cluster.
- A duration cluster is only expanded into pairwise possibilities when it is
  small enough to review; larger ones stay summarised.

## Documentation

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — the language and runtime, the layers
  and data flow, every module's job, the HTTP API, the security model, the
  invariants, and how to run and extend the project.

## Development

```bash
npm test
```

108 tests cover the container parser, the grouping rules, the path guard and the
HTTP layer, including byte-range responses, permanent delete, and the refusal of
unauthenticated mutations. Tests build their own synthetic media fixtures, so nothing depends on
real footage.

```bash
node --test test/mp4.test.mjs
node --test test/dedup.test.mjs
node --test test/paths.test.mjs
node --test test/server.test.mjs
```

## Layout

```
src/
  cli.mjs        command line entry point
  dedup.mjs      the three criteria, graded possibilities
  mp4.mjs        ISO base media parsing (duration, resolution)
  inventory.mjs  scanning and state paths
  organize.mjs   review folders, state, settling a group
  server.mjs     local HTTP server, range streaming, actions
  adopt.mjs      import a legacy _duplicados layout
  paths.mjs      path containment guard
web/
  index.html     page shell, action token injection
  app.js         rendering, player, delete/undo/empty
  styles.css     styling
test/            node:test suites and synthetic fixtures
```

## License

MIT
