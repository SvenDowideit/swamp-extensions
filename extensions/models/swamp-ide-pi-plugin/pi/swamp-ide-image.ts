// Managed by @svendowideit/swamp-ide-pi-plugin. Do not edit this installed
// copy by hand; change the bundled source and reinstall with
// `swamp model @svendowideit/swamp-ide-pi-plugin method run install`.
//
/**
 * Pure image helpers for the swamp-ide capability gate.
 *
 * The addin turns image bytes into the blocks pi sends to a vision model, so
 * nothing here imports pi, node or a decoder: sniffing and header parsing are
 * enough to name the type, size the picture and write the note that keeps
 * coordinates honest. Keeping it pure is what lets the tests run without pi.
 */

export type ImageKind = "png" | "jpeg" | "gif" | "webp";

export interface ImageMeta {
  kind: ImageKind;
  mimeType: string;
  width: number;
  height: number;
  bytes: number;
}

export const IMAGE_MIME: Record<ImageKind, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

function matches(bytes: Uint8Array, at: number, text: string): boolean {
  if (bytes.length < at + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[at + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/** The image kind from its first bytes, or empty when pi cannot send it. */
export function sniffImage(bytes: Uint8Array): ImageKind | "" {
  if (matches(bytes, 0, "\x89PNG\r\n\x1a\n")) return "png";
  if (matches(bytes, 0, "\xff\xd8\xff")) return "jpeg";
  if (matches(bytes, 0, "GIF87a") || matches(bytes, 0, "GIF89a")) {
    return "gif";
  }
  if (matches(bytes, 0, "RIFF") && matches(bytes, 8, "WEBP")) {
    return "webp";
  }
  return "";
}

const be32 = (b: Uint8Array, i: number) =>
  ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const le16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const le24 = (b: Uint8Array, i: number) =>
  b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);

export interface Size {
  width: number;
  height: number;
}

/** Width and height from the file header, or null when it cannot be read. */
export function imageSize(bytes: Uint8Array, kind: ImageKind): Size | null {
  if (kind === "png") {
    if (!matches(bytes, 12, "IHDR") || bytes.length < 24) return null;
    return { width: be32(bytes, 16), height: be32(bytes, 20) };
  }
  if (kind === "gif") {
    if (bytes.length < 10) return null;
    return { width: le16(bytes, 6), height: le16(bytes, 8) };
  }
  if (kind === "webp") {
    if (matches(bytes, 12, "VP8X") && bytes.length >= 30) {
      return { width: 1 + le24(bytes, 24), height: 1 + le24(bytes, 27) };
    }
    if (matches(bytes, 12, "VP8L") && bytes.length >= 25) {
      return {
        width: 1 + (((bytes[22] & 0x3f) << 8) | bytes[21]),
        height: 1 +
          (((bytes[24] & 0x0f) << 10) | (bytes[23] << 2) |
            ((bytes[22] & 0xc0) >> 6)),
      };
    }
    if (matches(bytes, 12, "VP8 ") && bytes.length >= 30) {
      return {
        width: le16(bytes, 26) & 0x3fff,
        height: le16(bytes, 28) & 0x3fff,
      };
    }
    return null;
  }
  return jpegSize(bytes);
}

/** Walk the JPEG segments to the first Start Of Frame. */
function jpegSize(bytes: Uint8Array): Size | null {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) {
      at++;
      continue;
    }
    const marker = bytes[at + 1];
    const bare = marker === 0xd8 || marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7);
    if (bare) {
      at += 2;
      continue;
    }
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2) return null;
    const sof = marker >= 0xc0 && marker <= 0xcf &&
      marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      return {
        width: (bytes[at + 7] << 8) | bytes[at + 8],
        height: (bytes[at + 5] << 8) | bytes[at + 6],
      };
    }
    at += 2 + length;
  }
  return null;
}

export interface LoadedImage extends ImageMeta {
  base64: string;
  path: string;
}

/** Base64 for an image block. Chunked so a large file cannot overflow the stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** An image ready for a block, or the reason these bytes cannot be one. */
export function loadImage(
  path: string,
  bytes: Uint8Array,
): LoadedImage | string {
  const kind = sniffImage(bytes);
  if (!kind) {
    return "not an image pi can send (png, jpeg, gif or webp only): " + path;
  }
  const size = imageSize(bytes, kind);
  if (!size) return "could not read the image header: " + path;
  return {
    kind,
    mimeType: IMAGE_MIME[kind],
    width: size.width,
    height: size.height,
    bytes: bytes.length,
    base64: toBase64(bytes),
    path,
  };
}

/** The block pi sends to a vision model and draws in the pane. */
export function imageBlock(
  image: LoadedImage,
): { type: "image"; data: string; mimeType: string } {
  return { type: "image", data: image.base64, mimeType: image.mimeType };
}

/**
 * The note that keeps coordinates honest. The harness may resize the picture
 * before the model sees it, so regions are named as fractions and the original
 * pixel size is stated instead of the size on screen.
 */
export function imageNote(image: LoadedImage): string {
  return "Showing " + image.mimeType + " " + image.width + "x" + image.height +
    " px from " + image.path + ". Give regions as fractions of the width and " +
    "height (0..1, x/y from the top-left) so a resize cannot move them.";
}

/** True when the session's model declares image input. */
export function modelTakesImages(
  model: { input?: string[] } | null | undefined,
): boolean {
  const input = model?.input;
  return Array.isArray(input) && input.includes("image");
}

/** Where the @svendowideit/image store keeps one entry's bytes. */
export function storeFile(storeDir: string, id: string): string {
  const dir = String(storeDir ?? "").replace(/\/+$/, "");
  const safe = String(id ?? "").replace(/[^A-Za-z0-9._-]/g, "");
  return dir + "/" + safe;
}

/** At most this many images in one show, so a call cannot flood the history. */
export const IMAGE_MAX_PER_CALL = 4;

/** Refuse a file this large: it must be cropped or resized first. */
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/** A problem with an image call's input, or empty when it is usable. */
export function imageInputProblem(
  method: string,
  input: Record<string, unknown> | undefined,
): string {
  if (method === "capabilities") return "";
  const raw = input ?? {};
  if (method === "generate") {
    const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
    if (!prompt) return "image generate needs input.prompt";
    const refs = Array.isArray(raw.ids) ? raw.ids : [];
    if (refs.length > IMAGE_MAX_PER_CALL) {
      return "image generate takes at most " + IMAGE_MAX_PER_CALL +
        " reference images";
    }
    return "";
  }
  if (method !== "show" && method !== "describe") {
    return "image " + method +
      " is not a method: use show, describe, generate or capabilities";
  }
  const paths = Array.isArray(raw.paths) ? raw.paths : [];
  const ids = Array.isArray(raw.ids) ? raw.ids : [];
  if (paths.length === 0 && ids.length === 0) {
    return "image show needs input.paths (files) or input.ids (store entries)";
  }
  if (paths.length > 0 && ids.length > 0) {
    return "image show takes paths or ids, not both: one call, one source";
  }
  if (paths.length + ids.length > IMAGE_MAX_PER_CALL) {
    return "image show takes at most " + IMAGE_MAX_PER_CALL +
      " images per call: show the ones that matter";
  }
  return "";
}

/**
 * Pi auto-discovers every file in its extensions directory as an extension and
 * refuses one whose default export is not a factory function. This module is a
 * library the addin imports by name, so the inert factory below only satisfies
 * pi's loader: it registers no hooks, tools or commands.
 */
export default function swampIdeImageLibrary(): void {
  // Intentionally empty. The addin imports named helpers.
}

