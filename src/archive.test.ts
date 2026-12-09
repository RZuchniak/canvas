import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { readArchive, sha256 } from "./archive";
const element = {
  id: "note",
  type: "rectangle",
  x: 10,
  y: 20,
  width: 200,
  height: 100,
};
const json = (value: unknown) => strToU8(JSON.stringify(value));
describe("portable archive validation before server mutation", () => {
  it("retains resolved comments, completed actions, folders, and image bytes", async () => {
    const bytes = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9fkAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const doc = {
      format: "canvas-board",
      version: 1,
      title: "Workshop",
      folder: "Projects",
      elements: [
        element,
        { ...element, id: "picture", type: "image", fileId: "asset" },
      ],
      comments: [
        { body: "Agreed", elementId: "note", resolved: true, x: 10, y: 20 },
      ],
      actionItems: [{ body: "Ship", assignee: "Alex", done: true }],
      assets: [
        {
          id: "asset",
          path: "assets/asset",
          mimeType: "image/png",
          sha256: await sha256(bytes),
        },
      ],
    };
    const archive = await readArchive(
      zipSync({ "board.json": json(doc), "assets/asset": bytes }),
      "workshop.canvas",
    );
    expect(archive.comments[0].resolved).toBe(true);
    expect(archive.actionItems[0].done).toBe(true);
    expect(archive.folder).toBe("Projects");
    expect(archive.assets[0].bytes).toEqual(bytes);
  });
  it("rejects missing images, bad checksums, duplicate identifiers, and dangling references", async () => {
    await expect(
      readArchive(
        json({ elements: [{ ...element, type: "image", fileId: "missing" }] }),
        "x.json",
      ),
    ).rejects.toThrow("no image file");
    await expect(
      readArchive(json({ elements: [element, element] }), "x.json"),
    ).rejects.toThrow("unique");
    await expect(
      readArchive(
        json({
          elements: [{ ...element, startBinding: { elementId: "missing" } }],
        }),
        "x.json",
      ),
    ).rejects.toThrow("connector");
    await expect(
      readArchive(
        json({
          elements: [element],
          assets: [
            {
              id: "a",
              path: "assets/a",
              mimeType: "image/png",
              sha256: "0".repeat(64),
            },
          ],
        }),
        "x.json",
      ),
    ).rejects.toThrow("checksum");
  });
  it("checks all metadata and embedded images before accepting an import", async () => {
    await expect(
      readArchive(
        json({
          elements: [element],
          comments: [{ body: "x", x: 0, y: "invalid" }],
        }),
        "x.json",
      ),
    ).rejects.toThrow("comment y");
    await expect(
      readArchive(
        json({
          elements: [element],
          actionItems: [{ body: "x", done: "true" }],
        }),
        "x.json",
      ),
    ).rejects.toThrow("completion");
    await expect(
      readArchive(
        json({
          elements: [element],
          files: { x: { dataURL: "https://untrusted/image.png" } },
        }),
        "x.json",
      ),
    ).rejects.toThrow("embedded");
    await expect(
      readArchive(
        json({ format: "canvas-board", version: 3, elements: [] }),
        "x.json",
      ),
    ).rejects.toThrow("format or version");
  });
  it("rejects unsafe archive paths and accepts empty boards", async () => {
    await expect(
      readArchive(
        zipSync({
          "../bad": strToU8("x"),
          "board.json": json({ elements: [] }),
        }),
        "x.canvas",
      ),
    ).rejects.toThrow("Unsafe");
    expect(
      (
        await readArchive(
          json({
            format: "canvas-board",
            version: 1,
            title: "Empty",
            elements: [],
          }),
          "x.json",
        )
      ).elements,
    ).toEqual([]);
  });
  it("preserves ordered threaded replies in v2 and accepts legacy v1 archives", async () => {
    const comments = [
      {
        body: "Decision",
        resolved: true,
        replies: [{ body: "First response" }, { body: "Follow-up" }],
      },
    ];
    const archive = await readArchive(
      json({ format: "canvas-board", version: 2, elements: [], comments }),
      "thread.canvas",
    );
    expect(archive.comments[0].replies).toEqual(comments[0].replies);
    expect(archive.comments[0].resolved).toBe(true);
    const legacy = await readArchive(
      json({
        format: "canvas-board",
        version: 1,
        elements: [],
        comments: [{ body: "Old comment" }],
      }),
      "legacy.canvas",
    );
    expect(legacy.comments[0].replies).toEqual([]);
  });
  it("rejects malformed, empty, and oversized discussions before server writes", async () => {
    for (const replies of [
      [{ body: " " }],
      [{ body: 1 }],
      [{ body: "x".repeat(8001) }],
      Array.from({ length: 201 }, () => ({ body: "Reply" })),
    ]) {
      await expect(
        readArchive(
          json({
            format: "canvas-board",
            version: 2,
            elements: [],
            comments: [{ body: "Root", replies }],
          }),
          "bad.canvas",
        ),
      ).rejects.toThrow();
    }
    await expect(
      readArchive(
        json({
          format: "canvas-board",
          version: 2,
          elements: [],
          comments: Array.from({ length: 26 }, () => ({
            body: "Root",
            replies: Array.from({ length: 200 }, () => ({ body: "Reply" })),
          })),
        }),
        "bad.canvas",
      ),
    ).rejects.toThrow("5000 comment replies");
    await expect(
      readArchive(
        json({ format: "canvas-board", version: "2", elements: [] }),
        "bad.canvas",
      ),
    ).rejects.toThrow("format or version");
  });
});
