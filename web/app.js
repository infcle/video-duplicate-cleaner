// Interface controller: the folder menu, the picker, the review groups, one
// shared player per group, and the delete / undo / empty-trash actions.
const TOKEN = document.querySelector('meta[name="vdc-token"]').content;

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
};

const picker = { path: null, parent: null, entries: [], videosHere: 0, busy: false };

const el = {
  root: document.getElementById("root"),
  counters: document.getElementById("counters"),
  groups: document.getElementById("groups"),
  q: document.getElementById("q"),
  kind: document.getElementById("kind"),
  empty: document.getElementById("empty"),
  emptyTrash: document.getElementById("empty-trash"),
  toast: document.getElementById("toast"),
  toastText: document.getElementById("toast-text"),
  toastUndo: document.getElementById("toast-undo"),
  folderButton: document.getElementById("folder-button"),
  folderName: document.getElementById("folder-name"),
  scanButton: document.getElementById("scan-button"),
  scanStatus: document.getElementById("scan-status"),
  scanFill: document.getElementById("scan-fill"),
  scanText: document.getElementById("scan-text"),
  picker: document.getElementById("picker"),
  pickerClose: document.getElementById("picker-close"),
  pickerRecent: document.getElementById("picker-recent"),
  pickerPath: document.getElementById("picker-path"),
  pickerUp: document.getElementById("picker-up"),
  pickerGo: document.getElementById("picker-go"),
  pickerList: document.getElementById("picker-list"),
  pickerSelect: document.getElementById("picker-select"),
  pickerNote: document.getElementById("picker-note"),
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

// ---------------------------------------------------------------- menu + scan

function renderMenu() {
  el.folderName.textContent = state.root === null ? "Choose…" : baseName(state.root);
  el.folderButton.title = state.root ?? "Choose the folder to review";
  el.root.textContent = state.root ?? "No folder selected";
  el.scanButton.disabled = state.root === null || (state.scan?.running ?? false);
  el.scanButton.textContent = state.scan?.running ? "Scanning…" : "Scan folder";
}

function renderScan() {
  const scan = state.scan;
  if (!scan || (!scan.running && scan.phase !== "done" && scan.phase !== "error")) {
    el.scanStatus.hidden = true;
    return;
  }
  el.scanStatus.hidden = false;

  if (scan.running) {
    const total = scan.total > 1 ? scan.total : 0;
    const percent = total > 0 ? Math.min(100, Math.round((scan.done / total) * 100)) : 3;
    el.scanFill.style.width = `${percent}%`;
    el.scanText.textContent = `${scan.phase}${total > 0 ? ` ${scan.done}/${total}` : ""}`;
    return;
  }

  el.scanFill.style.width = "100%";
  if (scan.phase === "error") {
    el.scanText.textContent = `failed: ${scan.error}`;
    el.scanFill.style.background = "var(--bad)";
  } else {
    el.scanFill.style.background = "var(--ok)";
    el.scanText.textContent = `done · ${scan.groups} groups`;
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
      renderScan();
      renderMenu();
      if (wasRunning && !scan.running) {
        clearInterval(scanPoll);
        scanPoll = null;
        await refresh();
      }
    } catch {
      clearInterval(scanPoll);
      scanPoll = null;
    }
  }, 800);
}

async function startScan() {
  if (state.root === null) return;
  try {
    const result = await api("/api/scan", { method: "POST", body: "{}" });
    state.scan = result.scan;
    el.scanFill.style.background = "var(--acc)";
    renderScan();
    renderMenu();
    pollScan();
  } catch (error) {
    showToast(`Could not start the scan: ${error.message}`, false);
  }
}

// -------------------------------------------------------------------- picker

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
    button.dataset.path = entry.path;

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

  // Recent folders and drive/home shortcuts, so the common case is one click.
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

const samePath = (a, b) =>
  typeof a === "string" && typeof b === "string" && a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

async function openPicker(path) {
  el.picker.classList.remove("hidden");
  picker.busy = true;
  renderPicker();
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

function closePicker() {
  el.picker.classList.add("hidden");
}

async function chooseFolder(path) {
  try {
    const result = await api("/api/open", { method: "POST", body: JSON.stringify({ path }) });
    state.root = result.root;
    state.groups = result.groups;
    state.stats = result.stats;
    state.recentRoots = result.recentRoots ?? state.recentRoots;
    state.scan = result.scan ?? state.scan;
    state.lastDeleted = null;
    closePicker();
    renderAll();
    if (state.groups.length === 0) {
      el.empty.textContent = "No review groups yet. Press “Scan folder” to look for duplicates here.";
    }
  } catch (error) {
    showToast(`Could not use that folder: ${error.message}`, false);
  }
}

// ------------------------------------------------------------ review rendering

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
    node.innerHTML = `<b></b><span></span>`;
    node.querySelector("b").textContent = entry.value;
    node.querySelector("span").textContent = entry.label;
    el.counters.append(node);
  }
  el.emptyTrash.disabled = stats.trashed === 0;
  el.emptyTrash.textContent = stats.trashed === 0 ? "Trash empty" : `Empty trash (${gb(stats.trashedBytes)})`;
}

function metaOf(member) {
  return [mb(member.size), dayOf(member.mtimeMs), secs(member.duration), member.width ? `${member.width}x${member.height}` : null]
    .filter(Boolean)
    .join(" · ");
}

function buildGroup(group) {
  const section = document.createElement("section");
  section.className = "group";
  section.dataset.id = group.id;

  const title = document.createElement("h2");
  title.textContent = `${group.id} · ${group.members.length} ${group.members.length === 1 ? "copy" : "copies"}`;
  const tag = document.createElement("span");
  tag.className = `tag ${group.kind}`;
  tag.textContent = group.kind === "identical" ? "byte-identical" : "near duplicate";
  title.append(tag);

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
  // Muted by default: you are comparing the same footage, not listening to it,
  // and an unexpected blast of audio on the first click is never welcome.
  video.muted = true;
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
  stage.append(video, now, controls);

  const files = document.createElement("div");
  files.className = "files";

  for (const member of group.members) {
    const row = document.createElement("div");
    row.className = "file";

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
    main.append(role, name, meta);
    main.addEventListener("click", () => play(group, member, section));

    const actions = document.createElement("div");
    actions.className = "file-actions";

    const trash = document.createElement("button");
    trash.type = "button";
    trash.textContent = "Trash";
    trash.title = "Move this file to the trash. You can undo it.";
    trash.addEventListener("click", () => deleteMember(group, member, trash, false));

    const purge = document.createElement("button");
    purge.type = "button";
    purge.className = "danger";
    purge.textContent = "Delete";
    purge.title = "Delete this file permanently. This cannot be undone.";
    purge.addEventListener("click", () => deleteMember(group, member, purge, true));

    actions.append(trash, purge);
    row.append(main, actions);
    files.append(row);
  }

  player.append(stage, files);
  section.append(title, evidence, player);
  return section;
}

function play(group, member, section) {
  const video = section.querySelector("video");
  const now = section.querySelector(".now");
  const stop = section.querySelector(".controls button");
  now.classList.remove("err");
  now.textContent = `Loading ${member.name}…`;
  for (const row of section.querySelectorAll(".file")) row.classList.remove("playing");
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
    now.textContent = `This browser cannot play ${member.name} (unsupported codec). Open it with a desktop player.`;
  };
}

function stopPlayback(video, now, stop, section) {
  video.pause();
  video.removeAttribute("src");
  video.load();
  video.dataset.name = "";
  stop.disabled = true;
  for (const row of section.querySelectorAll(".file")) row.classList.remove("playing");
  now.classList.remove("err");
  now.textContent = "Stopped. The file is released.";
}

// -------------------------------------------------------------------- actions

async function deleteMember(group, member, button, permanent) {
  if (permanent) {
    const confirmed = window.confirm(
      `Delete permanently:\n\n${member.name}\n${mb(member.size)}\n\nThis cannot be undone and the space is freed at once.`,
    );
    if (!confirmed) return;
  }

  button.disabled = true;
  try {
    const result = await api("/api/delete", {
      method: "POST",
      body: JSON.stringify({ groupId: group.id, name: member.name, permanent }),
    });
    state.lastDeleted = result.undone ?? null;
    state.groups = result.groups;
    state.stats = result.stats;
    const settledNote = result.settled ? ` ${result.settled.name} returned to the media folder.` : "";
    if (permanent) {
      showToast(`Deleted ${member.name} for good (${mb(member.size)} freed).${settledNote}`, false);
    } else {
      showToast(`Moved ${member.name} to the trash.${settledNote}`, true);
    }
    renderAll();
  } catch (error) {
    showToast(`Could not delete: ${error.message}`, false);
    button.disabled = false;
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
  const confirmed = window.confirm(
    `Permanently delete ${stats.trashed} file(s) (${gb(stats.trashedBytes)})?\n\nThis cannot be undone.`,
  );
  if (!confirmed) return;
  try {
    const result = await api("/api/empty-trash", { method: "POST", body: "{}" });
    state.stats = result.stats;
    state.lastDeleted = null;
    showToast(`Freed ${gb(result.freed)} (${result.removed} files).`, false);
    renderAll();
  } catch (error) {
    showToast(`Could not empty the trash: ${error.message}`, false);
  }
}

let toastTimer = null;
function showToast(text, undoable) {
  el.toastText.textContent = text;
  el.toastUndo.classList.toggle("hidden", !undoable || state.lastDeleted === null);
  el.toast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add("hidden"), undoable ? 12000 : 5000);
}

// --------------------------------------------------------------------- render

function renderAll() {
  renderMenu();
  renderScan();
  renderCounters();
  el.groups.innerHTML = "";

  const term = state.filter.trim().toLowerCase();
  const visible = state.groups.filter((group) => {
    if (state.kind && group.kind !== state.kind) return false;
    if (!term) return true;
    return `${group.id} ${group.members.map((m) => m.name).join(" ")}`.toLowerCase().includes(term);
  });

  for (const group of visible) el.groups.append(buildGroup(group));

  const nothing = visible.length === 0;
  el.empty.classList.toggle("hidden", !nothing);
  if (nothing) {
    if (state.root === null) {
      el.empty.textContent = "Choose a folder to begin. Nothing is scanned until you ask.";
    } else if (state.groups.length === 0) {
      el.empty.textContent = "No review groups yet. Press “Scan folder” to look for duplicates here.";
    } else {
      el.empty.textContent = "No group matches this filter.";
    }
  }
}

async function refresh() {
  const [session, data] = await Promise.all([api("/api/session"), api("/api/state")]);
  state.root = session.root;
  state.recentRoots = session.recentRoots ?? [];
  state.startingPoints = session.startingPoints ?? [];
  state.groups = data.groups ?? [];
  state.stats = data.stats ?? null;
  state.scan = session.scan ?? data.scan ?? null;
  if (state.scan?.running) pollScan();
  renderAll();
}

// ---------------------------------------------------------------------- wiring

el.q.addEventListener("input", () => {
  state.filter = el.q.value;
  renderAll();
});
el.kind.addEventListener("change", () => {
  state.kind = el.kind.value;
  renderAll();
});
el.emptyTrash.addEventListener("click", emptyTrash);
el.toastUndo.addEventListener("click", undo);
el.folderButton.addEventListener("click", () => openPicker(state.root ?? ""));
el.scanButton.addEventListener("click", startScan);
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

refresh().catch((error) => {
  document.body.insertAdjacentHTML("afterbegin", `<p style="color:#f87171;padding:1rem">${error.message}</p>`);
});
