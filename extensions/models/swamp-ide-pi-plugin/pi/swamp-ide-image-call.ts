// Managed by @svendowideit/swamp-ide-pi-plugin. Do not edit this installed
// copy by hand; change the bundled source and reinstall with
// swamp model @svendowideit/swamp-ide-pi-plugin method run install.
//
/**
 * The image system of the swamp_ide tool: turning files into the blocks pi
 * sends to a vision model.
 *
 * This module performs the reads and builds the tool result; the policy module
 * decides whether the call may happen at all, and swamp-ide-image.ts holds the
 * byte sniffing so it can be tested without a filesystem.
 */
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  IMAGE_MAX_BYTES,
  IMAGE_MAX_PER_CALL,
  imageBlock,
  imageInputProblem,
  imageNote,
  loadImage,
  type LoadedImage,
  modelTakesImages,
  storeFile,
} from "./swamp-ide-image.ts";

export interface ImageCall {
  method: string;
  input?: Record<string, unknown>;
  cwd: string;
  model?: { id?: string; provider?: string; input?: string[] } | null;
  /** Chat models this session can reach, for describe. */
  candidates?: Candidate[];
  /** Image models this session can reach, for generate. */
  imageModels?: Candidate[];
  registry?: {
    complete?: (model: unknown, context: unknown) => Promise<unknown>;
    generateImages?: (
      model: unknown,
      context: unknown,
      options?: unknown,
    ) => Promise<unknown>;
  } | null;
}

export function imageStoreDir(): string {
  return process.env.SWAMP_IMAGE_STORE ??
    join(homedir(), ".local/state/swamp-image/store");
}

export interface Candidate {
  provider: string;
  id: string;
  input?: string[];
  /** The registry's own model object, kept opaque here. */
  model?: unknown;
}

/** A vision chat model to describe pictures with, or the reason there is none. */
export function pickVisionModel(
  candidates: Candidate[],
  current: { provider?: string; id?: string } | null | undefined,
  explicit: { provider: string; model: string } | null,
): Candidate | string {
  if (explicit?.provider && explicit?.model) {
    const found = candidates.find((item) =>
      item.provider === explicit.provider && item.id === explicit.model
    );
    if (found) {
      if (!modelTakesImages(found)) {
        return "that model takes text only, so it cannot describe a picture";
      }
      return found;
    }
    return "unknown model " + explicit.provider + "/" + explicit.model +
      "; pass one this session can reach";
  }
  const sees = candidates.filter(modelTakesImages);
  if (sees.length === 0) {
    return "no model on this session accepts images, so nothing can describe it";
  }
  const other = sees.find((item) =>
    !(item.provider === current?.provider && item.id === current?.id)
  );
  return other ?? sees[0];
}

/** The image model to generate with, or the reason there is none. */
export function pickImageModel(
  models: Candidate[],
  explicit: { provider: string; model: string } | null,
): Candidate | string {
  if (!explicit?.provider && !explicit?.model) {
    if (models.length === 0) {
      return "no image model is available to this session; pass provider and model";
    }
    return models[0];
  }
  const found = models.find((item) =>
    item.provider === explicit?.provider && item.id === explicit?.model
  );
  if (!found) {
    return "unknown image model " + explicit?.provider + "/" +
      explicit?.model;
  }
  return found;
}

/** The request for one describe call: the prompt plus the pictures. */
export function describeContext(
  prompt: string,
  images: Array<{ data: string; mimeType: string }>,
  now: number,
): Record<string, unknown> {
  return {
    systemPrompt:
      "Describe the image for a model that cannot see it. Be literal and specific: say what is there, what is written, and where things are.",
    messages: [{
      role: "user",
      timestamp: now,
      content: [
        { type: "text", text: prompt },
        ...images.map((image) => ({
          type: "image",
          data: image.data,
          mimeType: image.mimeType,
        })),
      ],
    }],
  };
}

/** The text blocks of a reply, joined; empty when it returned none. */
export function replyText(
  content: Array<{ type: string; text?: string }>,
): string {
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => String(block.text))
    .join("\n")
    .trim();
}

/** The images a generation produced, or the reason it produced none. */
export function generatedImages(
  result: unknown,
): Array<{ data: string; mimeType: string }> | string {
  const reply = result as {
    stopReason?: string;
    errorMessage?: string;
    output?: Array<{ type: string; data?: string; mimeType?: string }>;
  } | null;
  if (!reply) return "the image model returned nothing";
  if (reply.stopReason !== "stop") {
    return "image generation stopped: " +
      (reply.errorMessage ?? reply.stopReason ?? "unknown reason");
  }
  const images = (reply.output ?? [])
    .filter((block) =>
      block.type === "image" && Boolean(block.data) && Boolean(block.mimeType)
    )
    .map((block) => ({
      data: String(block.data),
      mimeType: String(block.mimeType),
    }));
  if (images.length === 0) return "the image model returned no image";
  return images;
}

export type ImageContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ImageResult {
  content: ImageContent[];
  details: Record<string, unknown>;
}

function modelLabel(model: ImageCall["model"]): string {
  const id = String(model?.id ?? "");
  const provider = String(model?.provider ?? "");
  if (!id) return "unknown";
  return provider ? provider + "/" + id : id;
}

/** What the model can do with images here, before it wastes a call guessing. */
export function capabilitiesText(call: ImageCall): string {
  const vision = modelTakesImages(call.model);
  const input = call.model?.input;
  return [
    "model: " + modelLabel(call.model),
    "image blocks accepted: " + (vision ? "yes" : "no, this model takes text only"),
    "catalog input: " + (Array.isArray(input) ? input.join(", ") : "unknown"),
    "store: " + imageStoreDir(),
    "limits: " + IMAGE_MAX_PER_CALL + " images per show, " + IMAGE_MAX_BYTES +
    " bytes each",
    "flow: show an image, then name regions as fractions of its width and " +
    "height (0..1) so neither a resize nor a crop can move them",
    "text-only model: use method=describe so a vision model can put the " +
    "picture into words, or switch model with /model",
  ].join("\n");
}

function absolute(path: string, cwd: string): string {
  return isAbsolute(path) ? path : join(cwd, path);
}

/** Read one image, or fail with the reason it cannot be sent. */
async function readOne(path: string): Promise<LoadedImage> {
  const info = await stat(path).catch(() => null);
  if (!info) throw new Error("no such image: " + path);
  if (!info.isFile()) throw new Error("not a file: " + path);
  if (info.size > IMAGE_MAX_BYTES) {
    throw new Error(
      "that image is " + info.size + " bytes; crop or resize it first (at most " +
        IMAGE_MAX_BYTES + "): " + path,
    );
  }
  const bytes = new Uint8Array(await readFile(path));
  const image = loadImage(path, bytes);
  if (typeof image === "string") throw new Error(image);
  return image;
}

/** Resolve a call's paths or store ids into loaded images. */
export async function loadTargets(call: ImageCall): Promise<LoadedImage[]> {
  const raw = call.input ?? {};
  const paths = (Array.isArray(raw.paths) ? raw.paths : []).map(String);
  const ids = (Array.isArray(raw.ids) ? raw.ids : []).map(String);
  const store = imageStoreDir();
  const targets = paths.length > 0
    ? paths.map((path) => absolute(path, call.cwd))
    : ids.map((id) => storeFile(store, id));
  const images: LoadedImage[] = [];
  for (const target of targets) images.push(await readOne(target));
  return images;
}

/** Describe images in words, for a session whose own model cannot see them. */
export async function describeCall(call: ImageCall): Promise<ImageResult> {
  const raw = call.input ?? {};
  const chosen = pickVisionModel(call.candidates ?? [], call.model, {
    provider: String(raw.provider ?? ""),
    model: String(raw.model ?? ""),
  });
  if (typeof chosen === "string") throw new Error(chosen);
  if (!call.registry?.complete) {
    throw new Error("this pi build cannot call a model from inside a tool");
  }
  const images = await loadTargets(call);
  const prompt = String(raw.prompt ?? "").trim() ||
    "Describe this image in enough detail that another model could answer questions about it.";
  const reply = await call.registry.complete(
    chosen.model ?? chosen,
    describeContext(
      prompt,
      images.map((image) => ({
        data: image.base64,
        mimeType: image.mimeType,
      })),
      Date.now(),
    ),
  );
  const content = (reply as { content?: Array<{ type: string; text?: string }> })
    ?.content ?? [];
  const text = replyText(content);
  if (!text) throw new Error("the vision model returned no text");
  const label = chosen.provider + "/" + chosen.id;
  return {
    content: [{ type: "text", text: "described by " + label + ":\n\n" + text }],
    details: {
      system: "image",
      method: "describe",
      model: label,
      images: images.map((image) => image.path),
    },
  };
}

/** Generate a picture from a prompt, optionally referencing stored entries. */
export async function generateCall(call: ImageCall): Promise<ImageResult> {
  const raw = call.input ?? {};
  const chosen = pickImageModel(call.imageModels ?? [], {
    provider: String(raw.provider ?? ""),
    model: String(raw.model ?? ""),
  });
  if (typeof chosen === "string") throw new Error(chosen);
  if (!call.registry?.generateImages) {
    throw new Error("this pi build cannot generate images from inside a tool");
  }
  const prompt = String(raw.prompt ?? "").trim();
  const input: Array<Record<string, unknown>> = [{
    type: "text",
    text: prompt,
  }];
  const refs = Array.isArray(raw.ids) ? raw.ids.map(String) : [];
  if (refs.length > 0) {
    for (const image of await loadTargets({ ...call, input: { ids: refs } })) {
      input.push({
        type: "image",
        data: image.base64,
        mimeType: image.mimeType,
      });
    }
  }
  const options: Record<string, unknown> = {};
  if (raw.aspectRatio) options.aspectRatio = String(raw.aspectRatio);
  if (raw.size) options.size = String(raw.size);
  const made = generatedImages(
    await call.registry.generateImages(
      chosen.model ?? chosen,
      { input },
      options,
    ),
  );
  if (typeof made === "string") throw new Error(made);
  const label = chosen.provider + "/" + chosen.id;
  return {
    content: [
      {
        type: "text",
        text: "generated by " + label +
          ". Keep it with system=swamp model=image method=open if you want to crop, annotate or compose it.",
      },
      ...made.map((image) => ({
        type: "image" as const,
        data: image.data,
        mimeType: image.mimeType,
      })),
    ],
    details: { system: "image", method: "generate", model: label, prompt },
  };
}

/**
 * Run one image call. The result carries the picture as an image block, which
 * is what puts it in front of the model on the next request and draws it in
 * the pane; the note beside it keeps the model's coordinates in fractions.
 */
export async function runImageCall(call: ImageCall): Promise<ImageResult> {
  const problem = imageInputProblem(call.method, call.input);
  if (problem) throw new Error(problem);
  const vision = modelTakesImages(call.model);
  if (call.method === "capabilities") {
    return {
      content: [{ type: "text", text: capabilitiesText(call) }],
      details: { system: "image", method: call.method, vision },
    };
  }
  if (call.method === "describe") return await describeCall(call);
  if (call.method === "generate") return await generateCall(call);
  if (!vision) {
    throw new Error(
      "this session's model takes text only, so an image block would be " +
        "dropped before it reached you. Switch to a vision-capable model with " +
        "/model, or ask for the picture's path and let the person look. " +
        "Nothing was shown.",
    );
  }
  const images = await loadTargets(call);
  const raw = call.input ?? {};
  const caption = String(raw.caption ?? "").trim();
  const text = [caption, ...images.map(imageNote)].filter(Boolean).join("\n\n");
  return {
    content: [{ type: "text", text }, ...images.map(imageBlock)],
    details: {
      system: "image",
      method: call.method,
      vision,
      images: images.map((image) => ({
        path: image.path,
        mimeType: image.mimeType,
        width: image.width,
        height: image.height,
        bytes: image.bytes,
      })),
    },
  };
}

/**
 * Pi auto-discovers every file in its extensions directory as an extension and
 * refuses one whose default export is not a factory function. This module is a
 * library the addin imports by name, so the inert factory below only satisfies
 * pi's loader: it registers no hooks, tools or commands.
 */
export default function swampIdeImageCallLibrary(): void {
  // Intentionally empty. The addin imports runImageCall by name.
}

