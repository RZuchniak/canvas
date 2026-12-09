import { strFromU8, unzipSync } from "fflate";
import type { SceneElement } from "./domain";

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const encoder = new TextEncoder();
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const bytesLength = (s: string) => encoder.encode(s).length;
function text(
  value: unknown,
  field: string,
  max: number,
  fallback?: string,
): string {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "string" || bytesLength(value) > max)
    throw new Error(`Invalid ${field}.`);
  return value;
}
function list(value: unknown, field: string, max: number): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max)
    throw new Error(`Invalid ${field}; at most ${max} are supported.`);
  return value;
}
function coordinate(value: unknown, field: string, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`Invalid ${field}.`);
  return value;
}
function flag(value: unknown, field: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new Error(`Invalid ${field}.`);
  return value;
}
export interface ArchiveAsset {
  id: string;
  mimeType: string;
  bytes: Uint8Array;
}
export interface ValidatedArchive {
  title: string;
  folder: string;
  elements: SceneElement[];
  assets: ArchiveAsset[];
  comments: Array<{
    body: string;
    x: number;
    y: number;
    elementId: string;
    resolved: boolean;
    replies: Array<{ body: string }>;
  }>;
  actionItems: Array<{ body: string; assignee: string; done: boolean }>;
}
export async function sha256(bytes: Uint8Array): Promise<string> {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as BufferSource),
    ),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
export function validateImage(bytes: Uint8Array, mimeType: string): void {
  if (!bytes.length || bytes.length > MAX_ASSET_BYTES)
    throw new Error("Images must be between 1 byte and 20 MB.");
  const matches =
    mimeType === "image/png"
      ? bytes[0] === 137 &&
        bytes[1] === 80 &&
        bytes[2] === 78 &&
        bytes[3] === 71
      : mimeType === "image/jpeg"
        ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        : mimeType === "image/gif"
          ? strFromU8(bytes.slice(0, 6)) === "GIF87a" ||
            strFromU8(bytes.slice(0, 6)) === "GIF89a"
          : mimeType === "image/webp"
            ? strFromU8(bytes.slice(0, 4)) === "RIFF" &&
              strFromU8(bytes.slice(8, 12)) === "WEBP"
            : false;
  if (!matches)
    throw new Error(
      "Unsupported image or image contents do not match its type. Use PNG, JPEG, WebP, or GIF.",
    );
}
/** Fully validate an untrusted portable archive before any server mutation. */
export async function readArchive(
  bytes: Uint8Array,
  filename: string,
): Promise<ValidatedArchive> {
  if (bytes.length > MAX_BYTES)
    throw new Error("Import files must be below 100 MB.");
  let files: Record<string, Uint8Array> = {};
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let total = 0,
      count = 0;
    files = unzipSync(bytes, {
      filter: (entry) => {
        total += entry.originalSize;
        if (
          ++count > 1000 ||
          total > MAX_BYTES ||
          entry.originalSize >
            (entry.name === "board.json" ? MAX_BYTES : 25 * 1024 * 1024)
        )
          throw new Error("Archive expands beyond supported limits.");
        if (
          entry.name.startsWith("/") ||
          entry.name.includes("\\") ||
          entry.name.split("/").some((p) => p === "..")
        )
          throw new Error("Unsafe archive path.");
        return true;
      },
    });
    if (!files["board.json"])
      throw new Error("The archive is missing board.json.");
  }
  const doc: unknown = JSON.parse(strFromU8(files["board.json"] || bytes));
  if (!object(doc)) throw new Error("Expected a board document.");
  if (
    doc.format !== undefined &&
    (doc.format !== "canvas-board" || (doc.version !== 1 && doc.version !== 2))
  )
    throw new Error("Unsupported board format or version.");
  if (doc.type !== undefined && doc.type !== "excalidraw")
    throw new Error("Unsupported drawing format.");
  if (!Array.isArray(doc.elements) || doc.elements.length > 5000)
    throw new Error("Expected at most 5,000 elements.");
  const ids = new Set<string>();
  const types = new Set([
    "rectangle",
    "diamond",
    "ellipse",
    "arrow",
    "line",
    "freedraw",
    "text",
    "image",
    "frame",
    "magicframe",
    "embeddable",
    "iframe",
  ]);
  const elements = doc.elements
    .map((raw): SceneElement => {
      if (!object(raw)) throw new Error("Invalid board element.");
      const id = text(raw.id, "element identifier", 128);
      if (!id || ids.has(id))
        throw new Error("Element identifiers must be nonempty and unique.");
      ids.add(id);
      if (!types.has(String(raw.type)))
        throw new Error("Unsupported element type.");
      for (const field of ["x", "y", "width", "height"])
        coordinate(raw[field], `element ${field}`);
      if (Number(raw.width) < 0 || Number(raw.height) < 0)
        throw new Error("Element dimensions cannot be negative.");
      if (bytesLength(JSON.stringify(raw)) > 131072)
        throw new Error("An element exceeds the 128 KB limit.");
      flag(raw.isDeleted, "element deletion flag");
      return JSON.parse(JSON.stringify(raw)) as SceneElement;
    })
    .filter((e) => !e.isDeleted);
  const live = new Set(elements.map((e) => e.id));
  for (const e of elements) {
    for (const key of ["containerId", "frameId"])
      if (
        e[key] != null &&
        (typeof e[key] !== "string" || !live.has(e[key] as string))
      )
        throw new Error(`An element has a missing ${key} reference.`);
    for (const key of ["startBinding", "endBinding"])
      if (
        e[key] != null &&
        (!object(e[key]) ||
          typeof e[key].elementId !== "string" ||
          !live.has(e[key].elementId as string))
      )
        throw new Error("An element has a missing connector reference.");
    if (
      e.boundElements != null &&
      (!Array.isArray(e.boundElements) ||
        e.boundElements.some(
          (v) => !object(v) || typeof v.id !== "string" || !live.has(v.id),
        ))
    )
      throw new Error("An element has a missing bound-element reference.");
  }
  const assets: ArchiveAsset[] = [];
  const assetIds = new Set<string>();
  let assetBytes = 0;
  const addAsset = (asset: ArchiveAsset) => {
    if (!asset.id || assetIds.has(asset.id))
      throw new Error("Duplicate or empty image identifier.");
    validateImage(asset.bytes, asset.mimeType);
    assetBytes += asset.bytes.length;
    if (assetBytes > MAX_BYTES)
      throw new Error("Images exceed the 100 MB archive limit.");
    assetIds.add(asset.id);
    assets.push(asset);
  };
  for (const raw of list(doc.assets, "asset list", 1000)) {
    if (!object(raw)) throw new Error("Invalid image manifest.");
    const id = text(raw.id, "image identifier", 128),
      path = text(raw.path, "image path", 256),
      mimeType = text(raw.mimeType, "image type", 50),
      checksum = text(raw.sha256, "image checksum", 64);
    if (
      path !== `assets/${id}` ||
      !files[path] ||
      !/^[0-9a-f]{64}$/.test(checksum) ||
      (await sha256(files[path])) !== checksum
    )
      throw new Error("An image is missing or its checksum is invalid.");
    addAsset({ id, mimeType, bytes: files[path] });
  }
  if (doc.files !== undefined) {
    if (!object(doc.files) || Object.keys(doc.files).length > 1000)
      throw new Error("Invalid embedded image files.");
    for (const [id, raw] of Object.entries(doc.files)) {
      if (!object(raw) || typeof raw.dataURL !== "string")
        throw new Error("Invalid embedded image.");
      const match =
        /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
          raw.dataURL,
        );
      if (!match || match[2].length > MAX_ASSET_BYTES * 1.4)
        throw new Error("Unsupported embedded image.");
      let binary: string;
      try {
        binary = atob(match[2]);
      } catch {
        throw new Error("Invalid embedded image encoding.");
      }
      addAsset({
        id: text(id, "image identifier", 128),
        mimeType: match[1],
        bytes: Uint8Array.from(binary, (c) => c.charCodeAt(0)),
      });
    }
  }
  for (const e of elements)
    if (
      e.type === "image" &&
      (typeof e.fileId !== "string" || !assetIds.has(e.fileId))
    )
      throw new Error("An image element has no image file in this archive.");
  let replyCount = 0;
  const comments = list(doc.comments, "comments", 5000).map((raw) => {
    if (!object(raw)) throw new Error("Invalid comment.");
    const elementId = text(raw.elementId, "comment anchor", 128, "");
    if (elementId && !live.has(elementId))
      throw new Error("A comment points to a missing element.");
    const replies = list(raw.replies, "thread replies", 200).map((reply) => {
      if (!object(reply)) throw new Error("Invalid comment reply.");
      const body = text(reply.body, "reply text", 8000);
      if (!body.trim()) throw new Error("Comment replies cannot be empty.");
      return { body };
    });
    replyCount += replies.length;
    if (replyCount > 5000)
      throw new Error("At most 5000 comment replies are supported per board.");
    return {
      body: text(raw.body, "comment text", 8000),
      x: coordinate(raw.x, "comment x", 0),
      y: coordinate(raw.y, "comment y", 0),
      elementId,
      resolved: flag(raw.resolved, "comment resolution"),
      replies,
    };
  });
  const actionItems = list(doc.actionItems, "action items", 5000).map((raw) => {
    if (!object(raw)) throw new Error("Invalid action item.");
    return {
      body: text(raw.body, "action text", 8000),
      assignee: text(raw.assignee, "assignee", 200, ""),
      done: flag(raw.done, "action completion"),
    };
  });
  return {
    title:
      text(
        doc.title,
        "board title",
        200,
        filename.replace(/\.[^.]+$/, ""),
      ).trim() || "Imported board",
    folder: text(doc.folder, "folder", 200, ""),
    elements,
    assets,
    comments,
    actionItems,
  };
}
