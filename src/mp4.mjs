// ISO base media file parsing, without ffmpeg.
//
// Everything here reads box headers and seeks over `mdat`, so probing a 4 GB
// file costs a handful of small reads instead of a full pass. Only the fields
// the deduplication needs are decoded: duration (mvhd) and display size (tkhd).
import { open } from "node:fs/promises";

const HEADER_BYTES = 16;
const MAX_DEPTH = 4;

async function readAt(handle, position, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/**
 * Walks the boxes in [start, end). `visit` receives the box type, its absolute
 * offset, its header length and its total size. Iteration stops at the first
 * inconsistent box, which is what a truncated download looks like.
 */
async function walkBoxes(handle, start, end, visit, depth = 0) {
  let offset = start;
  while (offset + 8 <= end) {
    const header = await readAt(handle, offset, HEADER_BYTES);
    if (header.length < 8) return;

    let size = header.readUInt32BE(0);
    const type = header.toString("latin1", 4, 8);
    let headerSize = 8;

    if (size === 1) {
      if (header.length < 16) return;
      size = Number(header.readBigUInt64BE(8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset; // last box, extends to the end of the container
    }

    if (size < headerSize || offset + size > end) return;
    if (depth <= MAX_DEPTH) await visit(type, offset, headerSize, size, depth);
    offset += size;
  }
}

function parseMvhd(payload) {
  if (payload.length < 4) return null;
  const version = payload[0];
  if (version === 1) {
    if (payload.length < 32) return null;
    return { timescale: payload.readUInt32BE(20), duration: Number(payload.readBigUInt64BE(24)) };
  }
  if (payload.length < 20) return null;
  return { timescale: payload.readUInt32BE(12), duration: payload.readUInt32BE(16) };
}

function parseTkhd(payload) {
  if (payload.length < 4) return null;
  const version = payload[0];
  // width and height are the last two 16.16 fixed-point fields of the payload.
  const dimensionOffset = version === 1 ? 88 : 76;
  if (payload.length < dimensionOffset + 8) return null;
  const width = payload.readUInt32BE(dimensionOffset) / 65536;
  const height = payload.readUInt32BE(dimensionOffset + 4) / 65536;
  if (!(width > 0) || !(height > 0)) return null;
  return { width: Math.round(width), height: Math.round(height) };
}

/**
 * Reads duration and display size from an ISO base media file.
 * Returns `{ duration: null }` when the container is not parseable.
 */
export async function probeVideo(path) {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const result = { duration: null, width: null, height: null, timescale: null, parseable: false };

    await walkBoxes(handle, 0, size, async (type, offset, headerSize, boxSize) => {
      if (type !== "moov" || result.parseable) return;
      result.parseable = true;
      await walkBoxes(
        handle,
        offset + headerSize,
        offset + boxSize,
        async (innerType, innerOffset, innerHeader, innerSize) => {
          const payloadStart = innerOffset + innerHeader;
          const payloadLength = Math.min(innerSize - innerHeader, 256);

          if (innerType === "mvhd" && result.duration === null) {
            const mvhd = parseMvhd(await readAt(handle, payloadStart, payloadLength));
            if (mvhd !== null && mvhd.timescale > 0) {
              result.timescale = mvhd.timescale;
              result.duration = mvhd.duration / mvhd.timescale;
            }
            return;
          }

          if (innerType === "trak" && result.width === null) {
            await walkBoxes(
              handle,
              payloadStart,
              innerOffset + innerSize,
              async (trackType, trackOffset, trackHeader, trackSize) => {
                if (trackType !== "tkhd" || result.width !== null) return;
                const tkhd = parseTkhd(await readAt(handle, trackOffset + trackHeader, Math.min(trackSize - trackHeader, 128)));
                if (tkhd !== null) {
                  result.width = tkhd.width;
                  result.height = tkhd.height;
                }
              },
              1,
            );
          }
        },
        1,
      );
    });

    return result;
  } finally {
    await handle.close();
  }
}
