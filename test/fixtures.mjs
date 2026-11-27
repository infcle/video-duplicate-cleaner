// Builds tiny but structurally valid ISO base media files, so the tests can
// exercise the parser and the grouping without depending on real footage.
import { writeFile } from "node:fs/promises";

function box(type, payload) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + 8, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, payload]);
}

function mvhd(timescale, duration) {
  const payload = Buffer.alloc(100);
  payload[0] = 0; // version 0
  payload.writeUInt32BE(0, 4); // creation
  payload.writeUInt32BE(0, 8); // modification
  payload.writeUInt32BE(timescale, 12);
  payload.writeUInt32BE(duration, 16);
  payload.writeUInt32BE(0x00010000, 20); // rate 1.0
  payload.writeUInt16BE(0x0100, 24); // volume 1.0
  return box("mvhd", payload);
}

function tkhd(width, height) {
  const payload = Buffer.alloc(84);
  payload[0] = 0; // version 0
  payload.writeUInt32BE(1, 12); // track id
  payload.writeUInt32BE(0, 20); // duration
  payload.writeUInt32BE(Math.round(width * 65536), 76);
  payload.writeUInt32BE(Math.round(height * 65536), 80);
  return box("tkhd", payload);
}

function ftyp() {
  const payload = Buffer.alloc(12);
  payload.write("isom", 0, "latin1");
  payload.writeUInt32BE(512, 4);
  payload.write("isom", 8, "latin1");
  return box("ftyp", payload);
}

/**
 * Writes a synthetic video. `fillerBytes` pads the mdat box, which is how the
 * tests give two files the same duration and resolution but different sizes.
 */
export async function writeSyntheticVideo(path, { duration = 10, width = 640, height = 480, fillerBytes = 1024 } = {}) {
  const timescale = 1000;
  const moov = box("moov", Buffer.concat([mvhd(timescale, Math.round(duration * timescale)), box("trak", tkhd(width, height))]));
  const mdat = box("mdat", Buffer.alloc(fillerBytes, 0x11));
  await writeFile(path, Buffer.concat([ftyp(), moov, mdat]));
}

/** A file whose moov box declares zero duration, as a broken download does. */
export async function writeZeroDurationVideo(path, { width = 640, height = 480 } = {}) {
  const moov = box("moov", Buffer.concat([mvhd(1000, 0), box("trak", tkhd(width, height))]));
  const mdat = box("mdat", Buffer.alloc(64, 0x22));
  await writeFile(path, Buffer.concat([ftyp(), moov, mdat]));
}
