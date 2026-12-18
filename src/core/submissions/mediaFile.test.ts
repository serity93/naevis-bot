import { test } from "node:test";
import assert from "node:assert/strict";
import { detectMediaType, stripMetadata } from "./mediaFile.js";

const enc = (s: string) => new TextEncoder().encode(s);
const bytes = (...parts: (number[] | Uint8Array | string)[]) => {
  const arrays = parts.map((p) =>
    typeof p === "string" ? enc(p) : p instanceof Uint8Array ? p : new Uint8Array(p),
  );
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
};
const contains = (haystack: Uint8Array, needle: string) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

// --- Detection ---------------------------------------------------------------

test("detects each type from its first bytes, whatever the file is called", () => {
  const pad = new Array(64).fill(0);
  assert.deepEqual(detectMediaType(bytes("GIF89a", pad)), { mimeType: "image/gif", extension: ".gif" });
  assert.deepEqual(detectMediaType(bytes("GIF87a", pad)), { mimeType: "image/gif", extension: ".gif" });
  assert.deepEqual(detectMediaType(bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a], pad))?.extension, ".png");
  assert.deepEqual(detectMediaType(bytes([0xff, 0xd8, 0xff, 0xe0], pad))?.mimeType, "image/jpeg");
  assert.deepEqual(detectMediaType(bytes("RIFF", [0, 0, 0, 0], "WEBP", pad))?.extension, ".webp");
  assert.deepEqual(detectMediaType(bytes([0x1a, 0x45, 0xdf, 0xa3], "....webm", pad))?.mimeType, "video/webm");
  assert.deepEqual(detectMediaType(bytes([0, 0, 0, 0x20], "ftypisom", pad))?.mimeType, "video/mp4");
  assert.deepEqual(detectMediaType(bytes([0, 0, 0, 0x20], "ftypqt  ", pad))?.extension, ".mp4");
});

test("refuses what the overlay can't show", () => {
  const pad = new Array(64).fill(0);
  assert.equal(detectMediaType(bytes([0, 0, 0, 0x20], "ftypheic", pad)), null, "iPhone HEIC photo");
  assert.equal(detectMediaType(bytes([0, 0, 0, 0x20], "ftypavif", pad)), null);
  assert.equal(detectMediaType(bytes([0x1a, 0x45, 0xdf, 0xa3], "...matroska", pad)), null, "MKV");
  assert.equal(detectMediaType(bytes("%PDF-1.7", pad)), null);
  assert.equal(detectMediaType(bytes("<svg xmlns=", pad)), null);
  assert.equal(detectMediaType(bytes("GIF8")), null, "too short");
});

// --- JPEG --------------------------------------------------------------------

function segment(marker: number, payload: Uint8Array): Uint8Array {
  const length = payload.length + 2;
  return bytes([0xff, marker, length >> 8, length & 0xff], payload);
}

// An EXIF APP1 with Orientation and a GPS pointer, plus text that stands in
// for the location, so the test can look for it afterwards.
function exifApp1(orientation: number, littleEndian = true): Uint8Array {
  const tiff = new Uint8Array(8 + 2 + 2 * 12 + 4 + 32);
  const view = new DataView(tiff.buffer);
  tiff.set(enc(littleEndian ? "II" : "MM"), 0);
  view.setUint16(2, 42, littleEndian);
  view.setUint32(4, 8, littleEndian);
  view.setUint16(8, 2, littleEndian);
  view.setUint16(10, 0x8825, littleEndian); // GPSInfo pointer
  view.setUint16(12, 4, littleEndian);
  view.setUint32(14, 1, littleEndian);
  view.setUint32(18, 38, littleEndian);
  view.setUint16(22, 0x0112, littleEndian); // Orientation
  view.setUint16(24, 3, littleEndian);
  view.setUint32(26, 1, littleEndian);
  view.setUint16(30, orientation, littleEndian);
  tiff.set(enc("GPS 37.5665N 126.9780E"), 38);
  return segment(0xe1, bytes("Exif\0\0", tiff));
}

const jfif = segment(0xe0, bytes("JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0]));
const dqt = segment(0xdb, new Uint8Array(65));
const scan = bytes([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0], [0x12, 0x34, 0xff, 0x00, 0x56], [0xff, 0xd9]);

function jpeg(...segments: Uint8Array[]): Uint8Array {
  return bytes([0xff, 0xd8], ...segments, scan);
}

test("JPEG: drops EXIF, XMP, IPTC and comments, keeps the image", () => {
  const xmp = segment(0xe1, bytes("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>Seoul</x:xmpmeta>"));
  const iptc = segment(0xed, bytes("Photoshop 3.0\0city=Seoul"));
  const comment = segment(0xfe, bytes("taken at home"));
  const input = jpeg(jfif, exifApp1(1), xmp, iptc, comment, dqt);
  const out = stripMetadata(input, "image/jpeg");
  assert.equal(contains(out, "GPS"), false);
  assert.equal(contains(out, "Seoul"), false);
  assert.equal(contains(out, "taken at home"), false);
  assert.deepEqual(out, jpeg(jfif, dqt), "orientation 1 needs no tag");
});

test("JPEG: keeps a rotation, as the only EXIF, after JFIF", () => {
  for (const littleEndian of [true, false]) {
    const out = stripMetadata(jpeg(jfif, exifApp1(6, littleEndian), dqt), "image/jpeg");
    assert.equal(contains(out, "GPS"), false);
    // SOI, then APP0, then the new APP1.
    const app1At = 2 + jfif.length;
    assert.deepEqual([...out.subarray(app1At, app1At + 2)], [0xff, 0xe1]);
    const tiff = new DataView(out.buffer, out.byteOffset + app1At + 10);
    assert.equal(tiff.getUint16(8, true), 1, "one entry");
    assert.equal(tiff.getUint16(10, true), 0x0112);
    assert.equal(tiff.getUint16(18, true), 6);
    assert.deepEqual(out.subarray(out.length - scan.length), scan);
  }
});

test("JPEG: a file without metadata comes back the same, and junk is left alone", () => {
  const clean = jpeg(jfif, dqt);
  assert.deepEqual(stripMetadata(clean, "image/jpeg"), clean);
  const broken = bytes([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2, 3]);
  assert.deepEqual(stripMetadata(broken, "image/jpeg"), broken);
});

// --- PNG ---------------------------------------------------------------------

function chunk(type: string, data: Uint8Array | string): Uint8Array {
  const payload = typeof data === "string" ? enc(data) : data;
  const header = new Uint8Array(8);
  new DataView(header.buffer).setUint32(0, payload.length);
  header.set(enc(type), 4);
  return bytes(header, payload, [0xde, 0xad, 0xbe, 0xef]); // CRC isn't checked here
}

test("PNG: drops eXIf and text chunks, keeps the rest in order", () => {
  const sig = bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = chunk("IHDR", new Uint8Array(13));
  const idat = chunk("IDAT", new Uint8Array([1, 2, 3]));
  const iend = chunk("IEND", new Uint8Array());
  const input = bytes(
    sig,
    ihdr,
    chunk("tEXt", "Comment\0Seoul"),
    chunk("eXIf", "MM\0*GPS"),
    chunk("iTXt", "XML:com.adobe.xmp\0Seoul"),
    idat,
    iend,
  );
  const out = stripMetadata(input, "image/png");
  assert.equal(contains(out, "Seoul"), false);
  assert.equal(contains(out, "GPS"), false);
  assert.deepEqual(out, bytes(sig, ihdr, idat, iend));
});

// --- WebP --------------------------------------------------------------------

function riffChunk(type: string, data: Uint8Array | string): Uint8Array {
  const payload = typeof data === "string" ? enc(data) : data;
  const header = new Uint8Array(8);
  header.set(enc(type), 0);
  new DataView(header.buffer).setUint32(4, payload.length, true);
  return bytes(header, payload, payload.length % 2 ? [0] : []);
}

function webp(...chunks: Uint8Array[]): Uint8Array {
  const body = bytes(...chunks);
  const header = bytes("RIFF", [0, 0, 0, 0], "WEBP");
  new DataView(header.buffer).setUint32(4, body.length + 4, true);
  return bytes(header, body);
}

test("WebP: drops EXIF and XMP, clears their flags, fixes the size", () => {
  const vp8x = (flags: number) => riffChunk("VP8X", bytes([flags], new Array(9).fill(0)));
  const image = riffChunk("VP8 ", new Uint8Array([9, 8, 7]));
  const input = webp(
    vp8x(0x08 | 0x04 | 0x10),
    image,
    riffChunk("EXIF", "GPS Seoul!"),
    riffChunk("XMP ", "<x>Seoul</x>"),
  );
  const out = stripMetadata(input, "image/webp");
  assert.equal(contains(out, "Seoul"), false);
  assert.deepEqual(out, webp(vp8x(0x10), image), "alpha flag kept, EXIF and XMP flags cleared");
});

test("WebP and other types without metadata come back unchanged", () => {
  const plain = webp(riffChunk("VP8 ", new Uint8Array([1, 2])));
  assert.equal(stripMetadata(plain, "image/webp"), plain);
  const gif = bytes("GIF89a", new Array(20).fill(1));
  assert.equal(stripMetadata(gif, "image/gif"), gif);
  const clip = bytes([0, 0, 0, 0x20], "ftypisom");
  assert.equal(stripMetadata(clip, "video/mp4"), clip);
});
