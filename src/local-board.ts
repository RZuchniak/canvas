import type { SceneElement } from "./domain";

const DATABASE = "canvas-local-boards";
const DATABASE_VERSION = 1;
const STORE = "boards";

export interface LocalBoardFile {
  id: string;
  dataURL: string;
  mimeType: string;
  created: number;
}

export interface LocalBoard {
  id: string;
  title: string;
  elements: SceneElement[];
  files: Record<string, LocalBoardFile>;
  updatedAt: number;
}

export interface LocalBoardSummary {
  id: string;
  title: string;
  updatedAt: number;
  /** The scene, without image files, for drawing a card preview. */
  elements: SceneElement[];
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined")
    return Promise.reject(new Error("Browser storage is unavailable."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE))
        db.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open browser storage."));
    request.onblocked = () =>
      reject(new Error("Browser storage upgrade is blocked by another tab."));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      let result: T;
      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () =>
        reject(request.error ?? new Error("Browser storage request failed."));
      transaction.oncomplete = () => resolve(result!);
      transaction.onerror = () =>
        reject(
          transaction.error ?? new Error("Browser storage transaction failed."),
        );
      transaction.onabort = () =>
        reject(
          transaction.error ??
            new Error("Browser storage transaction was aborted."),
        );
    });
  } finally {
    db.close();
  }
}

/** Load a locally saved board. Scene and image files are stored together. */
export function loadLocalBoard(id: string): Promise<LocalBoard | undefined> {
  return withStore("readonly", (store) => store.get(id));
}

/** Atomically replace a local board's scene and associated image files. */
export function saveLocalBoard(
  board: Omit<LocalBoard, "updatedAt"> & { updatedAt?: number },
): Promise<void> {
  if (!board.id || !board.title || !Array.isArray(board.elements))
    return Promise.reject(
      new Error("A local board needs an id, title, and scene."),
    );
  const record: LocalBoard = {
    ...board,
    elements: JSON.parse(JSON.stringify(board.elements)) as SceneElement[],
    files: JSON.parse(JSON.stringify(board.files ?? {})) as Record<
      string,
      LocalBoardFile
    >,
    updatedAt: board.updatedAt ?? Date.now(),
  };
  return withStore("readwrite", (store) => store.put(record)).then(
    () => undefined,
  );
}

export async function listLocalBoards(): Promise<LocalBoardSummary[]> {
  const boards = await withStore("readonly", (store) => store.getAll());
  return (boards as LocalBoard[])
    .map(({ id, title, updatedAt, elements }) => ({
      id,
      title,
      updatedAt,
      elements,
    }))
    .sort(
      (a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title),
    );
}

export function deleteLocalBoard(id: string): Promise<void> {
  return withStore("readwrite", (store) => store.delete(id)).then(
    () => undefined,
  );
}

/** Convert a saved board to the portable JSON archive accepted by importBoard. */
export function localBoardArchive(
  board: Pick<LocalBoard, "title" | "elements" | "files">,
): File {
  const elements = board.elements.filter((element) => !element.isDeleted);
  const files = Object.fromEntries(
    elements.flatMap((element) => {
      const id = element.fileId;
      if (
        element.type !== "image" ||
        typeof id !== "string" ||
        !board.files[id]
      )
        return [];
      return [[id, board.files[id]]];
    }),
  );
  const contents = JSON.stringify({
    format: "canvas-board",
    version: 2,
    title: board.title,
    folder: "",
    exportedAt: new Date().toISOString(),
    elements,
    comments: [],
    actionItems: [],
    files,
  });
  return new File(
    [contents],
    `${board.title.replace(/[^a-z0-9-]/gi, "_") || "local_board"}.canvas`,
    {
      type: "application/json",
    },
  );
}
