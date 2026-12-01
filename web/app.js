// Interface controller.
//
// Three views share one active folder: a dashboard that opens by asking for it,
// the duplicate review, and the classification. All state comes from the server;
// this file renders it and posts actions back.
const TOKEN = document.querySelector('meta[name="vdc-token"]').content;

const AXES = ["content", "source", "resolution", "orientation", "length"];
const AXES_LABELS = { content: "Content", source: "Source", resolution: "Resolution", orientation: "Orientation", length: "Length" };
const AXES_VALUES = {
  content: ["sin-categoria"],
  source: ["phone", "recorder", "channel", "telegram-id", "trimmed", "other", "unknown"],
  resolution: ["4K", "1440p", "1080p", "720p", "SD", "unknown"],
  orientation: ["landscape", "portrait", "square", "unknown"],
  length: ["clip", "short", "medium", "long", "unknown"],
};

const state = {
  root: null,
  groups: [],
  stats: null,
  scan: null,
  recentRoots: [],
  startingPoints: [],
  filter: "",
  kind: "",
  lastDeleted: null,
  exclusions: { files: 0, groups: 0 },
  view: "dashboard",
};

const classification = { running: false, phase: null, done: 0, total: 0, entries: [], tags: [], error: null };
const cView = { filter: "", group: "source", tag: null };
const picker = { path: null, parent: null, entries: [], videosHere: 0, busy: false };

const $ = (id) => document.getElementById(id);
const el = {
  root: $("root"),
  counters: $("counters"),
  tabs: $("tabs"),
  folderButton: $("folder-button"),
  folderName: $("folder-name"),
  welcome: $("welcome"),
  welcomeChoose: $("welcome-choose"),
  dashboardBody: $("dashboard-body"),
  dashboardCards: $("dashboard-cards"),
  dashDuplicatesNote: $("dash-duplicates-note"),
  dashDistribution: $("dash-distribution"),
  dashScan: $("dash-scan"),
  dashClassify: $("dash-classify"),
  scanStatus: $("scan-status"),
  scanFill: $("scan-fill"),
  scanText: $("scan-text"),
  classifyStatus: $("classify-status"),
  classifyFill: $("classify-fill"),
  classifyText: $("classify-text"),
  groups: $("groups"),
  q: $("q"),
  kind: $("kind"),
  empty: $("empty"),
  emptyTrash: $("empty-trash"),
  cQ: $("c-q"),
  cGroup: $("c-group"),
  cBody: $("c-body"),
  cEmpty: $("c-empty"),
  tagBar: $("tag-bar"),
  classifyRun: $("classify-run"),
  toast: $("toast"),
  toastText: $("toast-text"),
  toastUndo: $("toast-undo"),
  picker: $("picker"),
  pickerClose: $("picker-close"),
  pickerRecent: $("picker-recent"),
  pickerPath: $("picker-path"),
  pickerUp: $("picker-up"),
  pickerGo: $("picker-go"),
  pickerList: $("picker-list"),
  pickerSelect: $("picker-select"),
  pickerNote: $("picker-note"),
};

// ------------------------------------------------------------------- helpers

const mb = (bytes) => (typeof bytes === "number" ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : "?");
const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(2)} GB`;
const secs = (value) => {
  if (!(value >= 1)) return null;
  const total = Math.round(value);
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, "0")}s`;
};
const dayOf = (ms) => (typeof ms === "number" ? new Date(ms).toISOString().slice(0, 10) : null);

function baseName(path) {
  if (typeof path !== "string" || path === "") return "";
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  const name = parts[parts.length - 1];
  return name === "" ? trimmed : name;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", "x-vdc-token": TOKEN, ...(options.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message ?? `request failed (${response.status})`);
  return body;
}

function showToast(text, undoable, kind = null) {
  el.toastText.textContent = text;
  el.toastUndo.classList.toggle("hidden", !undoable || state.lastDeleted === null);
  el.toast.classList.remove("hidden", "ok", "err");
  if (kind !== null) el.toast.classList.add(kind);
  if (showToast.timer) clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => el.toast.classList.add("hidden"), undoable ? 12000 : 5000);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Finds the DOM rows for these items by walking the rendered rows, not by
 * building a selector: file names can contain quotes and backslashes, and a
 * crafted selector would silently match the wrong row.
 */
function rowsFor(items) {
  const keys = new Set(items.map((item) => selectionKey(item.groupId, item.name)));
  return [...el.groups.querySelectorAll(".file")].filter((row) => keys.has(row.dataset.key));
}

/** Puts the rows into the "working on it" state so a slow disk never looks stuck. */
function markPending(items) {
  for (const row of rowsFor(items)) row.classList.add("deleting");
}

/** Plays the leaving animation and resolves once it has finished. */
async function animateRowsAway(items) {
  const rows = rowsFor(items);
  for (const row of rows) {
    row.classList.remove("deleting");
    row.classList.add("removing");
  }
  if (rows.length > 0) await wait(240);
}

// ---------------------------------------------------------------------- views

function setView(view) {
  state.view = view;
  for (const tab of el.tabs.querySelectorAll(".tab")) {
    tab.setAttribute("aria-selected", String(tab.dataset.view === view));
  }
  $("view-dashboard").classList.toggle("hidden", view !== "dashboard");
  $("view-duplicates").classList.toggle("hidden", view !== "duplicates");
  $("view-classification").classList.toggle("hidden", view !== "classification");
  // Only the controls of the visible view live in the sticky header, so it never
  // shows options that do not apply.
  $("controls-duplicates").classList.toggle("hidden", view !== "duplicates");
  $("controls-classification").classList.toggle("hidden", view !== "classification");
  if (view === "classification" && classification.entries.length === 0) loadClassification();
}

function renderCounters() {
  const stats = state.stats ?? { groups: 0, files: 0, trashed: 0, trashedBytes: 0, reviewBytes: 0, freedBytes: 0 };
  el.counters.innerHTML = "";
  const entries = [
    { label: "groups", value: stats.groups },
    { label: "files", value: stats.files },
    { label: "in review", value: gb(stats.reviewBytes) },
    { label: "in trash", value: `${stats.trashed} · ${gb(stats.trashedBytes)}` },
    { label: "freed", value: gb(stats.freedBytes ?? 0), cls: "freed" },
  ];
  for (const entry of entries) {
    const node = document.createElement("div");
    node.className = `counter ${entry.cls ?? ""}`;
    // A value that just changed gets a short highlight, so the effect of an
    // action is visible in the header and not only where the file was.
    if (previousCounters.has(entry.label) && previousCounters.get(entry.label) !== entry.value) {
      node.classList.add("bump");
    }
    previousCounters.set(entry.label, entry.value);
    node.innerHTML = "<b></b><span></span>";
    node.querySelector("b").textContent = entry.value;
    node.querySelector("span").textContent = entry.label;
    el.counters.append(node);
  }
  el.emptyTrash.disabled = stats.trashed === 0;
  el.emptyTrash.textContent = stats.trashed === 0 ? "Trash empty" : `Empty trash (${gb(stats.trashedBytes)})`;
}

const previousCounters = new Map();

function renderMenu() {
  el.folderName.textContent = state.root === null ? "Choose…" : baseName(state.root);
  el.folderButton.title = state.root ?? "Choose the folder to review";
  el.root.textContent = state.root ?? "No folder selected";
}

// ------------------------------------------------------------------ dashboard

function renderDashboard() {
  const hasRoot = state.root !== null;
  el.welcome.classList.toggle("hidden", hasRoot);
  el.dashboardBody.classList.toggle("hidden", !hasRoot);
  if (!hasRoot) return;

  const stats = state.stats ?? {};
  const classified = classification.entries.length;

  el.dashboardCards.innerHTML = "";
  const cards = [
    { label: "Videos in folder", value: classified > 0 ? String(classified) : "—" },
    { label: "Duplicate groups", value: String(stats.groups ?? 0) },
    { label: "Files under review", value: String(stats.files ?? 0) },
    { label: "Space in review", value: gb(stats.reviewBytes ?? 0) },
    { label: "Waiting in trash", value: gb(stats.trashedBytes ?? 0) },
    { label: "Freed for good", value: gb(stats.freedBytes ?? 0) },
  ];
  for (const card of cards) {
    const node = document.createElement("div");
    node.className = "card";
    node.innerHTML = "<b></b><span></span>";
    node.querySelector("b").textContent = card.value;
    node.querySelector("span").textContent = card.label;
    el.dashboardCards.append(node);
  }

  el.dashDuplicatesNote.textContent =
    (stats.groups ?? 0) === 0
      ? "No groups yet. Scan the folder to look for duplicates."
      : `${stats.groups} groups with ${stats.files} files waiting for your decision.`;

  renderScanStatus();
  renderClassifyStatus();
  renderDistribution();
}

function renderScanStatus() {
  const scan = state.scan;
  const phaseLabel = (phase) => PHASE_LABELS[phase] ?? phase ?? "working";
  const panel = $("rescan-status");
  const fill = $("rescan-fill");
  const text = $("rescan-text");
  const busy = Boolean(scan && (scan.running || scan.phase === "done" || scan.phase === "error"));

  if (!scan || !busy) {
    el.scanStatus.hidden = true;
    if (panel !== null) panel.hidden = true;
    $("rescan").disabled = state.root === null;
    $("rescan").textContent = "Scan again";
    return;
  }

  const total = scan.total > 1 ? scan.total : 0;
  const percent = scan.running ? (total > 0 ? Math.min(100, Math.round((scan.done / total) * 100)) : 3) : 100;
  const color = scan.running ? "var(--acc)" : scan.phase === "error" ? "var(--bad)" : "var(--ok)";
  const label = scan.running
    ? `${phaseLabel(scan.phase)}${total > 0 ? ` ${scan.done}/${total}` : "…"}${scan.elapsedMs ? ` · ${elapsed(scan.elapsedMs)}` : ""}`
    : scan.phase === "error"
      ? `failed: ${scan.error}`
      : `done · ${scan.groups} groups`;

  el.scanStatus.hidden = false;
  el.scanFill.style.width = `${percent}%`;
  el.scanFill.style.background = color;
  el.scanText.textContent = label;

  if (panel !== null) {
    panel.hidden = false;
    fill.style.width = `${percent}%`;
    fill.style.background = color;
    text.textContent = label;
  }
  $("rescan").disabled = scan.running || state.root === null;
  $("rescan").textContent = scan.running ? "Scanning…" : "Scan again";
}

function renderClassifyStatus() {
  if (classification.running) {
    el.classifyStatus.hidden = false;
    const total = classification.total > 0 ? classification.total : 0;
    el.classifyFill.style.width = total > 0 ? `${Math.min(100, Math.round((classification.done / total) * 100))}%` : "3%";
    el.classifyFill.style.background = "var(--acc)";
    el.classifyText.textContent = `classify ${classification.done}/${total}`;
    el.dashClassify.disabled = true;
    el.classifyRun.disabled = true;
    return;
  }
  el.dashClassify.disabled = false;
  el.classifyRun.disabled = false;
  if (classification.error) {
    el.classifyStatus.hidden = false;
    el.classifyFill.style.width = "100%";
    el.classifyFill.style.background = "var(--bad)";
    el.classifyText.textContent = `failed: ${classification.error}`;
    return;
  }
  if (classification.entries.length === 0) {
    el.classifyStatus.hidden = true;
    return;
  }
  el.classifyStatus.hidden = false;
  el.classifyFill.style.width = "100%";
  el.classifyFill.style.background = "var(--ok)";
  el.classifyText.textContent = `${classification.entries.length} videos classified`;
}

function countBy(axis) {
  const counts = new Map();
  for (const entry of classification.entries) {
    const value = entry.classification.axes[axis] ?? "unknown";
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const order = AXES_VALUES[axis] ?? [];
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => {
      const ia = order.indexOf(a.value);
      const ib = order.indexOf(b.value);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.value.localeCompare(b.value);
    });
}

function renderDistribution() {
  el.dashDistribution.innerHTML = "";
  if (classification.entries.length === 0) {
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = "Not classified yet. Classify the folder to see where each video belongs.";
    el.dashDistribution.append(note);
    return;
  }
  for (const axis of AXES) {
    const block = document.createElement("div");
    block.className = "dist-block";
    const title = document.createElement("h4");
    title.textContent = AXES_LABELS[axis];
    block.append(title);
    const max = Math.max(1, ...countBy(axis).map((row) => row.count));
    for (const row of countBy(axis)) {
      const line = document.createElement("div");
      line.className = "dist-row";
      line.innerHTML = `<span class="dist-value"></span><span class="dist-bar"><i></i></span><span class="dist-count"></span>`;
      line.querySelector(".dist-value").textContent = row.value;
      line.querySelector(".dist-count").textContent = row.count;
      line.querySelector("i").style.width = `${Math.round((row.count / max) * 100)}%`;
      block.append(line);
    }
    el.dashDistribution.append(block);
  }
}

// ------------------------------------------------------------------ duplicates

function metaOf(member) {
  return [mb(member.size), dayOf(member.mtimeMs), secs(member.duration), member.width ? `${member.width}x${member.height}` : null]
    .filter(Boolean)
    .join(" · ");
}

function buildGroup(group) {
  const section = document.createElement("section");
  section.className = "group";

  const title = document.createElement("h2");
  title.textContent = `${group.id} · ${group.members.length} ${group.members.length === 1 ? "copy" : "copies"}`;
  const tag = document.createElement("span");
  tag.className = `tag ${group.kind}`;
  tag.textContent = group.kind === "identical" ? "byte-identical" : "near duplicate";
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "ghost small";
  dismiss.textContent = "Not duplicates";
  dismiss.title = "Return every copy to the folder and never group these again";
  dismiss.addEventListener("click", () => excludeGroupAction(group, dismiss));
  title.append(tag, dismiss);

  const evidence = document.createElement("p");
  evidence.className = "evidence";
  evidence.textContent = group.evidence;

  const player = document.createElement("div");
  player.className = "player";

  const stage = document.createElement("div");
  stage.className = "stage";
  const video = document.createElement("video");
  video.preload = "none";
  video.playsInline = true;
  video.controls = true;
  video.muted = true; // comparing footage, not listening to it
  const now = document.createElement("div");
  now.className = "now";
  now.textContent = "Pick a copy to play it.";
  const controls = document.createElement("div");
  controls.className = "controls";
  const stop = document.createElement("button");
  stop.type = "button";
  stop.textContent = "Stop";
  stop.title = "Stop playback and release the file";
  stop.disabled = true;
  stop.addEventListener("click", () => stopPlayback(video, now, stop, section));
  controls.append(stop);
  const diagSlot = document.createElement("div");
  diagSlot.className = "diag-slot";
  stage.append(video, now, controls, diagSlot);

  const files = document.createElement("div");
  files.className = "files";

  for (const member of group.members) {
    const row = document.createElement("div");
    row.className = "file";
    const key = selectionKey(group.id, member.name);
    row.dataset.key = key;

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "file-check";
    check.checked = selection.has(key);
    check.title = "Select this file for a bulk action";
    check.addEventListener("click", (event) => event.stopPropagation());
    check.addEventListener("change", () => {
      if (check.checked) selection.add(key);
      else selection.delete(key);
      renderBulkBar();
    });

    const main = document.createElement("div");
    main.className = "file-main";
    const role = document.createElement("span");
    const isSuggested = member.name === group.suggestion;
    role.className = `role ${isSuggested ? "suggested" : "copy"}`;
    role.textContent = isSuggested ? "keep" : "copy";
    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = member.name;
    const meta = document.createElement("span");
    meta.className = "file-meta";
    meta.textContent = metaOf(member);

    // The real location on disk, so you can open it with a desktop player when
    // the browser refuses the codec.
    const path = document.createElement("span");
    path.className = "file-path";
    path.hidden = !showPaths;
    const pathText = document.createElement("span");
    pathText.textContent = member.path ?? "(path unknown)";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "path-copy";
    copy.textContent = "Copy path";
    copy.addEventListener("click", async (event) => {
      event.stopPropagation();
      try {
        await navigator.clipboard.writeText(member.path ?? "");
        showToast("Path copied to the clipboard.", false);
      } catch {
        showToast(`Path: ${member.path ?? "unknown"}`, false);
      }
    });
    path.append(pathText, copy);

    main.append(role, name, meta, path);
    main.addEventListener("click", () => play(group, member, section));

    const actions = document.createElement("div");
    actions.className = "file-actions";
    const trash = document.createElement("button");
    trash.type = "button";
    trash.textContent = "Trash";
    trash.title = "Move this file to the trash. You can undo it.";
    trash.addEventListener("click", () => deleteMember(group, member, trash, false));
    const notDup = document.createElement("button");
    notDup.type = "button";
    notDup.className = "ghost";
    notDup.textContent = "Not a dup";
    notDup.title = "This file is not a duplicate: send it back to the folder and stop asking about it";
    notDup.addEventListener("click", () => excludeMember(group, member, notDup));

    const purge = document.createElement("button");
    purge.type = "button";
    purge.className = "danger";
    purge.textContent = "Delete";
    purge.title = "Delete this file permanently. This cannot be undone.";
    purge.addEventListener("click", () => deleteMember(group, member, purge, true));
    actions.append(notDup, trash, purge);

    row.append(check, main, actions);
    files.append(row);
  }

  player.append(stage, files);
  section.append(title, evidence, player);

  // Lazy: the cover is only generated once the group is actually on screen, and
  // only for the first copy, since every copy of a group is the same video.
  // Nothing is read at all while covers are switched off.
  const first = group.members[0];
  if (first !== undefined && showCovers) {
    if (typeof IntersectionObserver === "function") {
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.disconnect();
          void generateAndStore(group, first, video);
        }
      }, { rootMargin: "200px" });
      observer.observe(section);
    } else {
      void generateAndStore(group, first, video);
    }
  }

  return section;
}

function play(group, member, section) {
  const video = section.querySelector("video");
  const now = section.querySelector(".now");
  const stop = section.querySelector(".controls button");
  now.classList.remove("err");
  now.textContent = `Loading ${member.name}…`;
  const diagSlot = section.querySelector(".diag-slot");
  if (diagSlot !== null) diagSlot.innerHTML = "";
  video.dataset.name = member.name;
  video.src = `/media/${encodeURIComponent(group.id)}/${encodeURIComponent(member.name)}`;
  stop.disabled = false;
  const started = video.play();
  if (started && started.catch) started.catch(() => { now.textContent = `${member.name} — ready, press play.`; });
  video.onloadedmetadata = () => {
    const duration = isFinite(video.duration) ? secs(video.duration) : "?";
    now.textContent = `${member.name} — ${duration} · ${video.videoWidth}x${video.videoHeight}`;
  };
  video.onerror = () => {
    now.classList.add("err");
    now.textContent = `This browser cannot play ${member.name}.`;
    if (diagSlot !== null) void diagnose(group, member, diagSlot);
  };
}

function stopPlayback(video, now, stop) {
  video.pause();
  video.removeAttribute("src");
  video.load();
  stop.disabled = true;
  now.classList.remove("err");
  now.textContent = "Stopped. The file is released.";
}

function renderDuplicates() {
  el.groups.innerHTML = "";
  renderBulkBar();
  const term = state.filter.trim().toLowerCase();
  const visible = state.groups.filter((group) => {
    if (state.kind && group.kind !== state.kind) return false;
    if (!term) return true;
    return `${group.id} ${group.members.map((member) => member.name).join(" ")}`.toLowerCase().includes(term);
  });
  for (const group of visible) el.groups.append(buildGroup(group));

  el.empty.classList.toggle("hidden", visible.length !== 0);
  if (visible.length === 0) {
    el.empty.textContent =
      state.root === null
        ? "Choose a folder to begin."
        : state.groups.length === 0
          ? "No review groups yet. Press “Scan folder” on Home."
          : "No group matches this filter.";
  }
}

async function deleteMember(group, member, button, permanent) {
  if (permanent) {
    const confirmed = await vdcConfirm({
      title: "Delete this file permanently?",
      message: member.name,
      details: [
        `${mb(member.size)} will be freed at once.`,
        "This cannot be undone: the file does not go to the trash.",
        `Path: ${member.path ?? "unknown"}`,
      ],
      confirmLabel: "Delete permanently",
      danger: true,
    });
    if (!confirmed) return;
  }
  button.disabled = true;
  const label = button.textContent;
  button.textContent = permanent ? "Deleting…" : "Trashing…";
  markPending([{ groupId: group.id, name: member.name }]);
  try {
    const result = await api("/api/delete", {
      method: "POST",
      body: JSON.stringify({ groupId: group.id, name: member.name, permanent }),
    });
    // The row leaves with an animation before the list is rebuilt, so the result
    // is visible instead of the file simply vanishing between two frames.
    await animateRowsAway([{ groupId: group.id, name: member.name }]);
    state.lastDeleted = result.undone ?? null;
    state.groups = result.groups;
    state.stats = result.stats;
    const settledNote = result.settled ? ` ${result.settled.name} returned to the media folder.` : "";
    showToast(
      permanent
        ? `Deleted ${member.name} for good (${mb(member.size)} freed).${settledNote}`
        : `Moved ${member.name} to the trash.${settledNote}`,
      !permanent,
      "ok",
    );
    renderAll();
  } catch (error) {
    renderDuplicates();
    button.disabled = false;
    button.textContent = label;
    showToast(`Could not delete: ${error.message}`, false, "err");
  }
}

async function undo() {
  if (state.lastDeleted === null) return;
  try {
    const result = await api("/api/undo", {
      method: "POST",
      body: JSON.stringify({ groupId: state.lastDeleted.groupId, name: state.lastDeleted.name }),
    });
    state.groups = result.groups;
    state.stats = result.stats;
    state.lastDeleted = null;
    showToast(`Restored ${result.restored}.`, false);
    renderAll();
  } catch (error) {
    showToast(`Could not restore: ${error.message}`, false);
  }
}

async function emptyTrash() {
  const stats = state.stats ?? { trashed: 0, trashedBytes: 0 };
  if (stats.trashed === 0) return;
  const confirmed = await vdcConfirm({
    title: "Empty the trash?",
    message: `${stats.trashed} file(s) will be removed for good, freeing ${gb(stats.trashedBytes)}.`,
    details: ["Files in the trash cannot be restored after this.", "The media folder itself is not touched."],
    confirmLabel: `Delete ${stats.trashed} file(s)`,
    danger: true,
  });
  if (!confirmed) return;
  try {
    const result = await api("/api/empty-trash", { method: "POST", body: "{}" });
    state.stats = result.stats;
    state.lastDeleted = null;
    showToast(`Freed ${gb(result.freed)} — ${result.removed} file(s) gone for good.`, false, "ok");
    renderAll();
  } catch (error) {
    showToast(`Could not empty the trash: ${error.message}`, false);
  }
}

// -------------------------------------------------------------- classification

function renderTagBar() {
  el.tagBar.innerHTML = "";
  if (classification.tags.length === 0) {
    el.tagBar.hidden = true;
    return;
  }
  el.tagBar.hidden = false;
  const label = document.createElement("span");
  label.className = "section-label";
  label.textContent = "Tags";
  el.tagBar.append(label);

  for (const item of classification.tags) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `chip${cView.tag === item.tag ? " on" : ""}`;
    chip.textContent = `${item.tag} (${item.count})`;
    chip.addEventListener("click", () => {
      cView.tag = cView.tag === item.tag ? null : item.tag;
      renderClassification();
    });
    el.tagBar.append(chip);
  }
}

function renderClassification() {
  renderTagBar();
  el.cBody.innerHTML = "";

  if (classification.entries.length === 0) {
    el.cEmpty.classList.remove("hidden");
    el.cEmpty.textContent = classification.running
      ? "Classifying…"
      : "Classify the folder to see where each video belongs.";
    return;
  }
  el.cEmpty.classList.add("hidden");

  const term = cView.filter.trim().toLowerCase();
  const rows = classification.entries.filter((entry) => {
    if (cView.tag !== null && !entry.tags.includes(cView.tag)) return false;
    if (!term) return true;
    return `${entry.name} ${entry.tags.join(" ")}`.toLowerCase().includes(term);
  });

  const keyOf = (entry) => {
    if (cView.group === "tag") return entry.tags.length > 0 ? entry.tags[0] : "untagged";
    return entry.classification.axes[cView.group] ?? "unknown";
  };

  const buckets = new Map();
  for (const entry of rows) {
    const key = keyOf(entry);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(entry);
  }

  const order = cView.group === "tag" ? null : AXES_VALUES[cView.group] ?? [];
  const keys = [...buckets.keys()].sort((a, b) => {
    if (order === null) return String(a).localeCompare(String(b));
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return String(a).localeCompare(String(b));
  });

  for (const key of keys) {
    const list = buckets.get(key);
    const section = document.createElement("section");
    section.className = "c-section";
    const head = document.createElement("h3");
    head.textContent = `${key} · ${list.length}`;
    section.append(head);

    const table = document.createElement("div");
    table.className = "c-table";
    for (const entry of list.sort((a, b) => (b.size ?? 0) - (a.size ?? 0))) table.append(buildClassRow(entry));
    section.append(table);
    el.cBody.append(section);
  }

  if (keys.length === 0) {
    el.cEmpty.classList.remove("hidden");
    el.cEmpty.textContent = "No video matches this filter.";
  }
}

function buildClassRow(entry) {
  const row = document.createElement("div");
  row.className = "c-row";

  const main = document.createElement("div");
  main.className = "c-main";
  const name = document.createElement("span");
  name.className = "file-name";
  name.textContent = entry.name;
  const meta = document.createElement("span");
  meta.className = "file-meta";
  meta.textContent = [mb(entry.size), secs(entry.duration), entry.width ? `${entry.width}x${entry.height}` : null]
    .filter(Boolean)
    .join(" · ");

  // Where the file actually lives, so it can be opened with a desktop player or
  // found in Explorer without guessing.
  const path = document.createElement("span");
  path.className = "file-path";
  path.hidden = !showPaths;
  const pathText = document.createElement("span");
  pathText.textContent = entry.path ?? "(path unknown)";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "path-copy";
  copy.textContent = "Copy path";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(entry.path ?? "");
      showToast("Path copied to the clipboard.", false, "ok");
    } catch {
      showToast(`Path: ${entry.path ?? "unknown"}`, false);
    }
  });
  path.append(pathText, copy);

  main.append(name, meta, path);

  const axes = document.createElement("div");
  axes.className = "c-axes";
  for (const axis of AXES) {
    const select = document.createElement("select");
    select.title = `Override ${AXES_LABELS[axis]}`;
    const values = [...new Set([...AXES_VALUES[axis], entry.classification.axes[axis]])];
    for (const value of values) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      if (value === entry.classification.axes[axis]) option.selected = true;
      select.append(option);
    }
    select.classList.toggle("overridden", entry.classification.overridden.includes(axis));
    select.addEventListener("change", () => saveManual(entry, { axes: { [axis]: select.value } }));
    axes.append(select);
  }

  const tags = document.createElement("div");
  tags.className = "c-tags";
  for (const tag of entry.tags) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip on";
    chip.textContent = tag;
    chip.title = "Remove tag";
    chip.addEventListener("click", () => saveManual(entry, { tags: entry.tags.filter((value) => value !== tag) }));
    tags.append(chip);
  }
  const input = document.createElement("input");
  input.type = "text";
  input.className = "tag-input";
  input.placeholder = "+ tag";
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const value = input.value.trim();
    if (value === "") return;
    input.value = "";
    saveManual(entry, { tags: [...entry.tags, value] });
  });
  tags.append(input);

  row.append(main, axes, tags);
  return row;
}

async function saveManual(entry, patch) {
  try {
    const result = await api("/api/classify/manual", {
      method: "POST",
      body: JSON.stringify({ name: entry.name, ...patch }),
    });
    if (result.entry !== null) {
      entry.classification = result.entry.classification;
      entry.tags = result.entry.tags;
    }
    classification.tags = result.tags;
    renderClassification();
    renderDistribution();
  } catch (error) {
    showToast(`Could not save: ${error.message}`, false);
  }
}

async function loadClassification() {
  try {
    const data = await api("/api/classify");
    classification.running = data.running;
    classification.phase = data.phase;
    classification.done = data.done;
    classification.total = data.total;
    classification.error = data.error;
    classification.entries = data.entries ?? [];
    classification.tags = data.tags ?? [];
    renderClassifyStatus();
    renderClassification();
    renderDistribution();
    if (classification.running) pollClassify();
  } catch (error) {
    showToast(`Could not load the classification: ${error.message}`, false);
  }
}

let classifyPoll = null;
function pollClassify() {
  if (classifyPoll !== null) return;
  classifyPoll = setInterval(async () => {
    try {
      const data = await api("/api/classify");
      const wasRunning = classification.running;
      classification.running = data.running;
      classification.phase = data.phase;
      classification.done = data.done;
      classification.total = data.total;
      classification.error = data.error;
      classification.entries = data.entries ?? [];
      classification.tags = data.tags ?? [];
      renderClassifyStatus();
      renderActivity();
      renderClassification();
      if (wasRunning && !data.running) {
        clearInterval(classifyPoll);
        classifyPoll = null;
        renderDistribution();
        renderDashboard();
      }
    } catch {
      clearInterval(classifyPoll);
      classifyPoll = null;
    }
  }, 800);
}

async function startClassify() {
  if (state.root === null) {
    showToast("Choose a folder first.", false);
    return;
  }
  try {
    await api("/api/classify", { method: "POST", body: "{}" });
    classification.running = true;
    classification.error = null;
    renderClassifyStatus();
    pollClassify();
  } catch (error) {
    showToast(`Could not start the classification: ${error.message}`, false);
  }
}

// ----------------------------------------------------------------------- scan

async function startScan() {
  if (state.root === null) return;

  // Disable before the request: the first poll would only arrive 800ms later,
  // and until then a second click looked like it did nothing.
  for (const button of [$("rescan"), $("dash-scan")]) {
    if (button !== null) button.disabled = true;
  }
  const rescan = $("rescan");
  const restore = rescan === null ? "" : rescan.textContent;
  if (rescan !== null) rescan.textContent = "Starting…";
  showToast("Scan started. You can keep using the interface.", false);

  try {
    const result = await api("/api/scan", { method: "POST", body: "{}" });
    state.scan = result.scan;
    renderActivity();
    renderScanStatus();
    pollScan();
  } catch (error) {
    showToast(`Could not start the scan: ${error.message}`, false, "err");
    if (rescan !== null) {
      rescan.disabled = false;
      rescan.textContent = restore;
    }
    $("dash-scan").disabled = false;
  }
}

let scanPoll = null;
function pollScan() {
  if (scanPoll !== null) return;
  scanPoll = setInterval(async () => {
    try {
      const scan = await api("/api/scan");
      const wasRunning = state.scan?.running ?? false;
      state.scan = scan;
      renderActivity();
      renderScanStatus();
      el.dashScan.disabled = scan.running;
      if (wasRunning && !scan.running) {
        clearInterval(scanPoll);
        scanPoll = null;
        showToast(
          scan.phase === "error"
            ? `Scan failed: ${scan.error}`
            : `Scan finished: ${scan.groups} groups in ${elapsed(scan.elapsedMs ?? 0)}.`,
          false,
          scan.phase === "error" ? "err" : "ok",
        );
        await refresh();
      }
    } catch {
      clearInterval(scanPoll);
      scanPoll = null;
    }
  }, 800);
}

// --------------------------------------------------------------------- picker

const samePath = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

function renderPicker() {
  el.pickerPath.value = picker.path ?? "";
  el.pickerUp.disabled = picker.parent === null;
  el.pickerList.innerHTML = "";

  if (picker.entries.length === 0) {
    const li = document.createElement("li");
    li.className = "picker-note";
    li.style.padding = "0.9rem";
    li.textContent = "No sub-folders here.";
    el.pickerList.append(li);
  }

  for (const entry of picker.entries) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    const name = document.createElement("span");
    name.className = "dir-name";
    name.textContent = entry.name;
    const videos = document.createElement("span");
    videos.className = `dir-videos${entry.videos === 0 ? " none" : ""}`;
    videos.textContent = entry.videos === 0 ? "no videos" : `${entry.videos} videos`;
    button.append(name, videos);
    button.addEventListener("click", () => openPicker(entry.path));
    li.append(button);
    el.pickerList.append(li);
  }

  el.pickerNote.textContent =
    picker.videosHere > 0 ? `${picker.videosHere} videos directly in this folder` : "No videos directly in this folder";
  el.pickerSelect.disabled = picker.path === null || picker.busy;

  el.pickerRecent.innerHTML = "";
  const shortcuts = state.recentRoots.length > 0 ? state.recentRoots : state.startingPoints.map((point) => point.path);
  for (const path of shortcuts) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.textContent = samePath(path, state.root) ? `${baseName(path)} · current` : baseName(path) || path;
    chip.title = path;
    chip.addEventListener("click", () => openPicker(path));
    el.pickerRecent.append(chip);
  }
  if (shortcuts.length === 0) {
    const note = document.createElement("span");
    note.className = "picker-note";
    note.textContent = "No recent folders yet.";
    el.pickerRecent.append(note);
  }
}

async function openPicker(path) {
  el.picker.classList.remove("hidden");
  picker.busy = true;
  renderPicker();
  if (typeof path === "string" && path.trim() !== "") el.pickerNote.textContent = "Opening…";
  try {
    const result = await api(`/api/browse?path=${encodeURIComponent(path ?? "")}`);
    picker.path = result.path;
    picker.parent = result.parent;
    picker.entries = result.entries;
    picker.videosHere = result.videosHere;
  } catch (error) {
    showToast(`Could not open that folder: ${error.message}`, false);
  } finally {
    picker.busy = false;
    renderPicker();
  }
}

const closePicker = () => el.picker.classList.add("hidden");

async function chooseFolder(path) {
  try {
    const result = await api("/api/open", { method: "POST", body: JSON.stringify({ path }) });
    state.root = result.root;
    state.groups = result.groups;
    state.stats = result.stats;
    state.recentRoots = result.recentRoots ?? state.recentRoots;
    state.scan = result.scan ?? state.scan;
    state.lastDeleted = null;
    classification.entries = [];
    classification.tags = [];
    classification.running = false;
    closePicker();
    renderAll();
    setView("dashboard");
  } catch (error) {
    showToast(`Could not use that folder: ${error.message}`, false);
  }
}

// --------------------------------------------------------------------- render

function renderAll() {
  renderMenu();
  renderActivity();
  renderCounters();
  renderDashboard();
  renderExclusions();
  renderDuplicates();
  renderClassification();
}

async function refresh() {
  const [session, data] = await Promise.all([api("/api/session"), api("/api/state")]);
  state.root = session.root;
  state.recentRoots = session.recentRoots ?? [];
  state.startingPoints = session.startingPoints ?? [];
  state.groups = data.groups ?? [];
  state.stats = data.stats ?? null;
  state.exclusions = data.exclusions ?? state.exclusions;
  state.scan = session.scan ?? data.scan ?? null;
  renderAll();
  if (state.scan?.running) pollScan();
}

// ---------------------------------------------------------------------- wiring

el.tabs.addEventListener("click", (event) => {
  const tab = event.target.closest(".tab");
  if (tab !== null) setView(tab.dataset.view);
});
el.q.addEventListener("input", () => {
  state.filter = el.q.value;
  renderDuplicates();
});
el.kind.addEventListener("change", () => {
  state.kind = el.kind.value;
  renderDuplicates();
});
el.cQ.addEventListener("input", () => {
  cView.filter = el.cQ.value;
  renderClassification();
});
el.cGroup.addEventListener("change", () => {
  cView.group = el.cGroup.value;
  renderClassification();
});
el.emptyTrash.addEventListener("click", emptyTrash);
el.toastUndo.addEventListener("click", undo);
el.folderButton.addEventListener("click", () => openPicker(state.root ?? ""));
el.welcomeChoose.addEventListener("click", () => openPicker(""));
el.dashScan.addEventListener("click", startScan);
el.dashClassify.addEventListener("click", startClassify);
el.classifyRun.addEventListener("click", startClassify);
el.pickerClose.addEventListener("click", closePicker);
el.picker.addEventListener("click", (event) => {
  if (event.target === el.picker) closePicker();
});
el.pickerUp.addEventListener("click", () => {
  if (picker.parent !== null) openPicker(picker.parent);
});
el.pickerGo.addEventListener("click", () => openPicker(el.pickerPath.value.trim()));
el.pickerPath.addEventListener("keydown", (event) => {
  if (event.key === "Enter") openPicker(el.pickerPath.value.trim());
});
el.pickerSelect.addEventListener("click", () => {
  if (picker.path !== null) chooseFolder(picker.path);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !el.picker.classList.contains("hidden")) closePicker();
});

setView("dashboard");
refresh().catch((error) => {
  document.body.insertAdjacentHTML("afterbegin", `<p style="color:#f87171;padding:1rem">${error.message}</p>`);
});

// --------------------------------------------------------------- content rules

const rules = { list: [], custom: false, loaded: false };

function renderRules() {
  const list = $("rules-list");
  list.innerHTML = "";
  rules.list.forEach((rule, index) => {
    const row = document.createElement("div");
    row.className = "rule-row";

    const name = document.createElement("input");
    name.className = "rule-name";
    name.value = rule.category;
    name.addEventListener("change", () => {
      rules.list[index].category = name.value.trim();
    });

    const words = document.createElement("input");
    words.className = "rule-words";
    words.value = rule.patterns.join(", ");
    words.title = "Comma separated keywords";
    words.addEventListener("change", () => {
      rules.list[index].patterns = words.value
        .split(",")
        .map((word) => word.trim())
        .filter((word) => word !== "");
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.textContent = "✕";
    remove.title = "Remove this rule";
    remove.addEventListener("click", () => {
      rules.list.splice(index, 1);
      renderRules();
    });

    row.append(name, words, remove);
    list.append(row);
  });

  $("rules-note").textContent = rules.custom
    ? "Using the rules saved in this folder."
    : "Using the built-in defaults. Save to keep your own version in this folder.";
}

async function loadRules() {
  try {
    const data = await api("/api/content-rules");
    rules.list = data.rules ?? [];
    rules.custom = data.custom ?? false;
    rules.loaded = true;
    renderRules();
  } catch (error) {
    showToast(`Could not load the content rules: ${error.message}`, false);
  }
}

async function saveRulesAndReclassify() {
  try {
    const data = await api("/api/content-rules", {
      method: "POST",
      body: JSON.stringify({ rules: rules.list.filter((rule) => rule.category && rule.patterns.length > 0) }),
    });
    rules.list = data.rules;
    rules.custom = true;
    renderRules();
    showToast("Rules saved. Classify again to apply them.", false);
  } catch (error) {
    showToast(`Could not save the rules: ${error.message}`, false);
  }
}

$("rules-toggle").addEventListener("click", async () => {
  const panel = $("rules-panel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden") && !rules.loaded) await loadRules();
});

$("rules-save").addEventListener("click", saveRulesAndReclassify);

$("rules-add").addEventListener("click", () => {
  const category = $("rules-new-name").value.trim();
  const patterns = $("rules-new-words")
    .value.split(",")
    .map((word) => word.trim())
    .filter((word) => word !== "");
  if (category === "" || patterns.length === 0) {
    showToast("A rule needs a category and at least one keyword.", false);
    return;
  }
  rules.list.unshift({ category, patterns });
  $("rules-new-name").value = "";
  $("rules-new-words").value = "";
  renderRules();
});

// ------------------------------------------------------------- native picker

// The browser cannot hand back an absolute path, so the server opens the
// operating system's own dialog on this machine and returns what was chosen.
$("picker-native").addEventListener("click", async () => {
  const button = $("picker-native");
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Waiting for the system dialog…";
  const late = setTimeout(() => {
    showToast("The dialog may be behind this window — check the taskbar.", false);
  }, 2500);
  try {
    const result = await api("/api/pick-folder", { method: "POST", body: "{}" });
    if (result.cancelled) return;
    picker.path = result.path;
    picker.parent = null;
    picker.entries = [];
    picker.videosHere = 0;
    await openPicker(result.path);
  } catch (error) {
    showToast(
      error.message.includes("no folder dialog")
        ? "This system has no folder dialog: type or paste the path below."
        : `Could not open the dialog: ${error.message}`,
      false,
    );
  } finally {
    clearTimeout(late);
    button.disabled = false;
    button.textContent = label;
  }
});

// --------------------------------------------------------- selection + bulk

const selection = new Set();

// Paths are on by default: knowing where a file lives is half the information
// you need to decide about it. The choice is remembered either way.
const PATHS_KEY = "vdc.paths";
let showPaths = (() => {
  try {
    const stored = window.localStorage.getItem(PATHS_KEY);
    return stored === null ? true : stored === "1";
  } catch {
    return true;
  }
})();

function persistPaths() {
  try {
    window.localStorage.setItem(PATHS_KEY, showPaths ? "1" : "0");
  } catch {
    // an unremembered preference is better than a broken page
  }
}

// Generating a cover reads part of the video, and the drive may be slow, so the
// choice belongs to the user and is remembered between visits.
const COVERS_KEY = "vdc.covers";
let showCovers = (() => {
  try {
    const stored = window.localStorage.getItem(COVERS_KEY);
    return stored === null ? true : stored === "1";
  } catch {
    return true; // private mode or storage disabled: fall back to showing them
  }
})();

function persistCovers() {
  try {
    window.localStorage.setItem(COVERS_KEY, showCovers ? "1" : "0");
  } catch {
    // not being able to remember the choice is not worth failing over
  }
}

const selectionKey = (groupId, name) => `${groupId}\u0000${name}`;

function visibleGroups() {
  const term = state.filter.trim().toLowerCase();
  return state.groups.filter((group) => {
    if (state.kind && group.kind !== state.kind) return false;
    if (!term) return true;
    return `${group.id} ${group.members.map((member) => member.name).join(" ")}`.toLowerCase().includes(term);
  });
}

function renderBulkBar() {
  const count = selection.size;
  $("bulk-count").textContent = count === 0 ? "none selected" : `${count} selected`;
  $("bulk-trash").disabled = count === 0;
  $("bulk-delete").disabled = count === 0;
  const shown = visibleGroups().flatMap((group) => group.members.map((member) => selectionKey(group.id, member.name)));
  const allShownSelected = shown.length > 0 && shown.every((key) => selection.has(key));
  $("select-all").checked = allShownSelected;
  $("select-all").indeterminate = !allShownSelected && shown.some((key) => selection.has(key));
}

function selectedItems() {
  return [...selection].map((key) => {
    const [groupId, name] = key.split("\u0000");
    return { groupId, name };
  });
}

async function bulkDelete(permanent) {
  const items = selectedItems();
  if (items.length === 0) return;

  // Warn when the selection removes every copy of a group: that deletes the
  // video outright, not just a duplicate.
  const byGroup = new Map();
  for (const item of items) byGroup.set(item.groupId, (byGroup.get(item.groupId) ?? 0) + 1);
  const emptyGroups = [...byGroup.entries()].filter(([groupId, count]) => {
    const group = state.groups.find((entry) => entry.id === groupId);
    return group !== undefined && count >= group.members.length;
  });

  const verb = permanent ? "Delete permanently" : "Move to the trash";
  const details = [];
  if (permanent) details.push(`Frees ${mb(discardableBytes(items))} at once.`);
  else details.push("You can undo this while the files stay in the trash.");
  if (permanent) details.push("This cannot be undone.");
  if (emptyGroups.length > 0) {
    details.push(
      `Warning: ${emptyGroups.length} group(s) lose every copy, so those videos disappear completely: ${emptyGroups
        .map(([groupId]) => groupId)
        .join(", ")}`,
    );
  }

  const confirmed = await vdcConfirm({
    title: `${verb}?`,
    message: `${items.length} selected file(s).`,
    details,
    confirmLabel: verb,
    danger: permanent,
  });
  if (!confirmed) return;

  markPending(items);
  try {
    const result = await api("/api/delete-bulk", {
      method: "POST",
      body: JSON.stringify({ items, permanent }),
    });
    await animateRowsAway(items);
    state.groups = result.groups;
    state.stats = result.stats;
    selection.clear();
    const freedNote = permanent ? ` ${mb(result.freed)} freed.` : "";
    const failNote = result.failed > 0 ? ` ${result.failed} could not be removed.` : "";
    showToast(
      `${result.removed} file(s) ${permanent ? "deleted" : "moved to the trash"}.${freedNote}${failNote}`,
      false,
      result.failed > 0 ? "err" : "ok",
    );
    renderAll();
    renderBulkBar();
  } catch (error) {
    renderDuplicates();
    showToast(`Bulk action failed: ${error.message}`, false, "err");
  }
}

$("select-all").addEventListener("change", (event) => {
  const shown = visibleGroups().flatMap((group) => group.members.map((member) => selectionKey(group.id, member.name)));
  if (event.target.checked) for (const key of shown) selection.add(key);
  else for (const key of shown) selection.delete(key);
  renderDuplicates();
  renderBulkBar();
});

$("bulk-trash").addEventListener("click", () => bulkDelete(false));
$("bulk-delete").addEventListener("click", () => bulkDelete(true));

$("paths-toggle").addEventListener("change", (event) => {
  showPaths = event.target.checked;
  persistPaths();
  syncPathToggles();
  renderDuplicates();
  renderClassification();
});

$("c-paths-toggle").addEventListener("change", (event) => {
  showPaths = event.target.checked;
  persistPaths();
  syncPathToggles();
  renderDuplicates();
  renderClassification();
});

/** Both views share one preference, so the two switches always agree. */
function syncPathToggles() {
  const label = showPaths ? "Paths on" : "Paths off";
  $("paths-toggle").checked = showPaths;
  $("c-paths-toggle").checked = showPaths;
  $("paths-label").textContent = label;
  $("c-paths-label").textContent = label;
}

syncPathToggles();

// ---------------------------------------------------------------- diagnosis

async function diagnose(group, member, container) {
  container.innerHTML = "";
  const box = document.createElement("div");
  box.className = "diagnosis";
  box.textContent = "Checking why this file does not play…";
  container.append(box);
  try {
    const facts = await api("/api/diagnose", {
      method: "POST",
      body: JSON.stringify({ groupId: group.id, name: member.name }),
    });
    box.innerHTML = "";

    const title = document.createElement("strong");
    title.textContent = facts.problems.length === 0 ? "The file itself looks fine" : "What is wrong with this file";
    box.append(title);

    const pathLine = document.createElement("code");
    pathLine.textContent = facts.path;
    box.append(pathLine);

    if (facts.problems.length > 0) {
      const list = document.createElement("ul");
      for (const problem of facts.problems) {
        const item = document.createElement("li");
        item.textContent = problem;
        list.append(item);
      }
      box.append(list);
    }

    const details = document.createElement("span");
    details.textContent = [
      `exists: ${facts.exists ? "yes" : "no"}`,
      `readable: ${facts.readable ? "yes" : "no"}`,
      `size: ${mb(facts.size)}`,
      `duration: ${facts.duration ? secs(facts.duration) : "unreadable"}`,
      `resolution: ${facts.width ? `${facts.width}x${facts.height}` : "unreadable"}`,
      `header: ${facts.parseable ? "ok" : "not parseable"}`,
    ].join(" · ");
    box.append(details);

    if (facts.problems.length === 0) {
      const hint = document.createElement("span");
      hint.textContent = "The browser cannot decode this codec. Open the file with a desktop player using the path above.";
      box.append(hint);
    }
  } catch (error) {
    box.textContent = `Could not read the diagnostics: ${error.message}`;
  }
}

/** Total bytes of the selected members, used in the bulk confirmation. */
function discardableBytes(items) {
  let total = 0;
  for (const item of items) {
    const group = state.groups.find((entry) => entry.id === item.groupId);
    const member = group?.members.find((entry) => entry.name === item.name);
    total += member?.size ?? 0;
  }
  return total;
}

// ------------------------------------------------------------------ thumbnails

// The browser already decodes video, so a cover does not need ffmpeg: load the
// file, seek a second in, draw that frame on a canvas. The result is cached on
// the server so the same file is only decoded once, which matters on a slow
// external drive holding a thousand videos.
const thumbCache = new Map();

function thumbnailFor(group, member) {
  return new Promise((resolve) => {
    const key = `${group.id}\u0000${member.name}`;
    if (thumbCache.has(key)) {
      resolve(thumbCache.get(key));
      return;
    }

    const probe = document.createElement("video");
    probe.preload = "auto";
    probe.muted = true;
    probe.playsInline = true;
    probe.crossOrigin = "same-origin";

    let finished = false;
    const done = (value) => {
      if (finished) return;
      finished = true;
      probe.removeAttribute("src");
      probe.load();
      thumbCache.set(key, value);
      resolve(value);
    };

    const timer = setTimeout(() => done(null), 12000);

    probe.onloadeddata = () => {
      // 10% in, so the frame is not a black intro card.
      const target = Number.isFinite(probe.duration) && probe.duration > 2 ? Math.min(probe.duration * 0.1, 30) : 0.5;
      probe.currentTime = target;
    };

    probe.onseeked = () => {
      try {
        const width = 320;
        const ratio = probe.videoHeight > 0 ? probe.videoHeight / probe.videoWidth : 9 / 16;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = Math.max(1, Math.round(width * ratio));
        const context = canvas.getContext("2d");
        context.drawImage(probe, 0, 0, canvas.width, canvas.height);
        clearTimeout(timer);
        done(canvas.toDataURL("image/jpeg", 0.72));
      } catch {
        clearTimeout(timer);
        done(null); // a tainted canvas or a codec the browser cannot draw
      }
    };

    probe.onerror = () => {
      clearTimeout(timer);
      done(null);
    };

    probe.src = `/media/${encodeURIComponent(group.id)}/${encodeURIComponent(member.name)}`;
  });
}

async function generateAndStore(group, member, video) {
  const key = `${group.id}\u0000${member.name}`;
  try {
    const cached = await fetch(`/api/thumb?groupId=${encodeURIComponent(group.id)}&name=${encodeURIComponent(member.name)}`);
    if (cached.ok) {
      const blob = await cached.blob();
      const url = URL.createObjectURL(blob);
      thumbCache.set(key, url);
      if (video.isConnected) video.poster = url;
      return;
    }
  } catch {
    // no cache yet: fall through and generate
  }

  const dataUrl = await thumbnailFor(group, member);
  if (dataUrl === null) {
    video.classList.add("no-poster");
    return;
  }
  if (video.isConnected) video.poster = dataUrl;
  // Persist in the background; failing to cache is not worth interrupting the user.
  void api("/api/thumb", {
    method: "POST",
    body: JSON.stringify({ groupId: group.id, name: member.name, dataUrl }),
  }).catch(() => {});
}

// ---------------------------------------------------------------- cover switch

function syncCoversSwitch() {
  const input = $("covers-toggle");
  input.checked = showCovers;
  $("covers-label").textContent = showCovers ? "Covers on" : "Covers off";
}

$("covers-toggle").addEventListener("change", (event) => {
  showCovers = event.target.checked;
  persistCovers();
  syncCoversSwitch();
  // Re-rendering drops the current video elements, so the posters disappear at
  // once instead of lingering on rows that were already painted.
  renderDuplicates();
});

syncCoversSwitch();

// ------------------------------------------------------------ activity strip

const PHASE_LABELS = {
  scan: "Listing files",
  probe: "Reading video headers",
  prefilter: "Comparing sizes",
  confirm: "Verifying identical files",
  move: "Moving copies into review",
  classify: "Classifying",
  done: "Finished",
  error: "Failed",
};

const elapsed = (ms) => {
  if (!(ms >= 1000)) return "0s";
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
};

/**
 * Shows whatever long job is running, in every view. Without this the only
 * feedback lived inside one view's toolbar, so a running scan was invisible as
 * soon as the user switched tabs.
 */
function renderActivity() {
  const strip = $("activity");
  if (strip === null) return;

  const scan = state.scan;
  const job = scan?.running
    ? { phase: scan.phase, done: scan.done, total: scan.total, elapsedMs: scan.elapsedMs ?? 0, root: scan.root }
    : classification.running
      ? { phase: "classify", done: classification.done, total: classification.total, elapsedMs: 0, root: state.root }
      : null;

  if (job === null) {
    strip.classList.add("hidden");
    return;
  }

  strip.classList.remove("hidden");
  const fill = $("activity-fill");
  const text = $("activity-text");
  const label = PHASE_LABELS[job.phase] ?? job.phase ?? "Working";
  const known = job.total > 1;

  if (known) {
    fill.classList.remove("indeterminate");
    fill.style.width = `${Math.min(100, Math.round((job.done / job.total) * 100))}%`;
  } else {
    // A job with no countable total still has to look alive.
    fill.classList.add("indeterminate");
  }

  const parts = [`<b>${label}</b>`];
  if (known) parts.push(`${job.done} / ${job.total}`);
  else parts.push("working…");
  if (job.elapsedMs > 0) parts.push(elapsed(job.elapsedMs));

  // A scan of a different folder is worth naming, or the numbers look wrong.
  if (job.root !== null && state.root !== null && job.root !== state.root) {
    parts.push(`in ${baseName(job.root)}`);
  }

  text.innerHTML = parts.join(" · ");
}

// ---------------------------------------------------------------- exclusions

async function excludeMember(group, member, button) {
  const confirmed = await vdcConfirm({
    title: "Not a duplicate?",
    message: member.name,
    details: [
      "The file goes back to the media folder, untouched.",
      "Future scans will not put it in this group again.",
      "Nothing is deleted. You can restore all decisions later.",
    ],
    confirmLabel: "It is not a duplicate",
  });
  if (!confirmed) return;

  button.disabled = true;
  try {
    const result = await api("/api/exclude", {
      method: "POST",
      body: JSON.stringify({ groupId: group.id, name: member.name }),
    });
    await animateRowsAway([{ groupId: group.id, name: member.name }]);
    state.groups = result.groups;
    state.stats = result.stats;
    state.exclusions = result.exclusions;
    showToast(`${member.name} returned to the folder and will not be compared again.`, false, "ok");
    renderAll();
  } catch (error) {
    button.disabled = false;
    showToast(`Could not exclude: ${error.message}`, false, "err");
  }
}

async function excludeGroupAction(group, button) {
  const confirmed = await vdcConfirm({
    title: "These are not duplicates?",
    message: `${group.members.length} files in ${group.id}.`,
    details: [
      "Every copy goes back to the media folder, untouched.",
      `Future scans will not group these ${group.members.length} files together again.`,
      "Nothing is deleted.",
    ],
    confirmLabel: "Not duplicates",
  });
  if (!confirmed) return;

  button.disabled = true;
  try {
    const result = await api("/api/exclude", { method: "POST", body: JSON.stringify({ groupId: group.id }) });
    state.groups = result.groups;
    state.stats = result.stats;
    state.exclusions = result.exclusions;
    showToast(`${group.id} dismissed: ${group.members.length} files back in the folder.`, false, "ok");
    renderAll();
  } catch (error) {
    button.disabled = false;
    showToast(`Could not dismiss: ${error.message}`, false, "err");
  }
}

async function restoreExclusions() {
  const confirmed = await vdcConfirm({
    title: "Restore all decisions?",
    message: "Files you marked as not duplicates will be compared again on the next scan.",
    details: ["Nothing is moved or deleted now.", "It only clears what the tool remembers."],
    confirmLabel: "Restore",
  });
  if (!confirmed) return;
  try {
    await api("/api/exclude/clear", { method: "POST", body: "{}" });
    state.exclusions = { files: 0, groups: 0 };
    showToast("Decisions cleared. Run a scan to compare those files again.", false, "ok");
    renderAll();
  } catch (error) {
    showToast(`Could not clear: ${error.message}`, false, "err");
  }
}

// A short line in the dashboard says how many questions were already answered,
// with a way back, so a decision is never a trap.
function renderExclusions() {
  const slot = $("exclusions-line");
  if (slot === null) return;
  const exclusions = state.exclusions ?? { files: 0, groups: 0 };
  const total = (exclusions.files ?? 0) + (exclusions.groups ?? 0);
  slot.innerHTML = "";
  if (total === 0) {
    slot.textContent = "Nothing marked as “not a duplicate” yet.";
    return;
  }
  const text = document.createElement("span");
  text.textContent = `${exclusions.files ?? 0} file(s) and ${exclusions.groups ?? 0} group(s) marked as not duplicates. `;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost small";
  button.textContent = "Restore all";
  button.addEventListener("click", restoreExclusions);
  slot.append(text, button);
}
