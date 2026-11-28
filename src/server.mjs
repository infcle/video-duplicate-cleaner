// Local HTTP server: the interface, the media stream and the actions.
//
// Security posture for a tool that deletes files on demand:
//   - bound to the loopback interface only
//   - every mutation is confined to the active folder, whatever was browsed
//   - mutating requests need a per-launch token in a custom header, which makes
//     the browser preflight them and blocks a random website from POSTing here
//   - nothing is destroyed by one click: delete moves to a trash folder
//
// The active folder is session state, not a startup argument, so the interface
// can offer a picker and a rescan without restarting the process.
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rememberRoot, readConfig, startingPoints } from "./config.mjs";
import { classify } from "./classify.mjs";
import { DEFAULT_RULES, hasCustomRules, loadRules, saveRules } from "./content-rules.mjs";
import { classifyRoot, normaliseTag, tagUniverse } from "./classify-job.mjs";
import { analyze } from "./dedup.mjs";
import { statePaths, VIDEO_EXTENSIONS } from "./inventory.mjs";
import { memberPath, organize, readState, settleGroup, trashPath, writeState } from "./organize.mjs";
import { canPickNatively, pickFolder } from "./native-picker.mjs";
import { resolveInside, UnsafePathError } from "./paths.mjs";

const WEB_DIR = fileURLToPath(new URL("../web/", import.meta.url));

const MIME = new Map([
  [".mp4", "video/mp4"],
  [".m4v", "video/mp4"],
  [".mov", "video/quicktime"],
  [".webm", "video/webm"],
  [".mkv", "video/x-matroska"],
  [".avi", "video/x-msvideo"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
]);

const json = (response, status, body) => {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  response.end(payload);
};

const fail = (response, status, code, message) => json(response, status, { error: { code, message } });

function statsOf(state) {
  const groups = state.groups.length;
  const files = state.groups.reduce((sum, group) => sum + group.members.length, 0);
  const trashed = state.trash.length;
  const trashedBytes = state.trash.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
  const reviewBytes = state.groups.reduce(
    (sum, group) => sum + group.members.reduce((inner, member) => inner + (member.size ?? 0), 0),
    0,
  );
  return { groups, files, trashed, trashedBytes, reviewBytes, freedBytes: state.freedBytes ?? 0 };
}

/** Serves a file with byte-range support so seeking works on huge videos. */
async function streamFile(request, response, path) {
  let info;
  try {
    info = await stat(path);
  } catch {
    return fail(response, 404, "not_found", "file not found");
  }
  const type = MIME.get(extname(path).toLowerCase()) ?? "application/octet-stream";
  const range = request.headers.range;

  if (!range) {
    response.writeHead(200, {
      "content-type": type,
      "content-length": info.size,
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    });
    createReadStream(path).pipe(response);
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (match === null) {
    response.writeHead(416, { "content-range": `bytes */${info.size}` });
    response.end();
    return;
  }
  const start = match[1] === "" ? null : Number(match[1]);
  const end = match[2] === "" ? null : Number(match[2]);

  let first;
  let last;
  if (start === null && end !== null) {
    first = Math.max(0, info.size - end); // suffix range: the last N bytes
    last = info.size - 1;
  } else {
    first = start ?? 0;
    last = end === null ? info.size - 1 : Math.min(end, info.size - 1);
  }
  if (Number.isNaN(first) || Number.isNaN(last) || first > last || first >= info.size) {
    response.writeHead(416, { "content-range": `bytes */${info.size}` });
    response.end();
    return;
  }

  response.writeHead(206, {
    "content-type": type,
    "content-length": last - first + 1,
    "content-range": `bytes ${first}-${last}/${info.size}`,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  });
  createReadStream(path, { start: first, end: last }).pipe(response);
}

async function readJsonBody(request, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { code: "BODY_TOO_LARGE" });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Directories under `path` plus how many videos each one holds directly. */
async function browseDirectory(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const directories = [];
  let videosHere = 0;
  for (const entry of entries) {
    if (entry.isFile()) {
      const dot = entry.name.lastIndexOf(".");
      if (dot !== -1 && VIDEO_EXTENSIONS.has(entry.name.slice(dot).toLowerCase())) videosHere += 1;
      continue;
    }
    if (!entry.isDirectory()) continue;
    const child = join(path, entry.name);
    let videos = 0;
    try {
      const inner = await readdir(child, { withFileTypes: true });
      for (const item of inner) {
        if (!item.isFile()) continue;
        const dot = item.name.lastIndexOf(".");
        if (dot !== -1 && VIDEO_EXTENSIONS.has(item.name.slice(dot).toLowerCase())) videos += 1;
      }
    } catch {
      videos = 0; // unreadable subfolder: listed, but claims nothing
    }
    directories.push({ name: entry.name, path: child, videos });
  }
  directories.sort((a, b) => b.videos - a.videos || a.name.localeCompare(b.name));
  const parent = dirname(path);
  return {
    path,
    parent: parent === path ? null : parent,
    videosHere,
    entries: directories,
  };
}

export async function startServer({
  root = null,
  port = 0,
  host = "127.0.0.1",
  nativePicker = true,
  // Injectable so a test can prove the route is wired without opening a real
  // dialog; production always uses the platform implementation.
  pickerDialog = pickFolder,
  // Request logging is off by default so tests stay quiet; the CLI turns it on
  // because "the button does nothing" is impossible to diagnose without it.
  logRequests = false,
} = {}) {
  const token = randomBytes(24).toString("hex");
  const session = { root: root === null ? null : resolve(root) };

  // One scan at a time; the interface polls this while it runs.
  const scan = {
    running: false,
    phase: null,
    done: 0,
    total: 0,
    root: null,
    startedAt: null,
    finishedAt: null,
    groups: 0,
    error: null,
  };

  // Classification is its own job: it reads every header once, reports progress
  // and keeps the result in memory for the interface to page through.
  const classification = {
    running: false,
    phase: null,
    done: 0,
    total: 0,
    root: null,
    startedAt: null,
    finishedAt: null,
    error: null,
    entries: [],
    cacheHits: 0,
    probed: 0,
  };

  const paths = () => statePaths(session.root);
  const requireRoot = () => {
    if (session.root === null) {
      const error = new Error("no active folder yet");
      error.code = "NO_ROOT";
      throw error;
    }
    return session.root;
  };

  async function runScan(target) {
    scan.running = true;
    scan.phase = "scan";
    scan.done = 0;
    scan.total = 1;
    scan.root = target;
    scan.startedAt = new Date().toISOString();
    scan.finishedAt = null;
    scan.error = null;
    scan.groups = 0;
    try {
      const analysis = await analyze(
        target,
        {},
        ({ phase, done, total }) => {
          scan.phase = phase;
          scan.done = done;
          scan.total = total;
        },
      );
      await organize(target, analysis, {
        apply: true,
        onProgress: ({ phase, done, total }) => {
          scan.phase = phase;
          scan.done = done;
          scan.total = total;
        },
      });
      scan.groups = analysis.groups.length;
      scan.phase = "done";
    } catch (error) {
      scan.error = error.message;
      scan.phase = "error";
    } finally {
      scan.running = false;
      scan.finishedAt = new Date().toISOString();
    }
  }

  async function runClassification(target) {
    classification.running = true;
    classification.phase = "classify";
    classification.done = 0;
    classification.total = 0;
    classification.root = target;
    classification.startedAt = new Date().toISOString();
    classification.finishedAt = null;
    classification.error = null;
    try {
      const state = await readState(target);
      const result = await classifyRoot(target, {
        overrides: state.classify?.overrides ?? {},
        tags: state.classify?.tags ?? {},
        onProgress: ({ phase, done, total }) => {
          classification.phase = phase;
          classification.done = done;
          classification.total = total;
        },
      });
      classification.entries = result.entries;
      classification.cacheHits = result.cacheHits;
      classification.probed = result.probed;
      classification.phase = "done";
    } catch (error) {
      classification.error = error.message;
      classification.phase = "error";
    } finally {
      classification.running = false;
      classification.finishedAt = new Date().toISOString();
    }
  }

  const server = createServer(async (request, response) => {
    const startedAt = Date.now();
    if (logRequests) {
      response.on("finish", () => {
        process.stderr.write(`  ${request.method} ${request.url} -> ${response.statusCode} (${Date.now() - startedAt}ms)\n`);
      });
    }
    // A request line such as "//api/state" is parsed as a protocol-relative
    // URL (host "api"), which would silently drop the real route. Collapsing
    // the leading slashes keeps routing predictable.
    const requestUrl = (request.url ?? "/").replace(/^\/+/, "/");
    const url = new URL(requestUrl, `http://${host}`);
    const route = url.pathname;

    try {
      // ---------------------------------------------------------------- static
      if (request.method === "GET" && (route === "/" || route === "/index.html")) {
        const template = await readFile(join(WEB_DIR, "index.html"), "utf8");
        const html = template.replace("__VDC_TOKEN__", token);
        response.writeHead(200, { "content-type": MIME.get(".html"), "cache-control": "no-store" });
        response.end(html);
        return;
      }
      if (request.method === "GET" && (route === "/app.js" || route === "/styles.css")) {
        const file = join(WEB_DIR, route.slice(1));
        const body = await readFile(file);
        response.writeHead(200, { "content-type": MIME.get(extname(file)), "cache-control": "no-store" });
        response.end(body);
        return;
      }

      // ------------------------------------------------------- session / folder
      if (route === "/api/session" && request.method === "GET") {
        const config = await readConfig();
        return json(response, 200, {
          root: session.root,
          recentRoots: config.recentRoots,
          startingPoints: startingPoints(),
          scan,
        });
      }

      if (route === "/api/browse" && request.method === "GET") {
        const target = url.searchParams.get("path");
        const base = target === null || target === "" ? startingPoints()[0].path : resolve(target);
        let info;
        try {
          info = statSync(base);
        } catch {
          return fail(response, 404, "not_found", `no such folder: ${base}`);
        }
        if (!info.isDirectory()) return fail(response, 400, "not_a_directory", `${base} is not a folder`);
        return json(response, 200, await browseDirectory(base));
      }

      // ---------------------------------------------------------------- api
      if (route === "/api/state" && request.method === "GET") {
        if (session.root === null) {
          return json(response, 200, { root: null, stats: statsOf({ groups: [], trash: [] }), groups: [], trash: [], scan });
        }
        const state = await readState(session.root);
        return json(response, 200, { root: session.root, stats: statsOf(state), groups: state.groups, trash: state.trash, scan });
      }

      if (route === "/api/scan" && request.method === "GET") {
        return json(response, 200, scan);
      }

      if (route === "/api/content-rules" && request.method === "GET") {
        if (session.root === null) return json(response, 200, { rules: DEFAULT_RULES, custom: false });
        return json(response, 200, { rules: await loadRules(session.root), custom: await hasCustomRules(session.root) });
      }

      if (route === "/api/classify" && request.method === "GET") {
        return json(response, 200, {
          running: classification.running,
          phase: classification.phase,
          done: classification.done,
          total: classification.total,
          root: classification.root,
          error: classification.error,
          entries: classification.entries,
          cacheHits: classification.cacheHits,
          probed: classification.probed,
          tags: session.root === null ? [] : tagUniverse((await readState(session.root)).classify?.tags ?? {}),
        });
      }

      // ------------------------------------------------------------- media out
      if (route.startsWith("/media/") && request.method === "GET") {
        if (session.root === null) return fail(response, 409, "no_root", "choose a folder first");
        const relative = decodeURIComponent(route.slice("/media/".length));
        const target = resolveInside(paths().review, relative);
        return streamFile(request, response, target);
      }

      if (route.startsWith("/api/") && request.method === "POST") {
        if (request.headers["x-vdc-token"] !== token) {
          return fail(response, 403, "bad_token", "missing or invalid action token");
        }

        // ------------------------------------------------------ native picker
        // Opens the operating system's folder dialog on this machine. The token
        // check above already keeps any other page from triggering it.
        if (route === "/api/pick-folder") {
          const guarded = pickerDialog === pickFolder;
          if (!nativePicker || (guarded && !canPickNatively())) {
            return fail(response, 501, "no_native_picker", "this system has no folder dialog: type the path instead");
          }
          try {
            const picked = await pickerDialog();
            if (picked === null) return json(response, 200, { cancelled: true, path: null });
            return json(response, 200, { cancelled: false, path: picked });
          } catch (error) {
            if (error.code === "PICKER_UNAVAILABLE") {
              return fail(response, 501, "no_native_picker", "this system has no folder dialog: type the path instead");
            }
            throw error;
          }
        }

        // -------------------------------------------------------------- open
        if (route === "/api/open") {
          const body = await readJsonBody(request);
          const target = typeof body.path === "string" ? resolve(body.path) : "";
          if (target === "") return fail(response, 400, "no_path", "a folder path is required");
          let info;
          try {
            info = statSync(target);
          } catch {
            return fail(response, 404, "not_found", `no such folder: ${target}`);
          }
          if (!info.isDirectory()) return fail(response, 400, "not_a_directory", `${target} is not a folder`);
          session.root = target;
          const recentRoots = await rememberRoot(target);
          const state = await readState(target);
          return json(response, 200, { root: target, recentRoots, stats: statsOf(state), groups: state.groups, trash: state.trash, scan });
        }

        // -------------------------------------------------------------- scan
        if (route === "/api/scan") {
          if (session.root === null) return fail(response, 409, "no_root", "choose a folder first");
          if (scan.running) return fail(response, 409, "already_scanning", "a scan is already running");
          void runScan(session.root);
          return json(response, 202, { started: true, root: session.root, scan });
        }

        const activeRoot = requireRoot();

        // ------------------------------------------------------ classification
        if (route === "/api/classify") {
          if (session.root === null) return fail(response, 409, "no_root", "choose a folder first");
          if (classification.running) return fail(response, 409, "already_classifying", "a classification is already running");
          void runClassification(session.root);
          return json(response, 202, { started: true, root: session.root });
        }

        // A manual correction may set any axis and/or replace the tag list.
        // Storing it in the state file is what makes it survive a rescan.
        if (route === "/api/classify/manual") {
          const body = await readJsonBody(request);
          if (typeof body.name !== "string" || body.name === "") return fail(response, 400, "no_name", "a file name is required");
          const state = await readState(activeRoot);
          state.classify = state.classify ?? { overrides: {}, tags: {} };
          state.classify.overrides = state.classify.overrides ?? {};
          state.classify.tags = state.classify.tags ?? {};

          if (body.axes !== undefined) {
            if (body.axes === null) {
              delete state.classify.overrides[body.name];
            } else {
              const cleaned = {};
              for (const axis of ["source", "resolution", "orientation", "length"]) {
                const value = body.axes[axis];
                if (typeof value === "string" && value.trim() !== "") cleaned[axis] = value.trim();
              }
              if (Object.keys(cleaned).length === 0) delete state.classify.overrides[body.name];
              else state.classify.overrides[body.name] = cleaned;
            }
          }

          if (Array.isArray(body.tags)) {
            const tags = [...new Set(body.tags.map(normaliseTag).filter((tag) => tag !== null))];
            if (tags.length === 0) delete state.classify.tags[body.name];
            else state.classify.tags[body.name] = tags;
          }

          state.updatedAt = new Date().toISOString();
          await writeState(activeRoot, state);

          // Recompute the row so the interface can show the effect immediately.
          const entry = classification.entries.find((item) => item.name === body.name);
          if (entry !== undefined) {
            entry.classification = classify(
              entry.name,
              { duration: entry.duration, width: entry.width, height: entry.height },
              state.classify.overrides[body.name] ?? null,
            );
            entry.tags = state.classify.tags[body.name] ?? [];
          }

          return json(response, 200, {
            name: body.name,
            entry: entry ?? null,
            tags: tagUniverse(state.classify.tags),
          });
        }


        // ------------------------------------------------------ content rules
        if (route === "/api/content-rules") {
          const body = await readJsonBody(request);
          if (!Array.isArray(body.rules)) return fail(response, 400, "bad_rules", "rules must be an array");
          const saved = await saveRules(activeRoot, body.rules);
          return json(response, 200, { rules: saved, custom: true });
        }

        // ------------------------------------------------------------ delete
        // Two modes with different consequences: the default moves the file to
        // the trash (undoable), `permanent` unlinks it and frees the space at
        // once. The client is the one that asks for confirmation.
        if (route === "/api/delete") {
          const body = await readJsonBody(request);
          const permanent = body.permanent === true;
          const state = await readState(activeRoot);
          const group = state.groups.find((entry) => entry.id === body.groupId);
          if (!group) return fail(response, 404, "no_group", `unknown group ${body.groupId}`);
          const member = group.members.find((entry) => entry.name === body.name);
          if (!member) return fail(response, 404, "no_member", `unknown member ${body.name}`);

          const from = memberPath(activeRoot, group, member);
          if (!existsSync(from)) return fail(response, 409, "gone", "the file is no longer there");

          if (permanent) {
            await rm(from, { force: true });
            state.freedBytes = (state.freedBytes ?? 0) + (member.size ?? 0);
          } else {
            await mkdir(join(paths().trash, group.id), { recursive: true });
            await rename(from, trashPath(activeRoot, group.id, member.name));
            state.trash.push({
              groupId: group.id,
              name: member.name,
              size: member.size,
              mtimeMs: member.mtimeMs,
              duration: member.duration,
              width: member.width,
              height: member.height,
              deletedAt: new Date().toISOString(),
            });
          }

          group.members = group.members.filter((candidate) => candidate.name !== member.name);

          let settled = null;
          if (group.members.length === 1) {
            settled = await settleGroup(activeRoot, state, group);
          } else if (group.members.length === 0) {
            state.groups = state.groups.filter((candidate) => candidate.id !== group.id);
          }

          state.updatedAt = new Date().toISOString();
          await writeState(activeRoot, state);
          return json(response, 200, {
            removed: member.name,
            permanent,
            undone: permanent ? null : { groupId: group.id, name: member.name },
            settled,
            stats: statsOf(state),
            groups: state.groups,
          });
        }

        // ------------------------------------------------------------- undo
        if (route === "/api/undo") {
          const body = await readJsonBody(request);
          const state = await readState(activeRoot);
          const index = state.trash.findIndex((entry) => entry.groupId === body.groupId && entry.name === body.name);
          if (index === -1) return fail(response, 404, "no_trash_entry", "that file is not in the trash");
          const entry = state.trash[index];
          const from = trashPath(activeRoot, entry.groupId, entry.name);

          const group = state.groups.find((candidate) => candidate.id === entry.groupId);
          if (group) {
            const to = join(paths().review, group.id, entry.name);
            await mkdir(join(paths().review, group.id), { recursive: true });
            await rename(from, to);
            group.members.push({
              name: entry.name,
              size: entry.size,
              mtimeMs: entry.mtimeMs,
              duration: entry.duration,
              width: entry.width,
              height: entry.height,
              location: "review",
            });
          } else {
            // The group closed; the file goes back to the media folder instead
            // of resurrecting a review folder nobody is looking at.
            const to = join(activeRoot, entry.name);
            if (existsSync(to)) return fail(response, 409, "occupied", "a file with that name is already in the media folder");
            await rename(from, to);
          }

          state.trash.splice(index, 1);
          state.updatedAt = new Date().toISOString();
          await writeState(activeRoot, state);
          return json(response, 200, { restored: entry.name, stats: statsOf(state), groups: state.groups });
        }

        // ------------------------------------------------------ empty trash
        if (route === "/api/empty-trash") {
          const state = await readState(activeRoot);
          let freed = 0;
          let removed = 0;
          for (const entry of state.trash) {
            const target = trashPath(activeRoot, entry.groupId, entry.name);
            try {
              await rm(target, { force: true });
              freed += entry.size ?? 0;
              removed += 1;
            } catch {
              // a locked file stays in the trash and stays listed
            }
          }
          state.trash = state.trash.filter((entry) => existsSync(trashPath(activeRoot, entry.groupId, entry.name)));
          await rm(paths().trash, { recursive: true, force: true }).catch(() => {});
          state.updatedAt = new Date().toISOString();
          await writeState(activeRoot, state);
          return json(response, 200, { removed, freed, stats: statsOf(state) });
        }

        // ------------------------------------------------------ save report
        if (route === "/api/report") {
          const state = await readState(activeRoot);
          const lines = [
            "video-duplicate-cleaner report",
            `root: ${activeRoot}`,
            `generated: ${new Date().toISOString()}`,
            "",
            `groups: ${state.groups.length}`,
            `files under review: ${state.groups.reduce((sum, group) => sum + group.members.length, 0)}`,
            `files in trash: ${state.trash.length}`,
            "",
          ];
          for (const group of state.groups) {
            lines.push(`${group.id} — ${group.kind} — suggested: ${group.suggestion}`);
            lines.push(`  ${group.evidence}`);
            for (const member of group.members) {
              lines.push(`    ${member.name}  ${typeof member.size === "number" ? (member.size / 1024 ** 2).toFixed(1) + " MB" : "?"}`);
            }
            lines.push("");
          }
          const target = join(paths().base, "report.txt");
          await mkdir(paths().base, { recursive: true });
          await writeFile(target, lines.join("\n"));
          return json(response, 200, { path: target });
        }
      }

      return fail(response, 404, "not_found", `no route ${request.method} ${route}`);
    } catch (error) {
      if (error instanceof UnsafePathError) return fail(response, 400, "unsafe_path", error.message);
      if (error.code === "NO_ROOT") return fail(response, 409, "no_root", error.message);
      if (error.code === "BODY_TOO_LARGE") return fail(response, 413, "body_too_large", "request body is too large");
      return fail(response, 500, "internal", error.message);
    }
  });

  await new Promise((resolve_, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve_);
  });

  const address = server.address();
  return {
    server,
    port: address.port,
    host,
    url: `http://${host}:${address.port}/`,
    getRoot: () => session.root,
    close: () => new Promise((resolve_) => server.close(resolve_)),
  };
}
