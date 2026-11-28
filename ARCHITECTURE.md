# Architecture

How the project is built, in what language, and how to run it.

- [Language and runtime](#language-and-runtime)
- [Layers and data flow](#layers-and-data-flow)
- [Modules](#modules)
- [What lives on disk](#what-lives-on-disk)
- [HTTP API](#http-api)
- [Security model](#security-model)
- [Invariants](#invariants)
- [Running it](#running-it)
- [Changing it](#changing-it)

## Language and runtime

**JavaScript, ES modules, on Node.js 22.19 or newer. Zero dependencies, no build
step, no transpiler.**

There is no `npm install` in the critical path: the repository runs as-is after a
clone. That is a deliberate constraint, not an accident.

- **No dependencies** — the tool deletes files on your behalf. Every line that
  can touch your disk should be code you can read in one sitting, and a supply
  chain you cannot audit has no business in a delete path.
- **No build step** — the source that runs is the source in the repository, so
  what you read is what executed.
- **Node 22.19+** — needed for stable `node:test`, `fetch` and the ESM loader
  used directly (no bundler).
- **No ffmpeg** — media metadata is read by parsing the container's own boxes
  (§ Modules, `mp4.mjs`). Requiring a 100 MB native binary to read a duration
  would be a poor trade.

The browser side is plain HTML, CSS and DOM APIs. No framework, and no UI library
either: the confirmation dialog is about eighty lines in `web/confirm.js`. A
third-party modal would be a dependency in the one place that deletes files.

## Layers and data flow

```
                 ┌──────────────┐
  terminal ─────▶│   cli.mjs    │  parse args, pick a command
                 └──────┬───────┘
                        │
        ┌───────────────┼────────────────┐
        ▼               ▼                ▼
 ┌────────────┐  ┌────────────┐  ┌──────────────┐
 │ dedup.mjs  │  │organize.mjs│  │  adopt.mjs   │
 │ analysis   │─▶│ state +    │  │ import an    │
 │            │  │ renames    │  │ old layout   │
 └─────┬──────┘  └─────┬──────┘  └──────┬───────┘
       │               │                │
       ▼               ▼                ▼
 ┌────────────┐  ┌──────────────────────────┐
 │ mp4.mjs    │  │ .vdc/state.json          │
 │inventory.mjs│ │ .vdc/review/<group>/     │
 │paths.mjs   │  │ .vdc/trash/<group>/      │
 └────────────┘  └────────────┬─────────────┘
                              │
                     ┌────────▼─────────┐
   browser ◀─────────│   server.mjs     │
   (web/)            │ http + actions   │
                     └──────────────────┘
```

**The flow in one pass.**

1. `dedup.mjs` lists the media root, probes each file's header, and produces one
   analysis object: files with duration and resolution, groups, graded
   possibilities, duration clusters, empty files.
2. `organize.mjs` turns those groups into **state** and renames each copy from the
   media root into `.vdc/review/<groupId>/`. It never copies bytes and never
   deletes.
3. `server.mjs` reads that state and serves it to `web/`. Every action goes back
   through the server, which mutates the state file and answers with the fresh
   state, so the interface never invents what it displays.
4. `state.json` is the single source of truth. Restarting loses nothing, and the
   file is plain JSON you can read.

The active folder is **session state, not a startup argument**. `vdc serve` may
start with none; `POST /api/open` sets it, and everything afterwards resolves
against it. Recent folders live in `~/.vdc/config.json` (overridable with
`VDC_CONFIG_DIR`), never inside the media folder.

The analysis is a **pure function of the filesystem**, and the interface is a
**pure function of the state**. That split is why the destructive part is small
and reviewable.

## Modules

| File | Responsibility | Touches your files |
| --- | --- | --- |
| `src/cli.mjs` | Argument parsing, command dispatch, progress output | no |
| `src/config.mjs` | Recent folders and picker starting points | no |
| `src/native-picker.mjs` | Opens the OS folder dialog (Windows, macOS, Linux) | no |
| `src/dedup.mjs` | The three criteria, graded possibilities, duration clusters | reads |
| `src/mp4.mjs` | ISO base media parsing: `mvhd` duration, `tkhd` resolution | reads |
| `src/inventory.mjs` | Root listing, state paths, small range reads | reads |
| `src/paths.mjs` | Path containment guard, symlink resolution | no |
| `src/organize.mjs` | Review folders, state read/write, settling a group | renames |
| `src/adopt.mjs` | Imports a legacy `_duplicados/` layout | renames |
| `src/server.mjs` | HTTP, range streaming, delete / undo / empty trash | renames, unlinks |
| `web/index.html` | Page shell, injects the action token | no |
| `web/app.js` | Rendering, player, stop, delete, undo, counters | no |
| `web/confirm.js` | Promise-based confirmation modal replacing window.confirm | no |
| `web/styles.css` | Styling | no |

Only `organize.mjs`, `adopt.mjs` and `server.mjs` write anything, and all three
go through `paths.mjs` first.

### Why covers are generated in the browser

A cover needs a decoded frame, and decoding normally means ffmpeg — a 100 MB
binary this project refuses to require. The browser can already decode video, so
the page loads the file, seeks a second in, draws that frame on a canvas and
posts the JPEG back. The server keeps it under `.vdc/thumbs/`, keyed by
name+size+mtime, so a file is only decoded once. Generation is lazy and driven by
an IntersectionObserver: covers for groups you never scroll to are never made.

### Why `mp4.mjs` exists

An ISO base media file is a tree of boxes: 4-byte size, 4-byte type, payload.
Duration lives in `moov → mvhd` (`duration / timescale`), display size in
`moov → trak → tkhd` as two 16.16 fixed-point numbers at the end of the payload.

The parser walks the box list, **seeks over `mdat`** instead of reading it, and
returns after `moov`. Probing a 4 GB file therefore costs a handful of small
reads. It also stops at the first inconsistent box, which is exactly what a
truncated download looks like — that is how a partial file is detected rather
than being grouped as if it were whole.

## What lives on disk

Everything the tool keeps is inside the media root, in one directory:

```
<media-root>/
  your videos…
  .vdc/
    state.json              single source of truth
    review/<group-id>/      every copy of a group, side by side
      <file>
      NOTES.txt             evidence for that group, readable offline
    trash/<group-id>/       deleted-but-undoable files
    thumbs/<sha1>.jpg       covers generated by the browser, keyed by name+size+mtime
    report.txt              written by `vdc report`
```

Deleting `.vdc/` forgets the review. Videos in `review/` would be left where they
are, so remove the folder only when you are done deciding.

`state.json` holds `groups` (each with `members` carrying `location: "review" |
"root"`), `trash`, an accumulated `freedBytes`, and a timestamp. Nothing else is
persisted — no database, no cache to invalidate.

## HTTP API

Served on loopback only. JSON in, JSON out.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/` | The page, with the action token injected |
| `GET` | `/app.js`, `/styles.css` | Static assets |
| `GET` | `/api/session` | Active folder, recent folders, starting points, scan state |
| `GET` | `/api/browse?path=` | Sub-folders of a path, with a video count each |
| `GET` | `/api/state` | Groups, trash and counters |
| `GET` | `/api/scan` | Progress of the running or last scan |
| `POST` | `/api/pick-folder` | Opens the operating system folder dialog, returns the chosen path |
| `POST` | `/api/delete-bulk` | `{items:[{groupId,name}], permanent}` — removes several copies at once |
| `POST` | `/api/diagnose` | `{groupId,name}` — why a file will not play, as facts |
| `GET` | `/api/thumb` | The cached cover for one file, or 404 when none exists |
| `POST` | `/api/thumb` | `{groupId,name,dataUrl}` — stores a cover generated by the browser |
| `POST` | `/api/open` | `{path}` — make a folder the active one |
| `POST` | `/api/scan` | Start an analysis of the active folder, in the background |
| `GET` | `/media/<groupId>/<name>` | The video, with byte-range support |
| `POST` | `/api/delete` | `{groupId, name, permanent?}` |
| `POST` | `/api/undo` | `{groupId, name}` |
| `POST` | `/api/empty-trash` | Permanently removes the trash contents |
| `POST` | `/api/report` | Writes `report.txt` into `.vdc/` |

`POST /api/delete` has two modes with different consequences:

- **default** — renames the file into `.vdc/trash/`, pushes a trash entry, and
  returns `undone: {groupId, name}` so the interface can offer Undo.
- **`permanent: true`** — unlinks the file, adds its size to `freedBytes`, and
  returns `undone: null`. There is deliberately nothing to undo.

Both then apply the settling rule (§ Invariants) and answer with the complete new
state, so the page re-renders from the server's truth.

`GET /media/...` answers `200` with the whole file, or `206` with
`Content-Range` for a `Range` request. Without `206`, seeking inside a multi-
gigabyte file does not work in the browser.

## Security model

The tool deletes files, so the default posture assumes a mistake is possible.

| Risk | Control |
| --- | --- |
| Reachable from the network | Binds `127.0.0.1` only |
| Path traversal | Every request path resolved against the root; `..`, absolute paths and out-of-root symlinks refused (`paths.mjs`) |
| Another website driving the API | Mutating requests require a per-launch token in `x-vdc-token`; the custom header forces a preflight the server never answers |
| Browsing becoming writing | The picker may list anywhere the account can read — that is what choosing a folder means — but every mutation is resolved against the active folder only |
| A page opening OS dialogs | `/api/pick-folder` needs the action token, so only the served page can trigger a dialog |
| Accidental destruction | Delete defaults to a trash folder with Undo; permanent delete needs an explicit `permanent: true` **and** a browser confirmation naming the file and its size |
| Unreadable file silently grouped | Probe failures produce `duration: null`; the file is listed, never grouped |
| Partial download treated as whole | The box walk stops at the first inconsistent box |

## Invariants

Rules the code enforces, and the reasons they exist:

1. **One file belongs to at most one group.** A file recommended for keeping can
   never be moved as a victim of another group. Moving it would leave its own
   group with no copy in the media folder.
2. **A group may hold N copies.** Nothing assumes a pair.
3. **A group reduced to one copy settles.** The survivor returns to the media
   folder and the group leaves the review list. No file is ever stranded in a
   review folder.
4. **Zero-byte files are never duplicates of each other.** They all share the
   SHA-256 of the empty string; grouping them would label unrelated videos as
   identical.
5. **A duration of zero cannot build a cluster.** `mvhd` carried no usable time.
6. **Near duplicates need duration *and* resolution *and* a size band.** Rounding
   a duration alone groups unrelated short clips.
7. **Undo is offered only when it exists.** A permanent delete returns
   `undone: null` and the interface shows no undo affordance.

## Running it

### Requirements

Node.js 22.19 or newer. Nothing else.

### Start without arguments

```bash
vdc serve
```

Opens the interface with no folder chosen; the menu bar lets you browse to one
and press **Scan folder**.

### Get it

```bash
git clone https://github.com/infcle/video-duplicate-cleaner.git
cd video-duplicate-cleaner
node src/cli.mjs --help
```

Optional, to have `vdc` on your PATH:

```bash
npm link
```

### Use it

```bash
# 1. see what it would do
vdc organize /path/to/videos --dry-run

# 2. move duplicates into review folders
vdc organize /path/to/videos

# 3. review and delete in the browser
vdc serve /path/to/videos
```

`vdc serve` prints the URL (random free port by default). Pick one:

```bash
vdc serve /path/to/videos --port 4700
```

Then, in the interface: click a copy to play it, `Stop` to release it, `Trash` to
delete with undo, `Delete` to delete for good after a confirmation, `Empty trash`
to reclaim the space held by the trash.

Other commands:

```bash
vdc status /path/to/videos     # what is under review
vdc report /path/to/videos     # write .vdc/report.txt
vdc adopt  /path/to/videos     # import a legacy _duplicados layout
```

### Tests

```bash
npm test                       # 33 tests
node --test test/dedup.test.mjs
```

The suites build their own synthetic media in a temp directory, so nothing
depends on real footage and the run leaves no artifacts behind.

### A note on the same volume

Organizing and trashing are **renames**, so they are instant and cost no space.
Deleting permanently is the only operation that frees bytes. If your media lives
on an external drive (exFAT, for instance), keep the review folder on that same
drive or the renames become copies.

## Changing it

Where to go for the usual changes:

| Goal | Start at |
| --- | --- |
| Loosen or tighten near-duplicate matching | `DEFAULTS` in `src/dedup.mjs` |
| Add a container format | `VIDEO_EXTENSIONS` in `src/inventory.mjs`, then the parser in `src/mp4.mjs` |
| Support another codec's metadata | `src/mp4.mjs` (`probeVideo`) |
| Change what the interface shows | `web/app.js` (`buildGroup`, `renderCounters`) |
| Add an action | `src/server.mjs` route + `web/app.js` caller |
| Change the trash behaviour | `src/server.mjs` (`/api/delete`) and `src/organize.mjs` |

Keep the split intact: analysis stays read-only, the server owns mutation, and
`paths.mjs` guards every path that reaches the filesystem.
