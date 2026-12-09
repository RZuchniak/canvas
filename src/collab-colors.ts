// One colour per collaborator, so two people on a board are easy to tell
// apart: the cursor, its name tag, their selection outline and their avatar.
const PALETTE = [
  { stroke: "#4263eb", background: "#dbe4ff" },
  { stroke: "#e8590c", background: "#ffe8cc" },
  { stroke: "#0c8599", background: "#c5f6fa" },
  { stroke: "#c2255c", background: "#ffdeeb" },
  { stroke: "#2b8a3e", background: "#d3f9d8" },
  { stroke: "#7048e8", background: "#e5dbff" },
] as const;

export function collaboratorColor(identity: string) {
  let hash = 0;
  for (let i = 0; i < identity.length; i++)
    hash = (hash * 31 + identity.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(hash) % PALETTE.length];
}
