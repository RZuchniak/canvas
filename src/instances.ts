import type { OidcConfig } from "./auth";

export interface CanvasInstance {
  origin: string;
  id: string;
  oidc: OidcConfig | null;
}

export interface InstanceInvite {
  origin: string;
  instanceId: string;
  token: string;
  kind: "board" | "workspace" | "organization" | "admin";
  boardId?: string;
}

const identityPattern = /^[a-f0-9]{64}$/;
const boardPattern = /^[a-zA-Z0-9_-]{1,128}$/;

export function parseInstanceSetup(hash: string) {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const address = params.get("connect");
  const id = params.get("id");
  const boardId = params.get("board");
  if (!address || !id || !identityPattern.test(id) || params.has("join"))
    return null;
  if (boardId !== null && !boardPattern.test(boardId)) return null;
  try {
    return { origin: instanceOrigin(address), id, boardId };
  } catch {
    return null;
  }
}

export function accessibleBoardLink(
  frontend: string,
  boardId: string,
  instance: CanvasInstance | null,
) {
  const url = new URL("/", frontend);
  url.hash = new URLSearchParams({
    ...(instance ? { connect: instance.origin, id: instance.id } : {}),
    board: boardId,
  }).toString();
  return url.href;
}

function safeWebUrl(url: URL) {
  return (
    !url.username &&
    !url.password &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  );
}

export function instanceOrigin(address: string) {
  const url = URL.parse(address.trim());
  if (
    !url ||
    !safeWebUrl(url) ||
    url.pathname !== "/" ||
    (url.search && url.search !== "?mode=shared") ||
    url.hash
  )
    throw new Error(
      "Enter the instance’s HTTPS address, such as https://canvas.example.org.",
    );
  return url.origin;
}

let moveRequest: Promise<{ origin: string; id: string } | null> | undefined;

/** An operator can move a formerly co-located instance to a new HTTPS origin. */
export function movedBoardInstance(address: string) {
  if (instanceOrigin(address) !== location.origin) return Promise.resolve(null);
  moveRequest ??= fetch("/api/board-instance-move", {
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(4000),
  })
    .then(async (response) => {
      if (!response.ok) return null;
      const data = await response.json();
      if (
        typeof data?.origin !== "string" ||
        typeof data.id !== "string" ||
        !identityPattern.test(data.id)
      )
        return null;
      const origin = instanceOrigin(data.origin);
      if (origin === location.origin || !origin.startsWith("https://"))
        return null;
      return { origin, id: data.id };
    })
    .catch(() => null);
  return moveRequest;
}

export async function discoverInstance(
  address: string,
): Promise<CanvasInstance> {
  const origin = instanceOrigin(address);
  let response: Response;
  try {
    response = await fetch(`${origin}/api/instance`, {
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error(
      `Could not reach ${origin}. Check HTTPS and that this frontend is enabled on the instance.`,
    );
  }
  if (!response.ok)
    throw new Error(`Canvas instance returned HTTP ${response.status}.`);
  const data = await response.json().catch(() => null);
  if (
    data?.protocol !== 1 ||
    typeof data.id !== "string" ||
    !identityPattern.test(data.id)
  )
    throw new Error(
      "This address does not advertise a compatible Canvas instance.",
    );
  let oidc: OidcConfig | null = null;
  if (data.oidc) {
    const { issuer, clientId, redirectUri } = data.oidc;
    const url = typeof issuer === "string" ? URL.parse(issuer) : null;
    if (
      !url ||
      !safeWebUrl(url) ||
      url.search ||
      url.hash ||
      typeof clientId !== "string" ||
      !clientId ||
      redirectUri !== `${location.origin}/`
    )
      throw new Error(
        "This instance’s sign-in settings do not match this frontend.",
      );
    oidc = { issuer, clientId, redirectUri };
  }
  return {
    origin,
    id: data.id,
    oidc,
  };
}

export function instanceInviteLink(frontend: string, invite: InstanceInvite) {
  const url = new URL("/", frontend);
  const fragment = new URLSearchParams({
    join: invite.kind,
    instance: invite.origin,
    id: invite.instanceId,
    token: invite.token,
  });
  if (invite.boardId) fragment.set("board", invite.boardId);
  url.hash = fragment.toString();
  return url.toString();
}

export function parseInstanceInvite(hash: string): InstanceInvite | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  if (!params.has("join")) return null;
  const kind = params.get("join");
  const instanceId = params.get("id") || "";
  const token = params.get("token") || "";
  const boardId = params.get("board") || undefined;
  if (
    (kind !== "board" &&
      kind !== "workspace" &&
      kind !== "organization" &&
      kind !== "admin") ||
    !identityPattern.test(instanceId) ||
    !identityPattern.test(token) ||
    (kind === "board" ? !boardId || !boardPattern.test(boardId) : !!boardId)
  )
    throw new Error("This Canvas invitation is incomplete or invalid.");
  return {
    origin: instanceOrigin(params.get("instance") || ""),
    instanceId,
    token,
    kind,
    boardId,
  };
}
