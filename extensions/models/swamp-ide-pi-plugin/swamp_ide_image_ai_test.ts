// Tests for the model-facing half of system=image: which model to use, what
// request to send, and how to read the reply, without pi or a provider.
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  type Candidate,
  describeContext,
  generatedImages,
  pickImageModel,
  pickVisionModel,
  replyText,
} from "./pi/swamp-ide-image-call.ts";

const seer: Candidate = {
  provider: "p",
  id: "sees",
  input: ["text", "image"],
};
const blind: Candidate = { provider: "p", id: "blind", input: ["text"] };

Deno.test("describe prefers a vision model other than the current one", () => {
  const chosen = pickVisionModel([blind, seer], blind, null);
  assert(typeof chosen !== "string");
  assertEquals(chosen.id, "sees");
});

Deno.test("describe says why when nothing can see", () => {
  const chosen = pickVisionModel([blind], blind, null);
  assert(typeof chosen === "string");
  assert(chosen.includes("no model"));
});

Deno.test("describe refuses an explicit model that cannot see", () => {
  const chosen = pickVisionModel([blind], blind, {
    provider: "p",
    model: "blind",
  });
  assert(typeof chosen === "string");
  assert(chosen.includes("text only"));
});

Deno.test("describe names an unknown model instead of guessing", () => {
  const chosen = pickVisionModel([seer], blind, {
    provider: "p",
    model: "nope",
  });
  assert(typeof chosen === "string");
  assert(chosen.includes("unknown model"));
});

Deno.test("describeContext carries the prompt and each image", () => {
  const context = describeContext(
    "what is this?",
    [{ data: "AAA", mimeType: "image/png" }],
    1,
  ) as { messages: Array<{ content: Array<{ type: string }> }> };
  const content = context.messages[0].content;
  assertEquals(content.length, 2);
  assertEquals(content[0].type, "text");
  assertEquals(content[1].type, "image");
});

Deno.test("replyText joins text blocks and ignores thinking", () => {
  assertEquals(
    replyText([
      { type: "thinking", text: "hmm" },
      { type: "text", text: "a cat" },
      { type: "text", text: "on a mat" },
    ]),
    "a cat\non a mat",
  );
});

Deno.test("generatedImages returns the images or the reason", () => {
  const ok = generatedImages({
    stopReason: "stop",
    output: [{ type: "image", data: "AAA", mimeType: "image/png" }],
  });
  assert(Array.isArray(ok));
  assertEquals(ok[0].mimeType, "image/png");
  const failed = generatedImages({
    stopReason: "error",
    errorMessage: "no key",
  });
  assert(typeof failed === "string");
  assert(failed.includes("no key"));
  assert(
    typeof generatedImages({ stopReason: "stop", output: [] }) === "string",
  );
});

Deno.test("pickImageModel needs a model and says so", () => {
  const none = pickImageModel([], null);
  assert(typeof none === "string");
  assert(none.includes("no image model"));
  const painter: Candidate = { provider: "p", id: "painter" };
  const chosen = pickImageModel([painter], null);
  assert(typeof chosen !== "string");
  assertEquals(chosen.id, "painter");
});
