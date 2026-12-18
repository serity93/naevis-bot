// What a submitted file really is, and a copy of it without the metadata a
// phone or camera writes in: location, device, time taken. Pure functions on
// the bytes, so they're easy to test and need no image library.
//
// The type comes from the file's first bytes, never from its name or the
// content type it arrived with, so a renamed file can't slip through and the
// stored extension always matches what's inside.
//
// Stripped: JPEG (APP1 EXIF and XMP, APP13 IPTC, comments), PNG (eXIf and
// text chunks), WebP (EXIF and XMP chunks). A JPEG keeps its orientation,
// since phones store rotation there and the photo would otherwise show
// sideways. GIFs carry no camera metadata worth the parsing. Clips (MP4,
// WebM) are stored as sent: their metadata lives deep in the container.

export interface MediaType {
  mimeType: string;
  extension: string; // with the dot, matching MIME_BY_EXTENSION
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

// ISO base media brands that are still images, which the overlay can't show.
const IMAGE_BRANDS = new Set(["heic", "heix", "hevc", "heim", "heis", "mif1", "msf1", "avif", "avis"]);

export function detectMediaType(bytes: Uint8Array): MediaType | null {
  if (bytes.length < 12) return null;
  const head6 = ascii(bytes, 0, 6);
  if (head6 === "GIF87a" || head6 === "GIF89a") return { mimeType: "image/gif", extension: ".gif" };
  if (
    bytes[0] === 0x89 &&
    ascii(bytes, 1, 3) === "PNG" &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: "image/png", extension: ".png" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: "image/jpeg", extension: ".jpg" };
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return { mimeType: "image/webp", extension: ".webp" };
  }
  // EBML, the container behind both WebM and Matroska; only WebM names
  // itself in the header's DocType.
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return ascii(bytes, 0, Math.min(bytes.length, 64)).includes("webm")
      ? { mimeType: "video/webm", extension: ".webm" }
      : null;
  }
  if (ascii(bytes, 4, 4) === "ftyp") {
    const brand = ascii(bytes, 8, 4).trim();
    return IMAGE_BRANDS.has(brand) ? null : { mimeType: "video/mp4", extension: ".mp4" };
  }
  return null;
}

export function stripMetadata(bytes: Uint8Array, mimeType: string): Uint8Array {
  switch (mimeType) {
    case "image/jpeg":
      return stripJpeg(bytes);
    case "image/png":
      return stripPng(bytes);
    case "image/webp":
      return stripWebp(bytes);
    default:
      return bytes;
  }
}

// --- JPEG --------------------------------------------------------------------

const APP1 = 0xe1; // EXIF, XMP
const APP13 = 0xed; // Photoshop IPTC
const COM = 0xfe; // free-text comment
const SOS = 0xda; // start of scan: compressed image data follows to the end

function stripJpeg(bytes: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
  let orientation: number | null = null;
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return bytes; // not a marker where one belongs: leave the file alone
    const marker = bytes[i + 1]!;
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === SOS) {
      kept.push(bytes.subarray(i));
      break;
    }
    // Markers without a length: restart markers and TEM.
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      kept.push(bytes.subarray(i, i + 2));
      i += 2;
      continue;
    }
    const length = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    const end = i + 2 + length;
    if (length < 2 || end > bytes.length) return bytes;
    const segment = bytes.subarray(i, end);
    if (marker === APP1) {
      orientation ??= exifOrientation(bytes.subarray(i + 4, end));
    } else if (marker !== APP13 && marker !== COM) {
      kept.push(segment);
    }
    i = end;
  }
  if (orientation !== null && orientation !== 1) {
    // After JFIF's APP0 when there is one, which readers expect straight
    // after the start-of-image marker.
    const afterApp0 = kept[1]?.[0] === 0xff && kept[1][1] === 0xe0 ? 2 : 1;
    kept.splice(afterApp0, 0, orientationSegment(orientation));
  }
  return concat(kept);
}

// The Orientation tag (0x0112) from an APP1 payload, if it's EXIF and has one.
function exifOrientation(payload: Uint8Array): number | null {
  if (payload.length < 14 || ascii(payload, 0, 6) !== "Exif\0\0") return null;
  const tiff = payload.subarray(6);
  const order = ascii(tiff, 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const little = order === "II";
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  try {
    const ifd = u32(4);
    const count = u16(ifd);
    for (let n = 0; n < count; n++) {
      const entry = ifd + 2 + n * 12;
      if (u16(entry) === 0x0112) {
        const value = u16(entry + 8);
        return value >= 1 && value <= 8 ? value : null;
      }
    }
  } catch {
    // A truncated or malformed IFD: no orientation to keep.
  }
  return null;
}

// A minimal APP1 holding only the Orientation tag, little-endian.
function orientationSegment(orientation: number): Uint8Array {
  const body = new Uint8Array(6 + 8 + 2 + 12 + 4);
  body.set([0x45, 0x78, 0x69, 0x66, 0, 0], 0); // "Exif\0\0"
  const tiff = new DataView(body.buffer, 6);
  tiff.setUint8(0, 0x49); // "II"
  tiff.setUint8(1, 0x49);
  tiff.setUint16(2, 42, true);
  tiff.setUint32(4, 8, true); // IFD0 right after the header
  tiff.setUint16(8, 1, true); // one entry
  tiff.setUint16(10, 0x0112, true); // Orientation
  tiff.setUint16(12, 3, true); // SHORT
  tiff.setUint32(14, 1, true); // count
  tiff.setUint16(18, orientation, true);
  tiff.setUint32(22, 0, true); // no next IFD
  const length = body.length + 2;
  return concat([new Uint8Array([0xff, APP1, length >> 8, length & 0xff]), body]);
}

// --- PNG ---------------------------------------------------------------------

const PNG_DROPPED = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]);

function stripPng(bytes: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 8;
  while (i + 12 <= bytes.length) {
    const length = view.getUint32(i);
    const end = i + 12 + length; // length, type, data, CRC
    if (end > bytes.length) return bytes;
    const type = ascii(bytes, i + 4, 4);
    if (!PNG_DROPPED.has(type)) kept.push(bytes.subarray(i, end));
    i = end;
    if (type === "IEND") break;
  }
  return concat(kept);
}

// --- WebP --------------------------------------------------------------------

const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

function stripWebp(bytes: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 12;
  let dropped = false;
  while (i + 8 <= bytes.length) {
    const type = ascii(bytes, i, 4);
    const size = view.getUint32(i + 4, true);
    const end = i + 8 + size + (size % 2); // chunks are padded to an even length
    if (i + 8 + size > bytes.length) return bytes;
    const chunk = bytes.slice(i, Math.min(end, bytes.length));
    if (type === "EXIF" || type === "XMP ") {
      dropped = true;
    } else {
      if (type === "VP8X") chunk[8] = chunk[8]! & ~(VP8X_EXIF | VP8X_XMP);
      kept.push(chunk);
    }
    i = end;
  }
  if (!dropped) return bytes;
  const body = concat(kept);
  const header = new Uint8Array(12);
  header.set(bytes.subarray(0, 12));
  new DataView(header.buffer).setUint32(4, body.length + 4, true); // "WEBP" + chunks
  return concat([header, body]);
}

// -----------------------------------------------------------------------------

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
