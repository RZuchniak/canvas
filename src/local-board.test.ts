import { expect, it } from "vitest";
import { readArchive } from "./archive";
import { localBoardArchive } from "./local-board";

it("shares images on the board and excludes unused or deleted assets", async () => {
  const dataURL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9fkAAAAASUVORK5CYII=";
  const image = { type: "image", x: 1, y: 1, width: 40, height: 40 };
  const file = (id: string) => ({
    id,
    dataURL,
    mimeType: "image/png",
    created: 0,
  });
  const archive = localBoardArchive({
    title: "Local notes",
    elements: [
      { ...image, id: "visible", fileId: "kept" },
      { ...image, id: "deleted", fileId: "removed", isDeleted: true },
    ],
    files: {
      kept: file("kept"),
      removed: file("removed"),
      unused: file("unused"),
    },
  });
  const decoded = await readArchive(
    new Uint8Array(await archive.arrayBuffer()),
    archive.name,
  );
  expect(decoded.title).toBe("Local notes");
  expect(decoded.elements.map(({ id }) => id)).toEqual(["visible"]);
  expect(decoded.assets.map(({ id }) => id)).toEqual(["kept"]);
});
