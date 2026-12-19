// Tests for the pure image helpers: sniffing, header sizes, blocks, notes
// and the input rules the model sees as refusals.
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  imageBlock,
  imageInputProblem,
  imageNote,
  imageSize,
  loadImage,
  modelTakesImages,
  sniffImage,
  storeFile,
} from "./pi/swamp-ide-image.ts";

function be32(bytes: Uint8Array, at: number, value: number): void {
  bytes[at] = (value >>> 24) & 0xff;
  bytes[at + 1] = (value >>> 16) & 0xff;
  bytes[at + 2] = (value >>> 8) & 0xff;
  bytes[at + 3] = value & 0xff;
}

/** A PNG header carrying only what the size reader needs. */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  be32(bytes, 16, width);
  be32(bytes, 20, height);
  return bytes;
}

function gif(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  bytes[6] = width & 0xff;
  bytes[7] = (width >>> 8) & 0xff;
  bytes[8] = height & 0xff;
  bytes[9] = (height >>> 8) & 0xff;
  return bytes;
}

/** A JPEG with one APP0 segment, then a baseline Start Of Frame. */
function jpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x04,
    0x00,
    0x00,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >>> 8) & 0xff,
    height & 0xff,
    (width >>> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ]);
}

Deno.test("sniffImage names each kind and refuses text", () => {
  assertEquals(sniffImage(png(1, 1)), "png");
  assertEquals(sniffImage(jpeg(1, 1)), "jpeg");
  assertEquals(sniffImage(gif(1, 1)), "gif");
  assertEquals(sniffImage(new TextEncoder().encode("not an image")), "");
  assertEquals(sniffImage(new Uint8Array(0)), "");
});

Deno.test("imageSize reads each header", () => {
  assertEquals(imageSize(png(640, 480), "png"), { width: 640, height: 480 });
  assertEquals(imageSize(gif(31, 17), "gif"), { width: 31, height: 17 });
  assertEquals(imageSize(jpeg(1920, 1080), "jpeg"), {
    width: 1920,
    height: 1080,
  });
  assertEquals(imageSize(new Uint8Array(4), "png"), null);
});

Deno.test("loadImage refuses what pi cannot send and headers it cannot read", () => {
  const text = loadImage("/tmp/a.txt", new TextEncoder().encode("hello"));
  assert(typeof text === "string");
  assert(text.includes("not an image"));
  const truncated = png(1, 1).slice(0, 14);
  const bad = loadImage("/tmp/a.png", truncated);
  assert(typeof bad === "string");
  assert(bad.includes("header"));
});

Deno.test("loadImage builds a block carrying the bytes and the type", () => {
  const image = loadImage("/tmp/a.png", png(2, 3));
  assert(typeof image !== "string");
  const block = imageBlock(image);
  assertEquals(block.type, "image");
  assertEquals(block.mimeType, "image/png");
  assertEquals(image.width, 2);
  assertEquals(image.height, 3);
  assert(atob(block.data).length > 0);
});

Deno.test("imageNote states the original size and asks for fractions", () => {
  const image = loadImage("/tmp/a.png", png(4000, 3000));
  assert(typeof image !== "string");
  const note = imageNote(image);
  assert(note.includes("4000x3000"));
  assert(note.includes("fractions"));
});

Deno.test("modelTakesImages needs a catalog that lists image input", () => {
  assertEquals(modelTakesImages({ input: ["text", "image"] }), true);
  assertEquals(modelTakesImages({ input: ["text"] }), false);
  assertEquals(modelTakesImages({}), false);
  assertEquals(modelTakesImages(null), false);
});

Deno.test("imageInputProblem explains the usable shapes", () => {
  assertEquals(imageInputProblem("capabilities", undefined), "");
  assert(imageInputProblem("show", undefined).includes("paths"));
  assert(imageInputProblem("show", { paths: [], ids: [] }).includes("paths"));
  assert(
    imageInputProblem("show", { paths: ["a"], ids: ["b"] })
      .includes("not both"),
  );
  assert(
    imageInputProblem("show", { paths: ["a", "b", "c", "d", "e"] })
      .includes("at most 4"),
  );
  assertEquals(imageInputProblem("show", { paths: ["a"] }), "");
  assertEquals(imageInputProblem("show", { ids: ["abc"] }), "");
  assert(imageInputProblem("fetch", {}).includes("not a method"));
});

Deno.test("storeFile cannot escape the store", () => {
  assertEquals(storeFile("/store/", "abc123"), "/store/abc123");
  const escaped = storeFile("/store", "../../etc/passwd");
  assert(escaped.startsWith("/store/"));
  assert(!escaped.includes("/etc"));
});
