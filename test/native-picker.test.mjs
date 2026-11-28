import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { canPickNatively, nativePickerKind, pickFolder } from "../src/native-picker.mjs";
import { startServer } from "../src/server.mjs";

let configDir;
let instance;
let token;

before(async () => {
  configDir = await mkdtemp(join(tmpdir(), "vdc-cfg-"));
  process.env.VDC_CONFIG_DIR = configDir;
  // nativePicker:false keeps the suite from ever opening a real dialog.
  instance = await startServer({ root: null, nativePicker: false });
  const page = await (await fetch(`${instance.url}`)).text();
  token = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
});

after(async () => {
  if (instance) await instance.close();
  await rm(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("each platform maps to a known dialog strategy", () => {
  assert.equal(nativePickerKind("win32"), "windows");
  assert.equal(nativePickerKind("darwin"), "macos");
  assert.equal(nativePickerKind("linux"), "linux");
  assert.equal(nativePickerKind("freebsd"), null);
  assert.equal(canPickNatively("win32"), true);
  assert.equal(canPickNatively("freebsd"), false);
});

test("cancelling the dialog resolves to null, not an error", async () => {
  // A helper that exits non-zero is how a user cancelling looks from the outside.
  const run = async () => {
    throw Object.assign(new Error("cancelled"), { code: 1 });
  };
  assert.equal(await pickFolder({ platform: "win32", run }), null);
});

test("a chosen path is returned trimmed of surrounding output", async () => {
  const run = async () => ({ stdout: "  C:\Media\Videos \r\n" });
  assert.equal(await pickFolder({ platform: "win32", run }), "C:\Media\Videos");
});

test("a platform without a dialog reports it is unavailable", async () => {
  await assert.rejects(() => pickFolder({ platform: "freebsd", run: async () => ({ stdout: "" }) }), (error) => {
    assert.equal(error.code, "PICKER_UNAVAILABLE");
    return true;
  });
});

test("a missing helper binary reports it is unavailable", async () => {
  const run = async () => {
    throw Object.assign(new Error("not found"), { code: "ENOENT" });
  };
  await assert.rejects(() => pickFolder({ platform: "win32", run }), (error) => {
    assert.equal(error.code, "PICKER_UNAVAILABLE");
    return true;
  });
});

test("the endpoint refuses when no dialog is available instead of hanging", async () => {
  const response = await fetch(`${instance.url}api/pick-folder`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vdc-token": token },
    body: "{}",
  });
  assert.equal(response.status, 501);
  assert.equal((await response.json()).error.code, "no_native_picker");
});

test("the endpoint requires the action token", async () => {
  const response = await fetch(`${instance.url}api/pick-folder`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 403);
});

test("a chosen path travels through the endpoint without opening a real dialog", async () => {
  // This is the case the first implementation got wrong: the route referenced a
  // helper that was never imported, and the earlier tests never ran that branch.
  const dialog = await startServer({ root: null, pickerDialog: async () => "C:\Chosen\Folder" });
  try {
    const page = await (await fetch(`${dialog.url}`)).text();
    const dialogToken = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
    const response = await fetch(`${dialog.url}api/pick-folder`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-vdc-token": dialogToken },
      body: "{}",
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.cancelled, false);
    assert.equal(body.path, "C:\Chosen\Folder");
  } finally {
    await dialog.close();
  }
});

test("a cancelled dialog answers 200 with no path", async () => {
  const dialog = await startServer({ root: null, pickerDialog: async () => null });
  try {
    const page = await (await fetch(`${dialog.url}`)).text();
    const dialogToken = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
    const response = await fetch(`${dialog.url}api/pick-folder`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-vdc-token": dialogToken },
      body: "{}",
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { cancelled: true, path: null });
  } finally {
    await dialog.close();
  }
});
