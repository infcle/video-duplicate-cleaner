// Interface controller: renders the review groups, drives one shared player per
// group, and performs the delete / undo / empty-trash actions without a reload.
const TOKEN = document.querySelector('meta[name="vdc-token"]').content;

const state = { groups: [], stats: null, root: "", filter: "", kind: "", lastDeleted: null };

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
};

const mb = (bytes) =>
  typeof bytes === "number" ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : "?";
const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(2)} GB`;
const secs = (value) => {
  if (!(value >= 1)) return null;
  const total = Math.round(value);
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, "0")}s`;
};
const dayOf = (ms) => (typeof ms === "number" ? new Date(ms).toISOString().slice(0, 10) : null);

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", "x-vdc-token": TOKEN, ...(options.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message ?? `request failed (${response.status})`);
  return body;
}

function renderCounters() {
  const stats = state.stats ?? { groups: 0, files: 0, trashed: 0, trashedBytes: 0, reviewBytes: 0 };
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
  section.dataset.kind = group.kind;
  section.dataset.search = `${group.id} ${group.members.map((m) => m.name).join(" ")}`.toLowerCase();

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

function renderAll() {
  renderCounters();
  el.groups.innerHTML = "";

  const term = state.filter.trim().toLowerCase();
  const visible = state.groups.filter((group) => {
    if (state.kind && group.kind !== state.kind) return false;
    if (!term) return true;
    return `${group.id} ${group.members.map((m) => m.name).join(" ")}`.toLowerCase().includes(term);
  });

  for (const group of visible) el.groups.append(buildGroup(group));
  el.empty.classList.toggle("hidden", visible.length !== 0);
  if (visible.length === 0) {
    el.empty.textContent = state.groups.length === 0
      ? "Nothing to review. Run the analyzer again, or empty the trash."
      : "No group matches this filter.";
  }
}

async function refresh() {
  const data = await api("/api/state");
  state.groups = data.groups;
  state.stats = data.stats;
  state.root = data.root;
  el.root.textContent = data.root;
  renderAll();
}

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

refresh().catch((error) => {
  document.body.insertAdjacentHTML("afterbegin", `<p style="color:#f87171;padding:1rem">${error.message}</p>`);
});
