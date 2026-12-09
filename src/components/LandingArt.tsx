import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

// The live board behind the sign-in card. Each visit picks one of a few
// scenes (a brainstorm, a kanban board, a retro, a mind map or a flowchart)
// laid out across the whole screen, and three simulated teammates work on
// it in ways that fit that scene. Visitors can drag items, doodle and
// double-click to add their own.

type Kind =
  | "sticky"
  | "card"
  | "task"
  | "bubble"
  | "hub"
  | "step"
  | "decision"
  | "terminal";
type Size = "s" | "m" | "l";
type Art = "chart" | "sketch" | "photo" | "wire";
type Check = { t: string; done?: boolean };
type Tag = { t: string; c: string };
type Note = {
  id: number;
  kind: Kind;
  text: string;
  color: string;
  /** Left and top in percent. For items in a column, y only orders them. */
  x: number;
  y: number;
  r: number;
  size?: Size;
  body?: string;
  checks?: Check[];
  tags?: Tag[];
  /** Initials of the people on an item; colours come from PEOPLE. */
  people?: string[];
  art?: Art;
  done?: boolean;
  z?: number;
  lane?: number;
  /** Item this one is linked to: a mind-map parent or the previous step. */
  parent?: number;
  dots?: string[];
  typing?: string;
  heldBy?: string;
};
type Stroke = { id: number; d: string; color?: string };
type Action =
  | ""
  | "moving"
  | "typing"
  | "adding"
  | "drawing"
  | "voting"
  | "checking";
type Mate = {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  action: Action;
};
type Lane = { title: string; x: number; w: number; tint: string };
type Spot = { x: number; y: number; lane?: number; parent?: number };
type Draft = Omit<Note, "id" | "r" | "x" | "y"> &
  Partial<Pick<Note, "r">> &
  Spot;
type Box = { x: number; y: number; w: number; h: number };
type Layout = {
  boxes: Map<number, Box>;
  laneBottom: number[];
  W: number;
  H: number;
};
type Scene = {
  id: string;
  hint: string;
  lanes?: Lane[];
  start: Note[];
  /** What a teammate adds, or what a double-click adds near a point. */
  make(
    notes: Note[],
    layout: Layout,
    near?: { x: number; y: number },
  ): Draft | null;
  ideas: string[];
  max: number;
  move?(n: Note, notes: Note[]): Spot | null;
  weights: Partial<
    Record<
      | "move"
      | "type"
      | "add"
      | "vote"
      | "check"
      | "archive"
      | "doodle"
      | "look",
      number
    >
  >;
};

const MATES: Mate[] = [
  { id: "maya", name: "Maya", color: "#e64980", x: 72, y: 30, action: "" },
  { id: "leo", name: "Leo", color: "#0c8599", x: 30, y: 80, action: "" },
  { id: "ines", name: "Ines", color: "#e8590c", x: 84, y: 76, action: "" },
];
const PEOPLE: Record<string, string> = {
  M: "#e64980",
  L: "#0c8599",
  I: "#e8590c",
  S: "#7048e8",
  A: "#2f9e44",
  Y: "#6965db",
};
const pick = <T,>(list: readonly T[]) =>
  list[Math.floor(Math.random() * list.length)];
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const Y = "#ffe58a",
  G = "#c9f0d8",
  B = "#d9e1ff",
  P = "#ffd6e0",
  V = "#eadcff";
const STICKY = [Y, G, B, P, V];
const TAGS = {
  design: { t: "Design", c: "#ffe3ec" },
  core: { t: "Core", c: "#e0e7ff" },
  growth: { t: "Growth", c: "#d3f9d8" },
  bug: { t: "Bug", c: "#ffe8cc" },
  security: { t: "Security", c: "#f3d9fa" },
  research: { t: "Research", c: "#fff3bf" },
};

let ids = 1;
const n = (p: Omit<Note, "id" | "r"> & { r?: number }): Note => ({
  id: ids++,
  r: 0,
  ...p,
});

const LANE_TOP = 5; // percent
const LANE_HEAD = 44; // px
const LANE_PAD = 8; // px
const GAP = 10; // px
const laneAt = (lanes: Lane[], x: number) =>
  lanes.reduce(
    (best, l, i) =>
      Math.abs(l.x + l.w / 2 - x) <
      Math.abs(lanes[best].x + lanes[best].w / 2 - x)
        ? i
        : best,
    0,
  );
/** Columns spread across the whole board, behind the card too. */
const spread = (titles: [string, string][]): Lane[] => {
  const w = 96 / titles.length;
  return titles.map(([title, tint], i) => ({
    title,
    tint,
    x: 2 + i * w,
    w: w - 1.2,
  }));
};
let order = 200;
const bottom = () => ++order;

function brainstorm(): Scene {
  const s = (
    x: number,
    y: number,
    r: number,
    color: string,
    size: Size,
    text: string,
    extra: Partial<Note> = {},
  ) => n({ kind: "sticky", x, y, r, color, size, text, ...extra });
  const c = (
    x: number,
    y: number,
    size: Size,
    text: string,
    extra: Partial<Note> = {},
  ) => n({ kind: "card", x, y, color: "#fff", size, text, ...extra });
  return {
    id: "brainstorm",
    hint: "Drag the notes, doodle on the board, or double-click to add one.",
    start: [
      s(2, 6, -4, Y, "m", "Ship the beta before the holidays"),
      s(17, 31, 3, P, "s", "Dark mode?"),
      c(1.5, 47, "l", "Onboarding ideas", {
        checks: [
          { t: "Shorter sign-up", done: true },
          { t: "Sample board on day one" },
          { t: "Nudge to invite the team" },
        ],
        people: ["M", "L"],
      }),
      c(19, 66, "m", "New home screen", { art: "sketch", tags: [TAGS.design] }),
      s(33, 3, 2, G, "l", "Ask users what's confusing about sharing", {
        body: "From last week's interviews",
        people: ["I"],
      }),
      s(46, 38, -2, B, "m", "Weekly demo, every Friday"),
      c(36, 70, "m", "Sign-ups this month", {
        art: "chart",
        body: "Up 18% since the new landing page",
      }),
      s(55, 78, -3, Y, "s", "Keyboard shortcuts"),
      s(
        63,
        5,
        3,
        V,
        "l",
        "What if templates were shared across the whole team?",
        { people: ["S", "M"], dots: ["#e64980", "#0c8599"] },
      ),
      s(82, 9, -5, P, "s", "Faster export"),
      c(66, 40, "m", "Launch checklist", {
        checks: [
          { t: "Press kit", done: true },
          { t: "Demo video", done: true },
          { t: "Changelog" },
        ],
        tags: [TAGS.growth],
      }),
      s(83, 42, 4, G, "m", "Polish the empty states", { tags: [TAGS.design] }),
      c(77, 70, "l", "Moodboard", {
        art: "photo",
        body: "Calm, lots of white space",
      }),
    ],
    ideas: [
      "Interview five users",
      "Shorter onboarding",
      "Comments on frames",
      "Templates for retros",
      "Share a board with one link",
      "What do people export the most?",
      "Fewer clicks to share",
    ],
    max: 18,
    make: (_, __, near) => ({
      kind: "sticky",
      text: "",
      color: pick(STICKY),
      size: pick<Size>(["s", "m", "m", "l"]),
      r: Math.round(rand(-5, 5)),
      x: near ? clamp(near.x - 5, 0, 90) : rand(2, 88),
      y: near ? clamp(near.y - 5, 0, 86) : rand(4, 80),
    }),
    move: () => ({ x: rand(1, 88), y: rand(3, 82) }),
    weights: {
      move: 0.22,
      type: 0.2,
      add: 0.18,
      vote: 0.12,
      check: 0.12,
      doodle: 0.1,
      look: 0.06,
    },
  };
}

function kanban(): Scene {
  const lanes = spread([
    ["To do", "#f3f3f7"],
    ["Doing", "#eef4ff"],
    ["Review", "#fff8e6"],
    ["Done", "#eefaf1"],
  ]);
  const card = (lane: number, text: string, extra: Partial<Note> = {}) =>
    n({ kind: "card", lane, text, color: "#fff", x: 0, y: bottom(), ...extra });
  return {
    id: "kanban",
    hint: "Drag cards between columns, doodle, or double-click to add one.",
    lanes,
    start: [
      card(0, "Audit log", { tags: [TAGS.security] }),
      card(0, "Pricing page copy", { tags: [TAGS.growth], people: ["I"] }),
      card(0, "New invite flow", { art: "wire", people: ["M"] }),
      card(0, "Team templates", { people: ["S"] }),
      card(1, "Board search", {
        tags: [TAGS.core],
        checks: [
          { t: "Index titles", done: true },
          { t: "Search text", done: true },
          { t: "Filters" },
        ],
        people: ["L", "M"],
      }),
      card(1, "Mobile layout", {
        body: "Sidebar folds away under 760px",
        people: ["M"],
      }),
      card(2, "Export to PDF", { tags: [TAGS.core], people: ["I"] }),
      card(2, "Home screen redesign", { art: "sketch", tags: [TAGS.design] }),
      card(3, "Fix the login flicker", { tags: [TAGS.bug] }),
      card(3, "Onboarding tour", {
        checks: [
          { t: "Steps", done: true },
          { t: "Copy", done: true },
        ],
        people: ["L"],
      }),
    ],
    ideas: [
      "Release notes",
      "Billing settings",
      "Faster sync on slow networks",
      "Dark mode",
      "Board covers",
      "Undo for deleted boards",
      "Mention alerts in Slack",
      "Usage emails",
    ],
    max: 16,
    make: (_, layout, near) => {
      const lane = near ? laneAt(lanes, near.x) : pick([0, 0, 0, 1]);
      if ((layout.laneBottom[lane] ?? 0) > 74) return null;
      return {
        kind: "card",
        text: "",
        color: "#fff",
        lane,
        x: lanes[lane].x,
        y: near ? near.y : bottom(),
        tags: Math.random() < 0.5 ? [pick(Object.values(TAGS))] : undefined,
        people: Math.random() < 0.5 ? [pick(["M", "L", "I", "S"])] : undefined,
      };
    },
    // Cards move one column forward and join the bottom of it.
    move: (item) => {
      const next = (item.lane ?? 0) + 1;
      if (next >= lanes.length) return null;
      return { lane: next, x: lanes[next].x, y: bottom() };
    },
    weights: {
      move: 0.32,
      type: 0.14,
      add: 0.16,
      check: 0.14,
      archive: 0.1,
      doodle: 0.08,
      look: 0.06,
    },
  };
}

function retro(): Scene {
  const lanes = spread([
    ["Went well", "#eefaf1"],
    ["To improve", "#fff8e6"],
    ["Ideas", "#eef4ff"],
    ["Action items", "#f6f1ff"],
  ]);
  const fills = [G, Y, B];
  const note = (lane: number, text: string, extra: Partial<Note> = {}) =>
    n({
      kind: "sticky",
      lane,
      text,
      color: fills[lane],
      x: 0,
      y: bottom(),
      ...extra,
    });
  const task = (text: string, who: string, done = false) =>
    n({
      kind: "task",
      lane: 3,
      text,
      color: "#fff",
      x: 0,
      y: bottom(),
      people: [who],
      done,
    });
  return {
    id: "retro",
    hint: "Move the notes, vote with dots, or double-click a column to add one.",
    lanes,
    start: [
      note(0, "Demo day went great, people loved seeing the live board", {
        dots: ["#e64980", "#0c8599", "#e8590c"],
        people: ["S"],
      }),
      note(0, "Fewer meetings"),
      note(0, "Release went out on time", { dots: ["#0c8599"] }),
      note(1, "Design reviews came too late to change much", {
        dots: ["#e64980", "#e8590c"],
        people: ["M"],
      }),
      note(1, "Flaky tests", { body: "Three reruns on Tuesday alone" }),
      note(2, "Pair on hard bugs"),
      note(2, "Write decisions down in one place", {
        body: "Maybe one board per project?",
        people: ["L"],
      }),
      task("Book design reviews a week earlier", "M"),
      task("Fix the two flaky tests", "L", true),
      task("Try pairing on Fridays", "I"),
    ],
    ideas: [
      "Clear sprint goal",
      "Shorter standups",
      "Quicker code reviews",
      "More time with users",
      "Great teamwork this week",
      "Too much context switching",
    ],
    max: 18,
    make: (_, layout, near) => {
      const lane = near ? laneAt(lanes, near.x) : pick([0, 1, 2, 2, 3]);
      if ((layout.laneBottom[lane] ?? 0) > 76) return null;
      const base = {
        lane,
        x: lanes[lane].x,
        y: near ? near.y : bottom(),
        text: "",
      };
      return lane === 3
        ? {
            ...base,
            kind: "task",
            color: "#fff",
            people: [pick(["M", "L", "I", "S"])],
          }
        : { ...base, kind: "sticky", color: fills[lane] };
    },
    move: (item) => {
      if (item.lane === 3) return null;
      const lane = pick([0, 1, 2].filter((l) => l !== item.lane));
      return { lane, x: lanes[lane].x, y: bottom() };
    },
    weights: {
      add: 0.24,
      vote: 0.24,
      type: 0.16,
      check: 0.14,
      move: 0.08,
      doodle: 0.08,
      look: 0.06,
    },
  };
}

function mindmap(): Scene {
  const hub = n({
    kind: "hub",
    text: "Launch week",
    color: "#6965db",
    x: 45,
    y: 46,
  });
  const ring = (angle: number, rx = 36, ry = 37) => ({
    x: clamp(48 + Math.cos(angle) * rx - 5, 1, 86),
    y: clamp(48 + Math.sin(angle) * ry - 3, 3, 86),
  });
  const kid = (angle: number, text: string, extra: Partial<Note> = {}) =>
    n({
      kind: "bubble",
      text,
      color: "#6965db",
      parent: hub.id,
      ...ring(angle),
      ...extra,
    });
  const press = kid(-2.6, "Press kit", {
    kind: "card",
    size: "m",
    color: "#fff",
    checks: [
      { t: "Logos", done: true },
      { t: "Screenshots" },
      { t: "Founder quote" },
    ],
  });
  const video = kid(-1.55, "Demo video", {
    kind: "card",
    size: "m",
    color: "#fff",
    art: "photo",
    people: ["I"],
  });
  const post = kid(-0.55, "Launch post", {
    kind: "card",
    size: "m",
    color: "#fff",
    body: "Draft by Tuesday, then a read from the whole team",
  });
  const social = kid(0.25, "Social posts", { tags: [TAGS.growth] });
  const invites = kid(1.0, "Beta invites", { people: ["M", "L", "S"] });
  const faq = kid(1.7, "FAQ page");
  const qa = kid(2.35, "Live Q&A", { body: "Thursday at 5" });
  const partners = kid(3.05, "Partner emails");
  const leaf = (parent: Note, dx: number, dy: number, text: string) =>
    n({
      kind: "bubble",
      size: "s",
      text,
      color: "#9c98f0",
      parent: parent.id,
      x: clamp(parent.x + dx, 1, 88),
      y: clamp(parent.y + dy, 2, 88),
    });
  return {
    id: "mindmap",
    hint: "Drag the ideas around, doodle, or double-click to branch out.",
    start: [
      hub,
      press,
      video,
      post,
      social,
      invites,
      faq,
      qa,
      partners,
      leaf(video, 13, -2, "Script"),
      leaf(video, 13, 8, "Voiceover"),
      leaf(social, 12, -6, "Short clip"),
      leaf(social, 12, 4, "Thread"),
      leaf(partners, -1, -14, "Thank-you notes"),
    ],
    ideas: [
      "Changelog",
      "Dinner",
      "Swag",
      "Press list",
      "Office hours",
      "Customer stories",
      "Welcome email",
    ],
    max: 22,
    make: (notes, layout, near) => {
      const branches = notes.filter((x) => x.parent === hub.id);
      const dist = (x: Note) => {
        const q = layout.boxes.get(x.id);
        return q && near ? Math.hypot(q.x - near.x, q.y - near.y) : 999;
      };
      const parent = near
        ? branches.reduce(
            (a, b) => (dist(a) < dist(b) ? a : b),
            branches[0] ?? hub,
          )
        : pick(branches.length ? branches : [hub]);
      const from = layout.boxes.get(parent.id) ?? {
        x: parent.x,
        y: parent.y,
        w: 8,
        h: 4,
      };
      const away = Math.atan2(from.y - 48, from.x - 48) + rand(-0.8, 0.8);
      return {
        kind: "bubble",
        size: "s",
        text: "",
        color: "#9c98f0",
        parent: parent.id,
        x: near
          ? clamp(near.x - 4, 0, 90)
          : clamp(from.x + Math.cos(away) * rand(10, 14), 1, 88),
        y: near
          ? clamp(near.y - 2, 0, 88)
          : clamp(from.y + Math.sin(away) * rand(10, 16), 2, 88),
      };
    },
    move: (item) =>
      item.kind === "hub"
        ? null
        : {
            x: clamp(item.x + rand(-4, 4), 1, 88),
            y: clamp(item.y + rand(-5, 5), 2, 88),
          },
    weights: {
      add: 0.28,
      type: 0.2,
      move: 0.18,
      check: 0.1,
      doodle: 0.12,
      look: 0.1,
    },
  };
}

function flowchart(): Scene {
  const blue = "#d0ebff",
    green = "#d3f9d8",
    amber = "#fff3bf";
  const chain: Note[] = [];
  const add = (
    kind: Kind,
    x: number,
    y: number,
    text: string,
    extra: Partial<Note> = {},
  ) => {
    const item = n({
      kind,
      x,
      y,
      text,
      color: blue,
      parent: chain.at(-1)?.id,
      ...extra,
    });
    chain.push(item);
    return item;
  };
  add("terminal", 3, 9, "New request", { color: "#fff" });
  add("step", 19, 7, "Triage", {
    body: "Within one working day",
    people: ["M"],
  });
  add("decision", 38, 5, "Bug or feature?", { color: amber });
  add("step", 54, 7, "Write a short spec", {
    checks: [{ t: "Problem", done: true }, { t: "Scope" }, { t: "Risks" }],
    size: "l",
  });
  add("step", 76, 8, "Design review", { people: ["I", "S"], art: "sketch" });
  add("step", 78, 46, "Build it", {
    tags: [TAGS.core],
    color: green,
    people: ["L"],
  });
  add("step", 58, 48, "Code review", { color: green });
  add("decision", 40, 44, "Tests pass?", { color: amber });
  add("step", 19, 47, "Ship to beta", {
    color: green,
    body: "Ten teams first",
  });
  add("step", 3, 70, "Watch the numbers", {
    art: "chart",
    color: "#fff",
    size: "l",
  });
  return {
    id: "flowchart",
    hint: "Drag the steps, doodle, or double-click to add a note.",
    start: [
      ...chain,
      n({
        kind: "sticky",
        x: 33,
        y: 76,
        r: -3,
        color: Y,
        size: "m",
        text: "Ask Leo about the edge cases here",
        people: ["A"],
      }),
      n({
        kind: "sticky",
        x: 84,
        y: 76,
        r: 4,
        color: P,
        size: "s",
        text: "Can we skip review for copy changes?",
      }),
    ],
    ideas: [
      "Tell the customer",
      "Write it up",
      "Get feedback",
      "Close the request",
      "Update the docs",
      "Celebrate",
    ],
    max: 18,
    // A new step continues the chain from its last step, along the bottom row.
    make: (all, layout, near) => {
      if (near)
        return {
          kind: "sticky",
          text: "",
          color: pick([Y, P, G]),
          size: "s",
          r: Math.round(rand(-4, 4)),
          x: clamp(near.x - 5, 0, 90),
          y: clamp(near.y - 5, 0, 86),
        };
      const steps = all.filter(
        (x) =>
          x.kind === "step" || x.kind === "decision" || x.kind === "terminal",
      );
      const last = steps.reduce((a, b) => (a.id > b.id ? a : b));
      const box = layout.boxes.get(last.id) ?? {
        x: last.x,
        y: last.y,
        w: 12,
        h: 8,
      };
      const nextX = box.x + box.w + 5;
      if (nextX > 82 || box.y < 60) return null;
      return {
        kind: "step",
        text: "",
        color: green,
        parent: last.id,
        x: nextX,
        y: box.y + rand(-2, 2),
      };
    },
    move: (item) =>
      item.kind === "sticky" ? { x: rand(2, 86), y: rand(62, 82) } : null,
    weights: {
      type: 0.26,
      check: 0.18,
      add: 0.16,
      move: 0.08,
      vote: 0.1,
      doodle: 0.12,
      look: 0.1,
    },
  };
}

const SCENES = [brainstorm, kanban, retro, mindmap, flowchart];

/** Small pictures for cards that carry an image. */
function CardArt({ art }: { art: Art }) {
  if (art === "chart")
    return (
      <svg className="ln-art" viewBox="0 0 160 64" preserveAspectRatio="none">
        <rect width="160" height="64" rx="6" fill="#f4f3ff" />
        {[18, 26, 22, 34, 30, 42, 48].map((h, i) => (
          <rect
            key={i}
            x={14 + i * 20}
            y={56 - h}
            width="11"
            height={h}
            rx="2.5"
            fill={i === 6 ? "#6965db" : "#c9c6f7"}
          />
        ))}
      </svg>
    );
  if (art === "photo")
    return (
      <svg
        className="ln-art"
        viewBox="0 0 160 70"
        preserveAspectRatio="xMidYMid slice"
      >
        <rect width="160" height="70" fill="#dbeafe" />
        <circle cx="122" cy="20" r="9" fill="#ffd43b" />
        <path d="M0 70 L44 30 L74 54 L100 36 L160 70Z" fill="#8ce99a" />
        <path d="M0 70 L28 50 L60 70Z" fill="#51cf66" />
      </svg>
    );
  if (art === "wire")
    return (
      <svg className="ln-art" viewBox="0 0 160 64" preserveAspectRatio="none">
        <rect width="160" height="64" rx="6" fill="#f6f6f9" />
        <rect x="12" y="10" width="62" height="8" rx="4" fill="#d6d6e2" />
        <rect
          x="12"
          y="26"
          width="136"
          height="10"
          rx="5"
          fill="#fff"
          stroke="#d6d6e2"
        />
        <rect x="12" y="42" width="44" height="12" rx="6" fill="#6965db" />
      </svg>
    );
  return (
    <svg className="ln-art" viewBox="0 0 160 64" preserveAspectRatio="none">
      <rect width="160" height="64" rx="6" fill="#fafaf7" />
      <g fill="none" stroke="#9a9ab0" strokeWidth="1.6" strokeLinecap="round">
        <path d="M12 12 Q50 9 90 12" />
        <rect x="12" y="20" width="58" height="34" rx="4" />
        <path d="M80 24 Q110 22 146 25 M80 33 Q108 31 140 34 M80 42 Q100 41 120 43" />
        <circle cx="134" cy="12" r="5" />
      </g>
    </svg>
  );
}

/** The live board on the sign-in screen. */
export function LandingArt() {
  const scene = useMemo(() => pick(SCENES)(), []);
  const root = useRef<HTMLDivElement>(null);
  const [notes, setNotes] = useState(scene.start);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [board, setBoard] = useState({ w: 1200, h: 800 });
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const draw = useRef<{ id: number; points: string[] } | null>(null);
  const nextId = useRef(1000);
  const topZ = useRef(20);

  // Measure the board and every item, so columns stack by real heights and
  // connector lines meet the edges of what they join.
  useLayoutEffect(() => {
    const el = root.current!;
    const read = () =>
      setBoard({ w: el.clientWidth || 1200, h: el.clientHeight || 800 });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const els = useRef(new Map<number, HTMLDivElement>());
  const sizes = useRef(new Map<number, { w: number; h: number }>());
  const [, remeasured] = useState(0);
  useLayoutEffect(() => {
    let changed = false;
    sizes.current.forEach((_, id) => {
      if (!els.current.has(id)) sizes.current.delete(id);
    });
    els.current.forEach((el, id) => {
      const w = el.offsetWidth,
        h = el.offsetHeight;
      const old = sizes.current.get(id);
      if (!old || old.w !== w || old.h !== h) {
        sizes.current.set(id, { w, h });
        changed = true;
      }
    });
    if (changed) remeasured((v) => v + 1);
  });

  // The sign-in card sits on the board as a frame. Measure it (offsets
  // ignore its entry animation) and keep the board's work around it: a
  // keep-out box in percent, with room for the frame's label above it.
  // On narrow screens there is no room beside the card, so the board stays
  // as it is and the card simply sits on top.
  const [keep, setKeep] = useState<Box | null>(null);
  const keepRef = useRef(keep);
  keepRef.current = keep;
  useLayoutEffect(() => {
    const board = root.current!;
    const main = board.closest<HTMLElement>(".canvas-landing");
    const card = main?.querySelector<HTMLElement>(".landing-content");
    if (!main || !card) return;
    const read = () => {
      const W = board.clientWidth,
        H = board.clientHeight;
      if (!W || !H) return;
      const gap = 28,
        label = 36;
      const left = card.offsetLeft - gap,
        right = card.offsetLeft + card.offsetWidth + gap,
        top = Math.max(0, card.offsetTop - label - gap),
        bottom = Math.min(H, card.offsetTop + card.offsetHeight + gap);
      const room = Math.min(left, W - right);
      const next =
        W >= 1000 && room >= 250
          ? {
              x: (left / W) * 100,
              y: (top / H) * 100,
              w: ((right - left) / W) * 100,
              h: ((bottom - top) / H) * 100,
            }
          : null;
      setKeep((prev) =>
        prev && next && Object.keys(next).every(
          (k) => Math.abs(prev[k as keyof Box] - next[k as keyof Box]) < 0.4,
        )
          ? prev
          : prev === next
            ? prev
            : next,
      );
      main.toggleAttribute("data-fitted", !!next);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(board);
    ro.observe(card);
    return () => {
      ro.disconnect();
      main.removeAttribute("data-fitted");
    };
  }, []);

  // Lay the scene out around the card whenever the card's box changes.
  const baseLanes = useMemo(
    () => scene.lanes?.map((l) => ({ ...l })),
    [scene],
  );
  const [, refit] = useState(0);
  useLayoutEffect(() => {
    const el = root.current!;
    const W = el.clientWidth || 1200,
      H = el.clientHeight || 800;
    if (scene.lanes && baseLanes) {
      if (!keep) scene.lanes.forEach((l, i) => Object.assign(l, baseLanes[i]));
      else {
        // Columns split either side of the card, packed against its edges.
        const all = scene.lanes.length,
          nL = Math.ceil(all / 2),
          nR = all - nL;
        const L = keep.x,
          R = keep.x + keep.w;
        const w = Math.min((L - 1.5) / nL, (98.5 - R) / Math.max(1, nR));
        scene.lanes.forEach((l, i) => {
          l.x = i < nL ? L - (nL - i) * w : R + (i - nL) * w;
          l.w = w - 1.2;
        });
      }
      refit((v) => v + 1);
    }
    if (!keep) return;
    const sz = (x: Note) => {
      const m = sizes.current.get(x.id) ?? { w: 170, h: 120 };
      return { w: (m.w / W) * 100, h: (m.h / H) * 100 };
    };
    const sides = [
      { from: 1.5, to: keep.x },
      { from: keep.x + keep.w, to: 98.5 },
    ];
    const mid = keep.x + keep.w / 2;
    const TOP = 4,
      FLOOR = 93;
    const pos = new Map<number, { x: number; y: number }>();
    // One column of items spread evenly down a side.
    const column = (
      list: Note[],
      side: { from: number; to: number },
      x: (w: number) => number,
      jitter = 0,
      top = TOP,
    ) => {
      const total = list.reduce((t, it) => t + sz(it).h, 0);
      const room = FLOOR - top;
      const gapY =
        list.length > 1
          ? clamp((room - total) / (list.length - 1), 1.2, 9)
          : 0;
      let y = top + Math.max(0, (room - total - gapY * (list.length - 1)) / 2);
      list.forEach((it) => {
        const s = sz(it);
        const left = clamp(
          x(s.w) + rand(-jitter, jitter),
          side.from,
          Math.max(side.from, side.to - s.w),
        );
        pos.set(it.id, {
          x: left,
          y: clamp(y + rand(-jitter, jitter), 1, 99 - s.h),
        });
        y += s.h + gapY;
      });
    };
    // Several columns per side when there is room, filled shortest first.
    const masonry = (list: Note[], side: { from: number; to: number }) => {
      if (!list.length) return;
      const span = side.to - side.from;
      const widest = Math.max(...list.map((it) => sz(it).w));
      const cols = clamp(Math.round(span / (widest + 1.5)), 1, 3);
      const colW = span / cols;
      const groups: Note[][] = Array.from({ length: cols }, () => []);
      const heights = new Array<number>(cols).fill(0);
      list.forEach((it) => {
        const c = heights.indexOf(Math.min(...heights));
        groups[c].push(it);
        heights[c] += sz(it).h + 2;
      });
      groups.forEach((g, c) =>
        column(
          g,
          side,
          (w) => side.from + c * colW + (colW - w) / 2,
          scene.id === "brainstorm" ? 1 : 0.4,
          TOP + (c % 2) * 3,
        ),
      );
    };
    const free = notes.filter((x) => x.lane === undefined);
    const sideOf = (x: Note) => (x.x + sz(x).w / 2 < mid ? 0 : 1);
    if (scene.id === "flowchart") {
      // The process runs down the left of the card and back up the right.
      const steps = free.filter((x) => x.kind !== "sticky");
      const extras = free.filter((x) => x.kind === "sticky");
      const half = Math.ceil(steps.length / 2);
      const two = (side: { from: number; to: number }) =>
        side.to - side.from >= 2 * 13 + 3;
      const lanesFor = (i: number) => {
        const side = sides[i];
        const roomy = two(side);
        const inner = (w: number) =>
          i === 0 ? side.to - w - 1 : side.from + 1;
        const centre = (w: number) => side.from + (side.to - side.from - w) / 2;
        return { side, roomy, at: roomy ? inner : centre };
      };
      const l = lanesFor(0),
        r = lanesFor(1);
      column(steps.slice(0, half), l.side, l.at, 0, TOP);
      column(steps.slice(half).reverse(), r.side, r.at, 0, TOP);
      extras.forEach((it, i) => {
        const side = sides[i % 2];
        const s = sz(it);
        const outer =
          i % 2 === 0 ? side.from : Math.max(side.from, side.to - s.w);
        pos.set(it.id, {
          x: outer,
          y: i % 2 === 0 ? 58 : 30,
        });
      });
    } else {
      const hub = free.find((x) => x.kind === "hub");
      if (hub) {
        const s = sz(hub);
        pos.set(hub.id, {
          x: mid - s.w / 2,
          y: keep.y + keep.h / 2 - s.h / 2,
        });
      }
      const rest = free.filter((x) => x !== hub);
      const groups: Note[][] = [[], []];
      if (scene.id === "mindmap" && hub) {
        // Each branch is followed by its own leaves, on the same side.
        const branches = rest
          .filter((x) => x.parent === hub.id || x.parent === undefined)
          .sort((a, b) => a.y - b.y);
        branches.forEach((b) => {
          const side = sideOf(b);
          groups[side].push(b, ...rest.filter((x) => x.parent === b.id));
        });
      } else {
        rest
          .slice()
          .sort((a, b) => a.y - b.y)
          .forEach((x) => groups[sideOf(x)].push(x));
      }
      masonry(groups[0], sides[0]);
      masonry(groups[1], sides[1]);
    }
    if (pos.size)
      setNotes((all) =>
        all.map((x) => {
          const p = pos.get(x.id);
          return p ? { ...x, ...p } : x;
        }),
      );
    // Only the card's box should re-run this; notes are read as they are.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keep, scene, baseLanes]);
  /** A point moved out from behind the card, for cursors and doodles. */
  const outside = (p: { x: number; y: number }) => {
    const k = keepRef.current;
    if (!k) return p;
    // Leave room on the left for the cursor's name tag, which points right.
    if (p.x < k.x - 7 || p.x > k.x + k.w || p.y < k.y || p.y > k.y + k.h)
      return p;
    return { ...p, x: p.x < k.x + k.w / 2 ? k.x - 7 : k.x + k.w + 1 };
  };

  const W = board.w,
    H = board.h;
  const boxes = new Map<number, Box>();
  const placed = new Map<
    number,
    { left: string; top: string; width?: string }
  >();
  const laneBottom: number[] = [];
  const sizeOf = (id: number) => sizes.current.get(id) ?? { w: 160, h: 90 };
  scene.lanes?.forEach((l, i) => {
    let top = (LANE_TOP / 100) * H + LANE_HEAD;
    notes
      .filter((x) => x.lane === i)
      .sort((a, b) => a.y - b.y)
      .forEach((x) => {
        const sz = sizeOf(x.id);
        const width = `calc(${l.w}% - ${LANE_PAD * 2}px)`;
        if (x.id !== active) {
          placed.set(x.id, {
            left: `calc(${l.x}% + ${LANE_PAD}px)`,
            top: `${top}px`,
            width,
          });
          boxes.set(x.id, {
            x: l.x + (LANE_PAD / W) * 100,
            y: (top / H) * 100,
            w: (sz.w / W) * 100,
            h: (sz.h / H) * 100,
          });
        } else {
          placed.set(x.id, { left: `${x.x}%`, top: `${x.y}%`, width });
        }
        top += sz.h + GAP;
      });
    laneBottom[i] = (top / H) * 100;
  });
  notes.forEach((x) => {
    if (boxes.has(x.id)) return;
    const sz = sizeOf(x.id);
    const w = (sz.w / W) * 100,
      h = (sz.h / H) * 100;
    let left = x.x;
    // Nothing hides behind the card: an item that lands there, from a
    // teammate or after a drop, shows beside it instead. The mind map's
    // centre is the exception; its branches reach out from under the card.
    if (
      keep &&
      x.id !== active &&
      x.lane === undefined &&
      x.kind !== "hub" &&
      left < keep.x + keep.w &&
      left + w > keep.x &&
      x.y < keep.y + keep.h &&
      x.y + h > keep.y
    )
      left =
        left + w / 2 < keep.x + keep.w / 2
          ? Math.max(0.5, keep.x - w)
          : keep.x + keep.w;
    if (!placed.has(x.id))
      placed.set(x.id, { left: `${left}%`, top: `${x.y}%` });
    boxes.set(x.id, { x: left, y: x.y, w, h });
  });
  const layoutRef = useRef<Layout>({ boxes, laneBottom, W, H });
  layoutRef.current = { boxes, laneBottom, W, H };

  const toPercent = (event: { clientX: number; clientY: number }) => {
    const box = root.current!.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * 100,
      y: ((event.clientY - box.top) / box.height) * 100,
    };
  };

  const notesRef = useRef(notes);
  notesRef.current = notes;
  const activeRef = useRef(active);
  activeRef.current = active;
  const [mates, setMates] = useState<Mate[]>(MATES);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let alive = true;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const wait = (ms: number) =>
      new Promise<void>((done) => {
        const t = setTimeout(() => {
          timers.delete(t);
          done();
        }, ms);
        timers.add(t);
      });
    const claimed = new Set<number>();
    const put = (id: string, patch: Partial<Mate>) =>
      setMates((all) => all.map((m) => (m.id === id ? { ...m, ...patch } : m)));
    const patchNote = (
      id: number,
      patch: Partial<Note> | ((n: Note) => Partial<Note>),
    ) =>
      setNotes((all) =>
        all.map((x) =>
          x.id === id
            ? { ...x, ...(typeof patch === "function" ? patch(x) : patch) }
            : x,
        ),
      );
    const free = (filter: (n: Note) => boolean = () => true) =>
      notesRef.current.filter(
        (x) => x.id !== activeRef.current && !claimed.has(x.id) && filter(x),
      );
    const at = (id: number, fx = 0.3, fy = 0.4) => {
      const b = layoutRef.current.boxes.get(id);
      return b ? { x: b.x + b.w * fx, y: b.y + b.h * fy } : null;
    };
    const reach = (
      mate: Mate,
      p: { x: number; y: number } | null,
      action: Action = "",
    ) => {
      if (p) {
        const q = outside(p);
        put(mate.id, { x: clamp(q.x, 1, 96), y: clamp(q.y, 1, 94), action });
      }
    };
    const typeInto = async (id: number, text: string, mate: Mate) => {
      patchNote(id, { text: "", typing: mate.color });
      for (let i = 1; i <= text.length && alive; i++) {
        await wait(rand(55, 120));
        patchNote(id, { text: text.slice(0, i) });
      }
      await wait(350);
      patchNote(id, { typing: undefined });
    };

    const moveOne = async (mate: Mate) => {
      const move = scene.move;
      if (!move) return false;
      const choices = free(
        (x) => x.kind !== "hub" && !!move(x, notesRef.current),
      );
      if (!choices.length) return false;
      const item = pick(choices);
      claimed.add(item.id);
      reach(mate, at(item.id));
      await wait(950);
      const to = move(item, notesRef.current);
      if (activeRef.current === item.id || !to) {
        claimed.delete(item.id);
        return true;
      }
      patchNote(item.id, { heldBy: mate.color, z: ++topZ.current });
      put(mate.id, { action: "moving" });
      await wait(140);
      patchNote(item.id, to);
      await wait(32);
      reach(mate, at(item.id), "moving");
      await wait(950);
      patchNote(item.id, { heldBy: undefined });
      claimed.delete(item.id);
      return true;
    };
    const rewrite = async (mate: Mate) => {
      const choices = free(
        (x) => x.kind !== "hub" && x.kind !== "terminal" && !x.checks && !x.art,
      );
      if (!choices.length) return false;
      const item = pick(choices);
      claimed.add(item.id);
      reach(mate, at(item.id, 0.6, 0.3));
      await wait(950);
      if (activeRef.current !== item.id) {
        put(mate.id, { action: "typing" });
        await typeInto(item.id, pick(scene.ideas), mate);
      }
      claimed.delete(item.id);
      return true;
    };
    const add = async (mate: Mate) => {
      if (notesRef.current.length >= scene.max) return false;
      const draft = scene.make(notesRef.current, layoutRef.current);
      if (!draft) return false;
      const id = nextId.current++;
      claimed.add(id);
      setNotes((all) => [
        ...all,
        { r: 0, z: ++topZ.current, ...draft, id, typing: mate.color },
      ]);
      await wait(40);
      reach(mate, at(id, 0.5, 0.5), "adding");
      await wait(500);
      await typeInto(id, pick(scene.ideas), mate);
      claimed.delete(id);
      return true;
    };
    const vote = async (mate: Mate) => {
      const choices = free(
        (x) =>
          (x.kind === "sticky" || x.kind === "card") &&
          (x.dots?.length ?? 0) < 4,
      );
      if (!choices.length) return false;
      const item = pick(choices);
      reach(mate, at(item.id, 0.85, 0.85));
      await wait(950);
      put(mate.id, { action: "voting" });
      patchNote(item.id, (x) => ({ dots: [...(x.dots ?? []), mate.color] }));
      await wait(700);
      return true;
    };
    // Tick the next open item on a checklist, or an open action item.
    const check = async (mate: Mate) => {
      const choices = free(
        (x) =>
          (x.kind === "task" && !x.done) || !!x.checks?.some((c) => !c.done),
      );
      if (!choices.length) return false;
      const item = pick(choices);
      claimed.add(item.id);
      const row = item.checks ? item.checks.findIndex((c) => !c.done) : 0;
      const frac = item.checks
        ? 0.4 + (0.45 * (row + 1)) / (item.checks.length + 1)
        : 0.5;
      reach(mate, at(item.id, 0.1, frac));
      await wait(950);
      put(mate.id, { action: "checking" });
      patchNote(item.id, (x) =>
        x.kind === "task"
          ? { done: true }
          : {
              checks: x.checks?.map((c, i) =>
                i === row ? { ...c, done: true } : c,
              ),
            },
      );
      await wait(800);
      claimed.delete(item.id);
      return true;
    };
    // Finished kanban cards leave the board so the flow keeps going.
    const archive = async (mate: Mate) => {
      const last = (scene.lanes?.length ?? 0) - 1;
      const done = free((x) => x.lane === last);
      if (done.length < 3) return false;
      const item = done.sort((a, b) => a.y - b.y)[0];
      reach(mate, at(item.id));
      await wait(950);
      setNotes((all) => all.filter((x) => x.id !== item.id));
      await wait(400);
      return true;
    };
    const doodle = async (mate: Mate) => {
      const { x, y } = outside({ x: rand(4, 86), y: rand(10, 86) });
      reach(mate, { x, y });
      await wait(950);
      const sid = nextId.current++;
      const w = rand(6, 11);
      const d =
        Math.random() < 0.5
          ? `M${x} ${y} Q${x + w / 2} ${y + 3} ${x + w} ${y - 1}`
          : `M${x} ${y} C${x + w} ${y - 9} ${x + w} ${y + 7} ${x + 2} ${y + 3}`;
      setStrokes((all) => [...all, { id: sid, d, color: mate.color }]);
      reach(mate, { x: x + w * 0.9, y: y + 1 }, "drawing");
      await wait(900);
      const t = setTimeout(
        () => setStrokes((all) => all.filter((st) => st.id !== sid)),
        2400,
      );
      timers.add(t);
      return true;
    };
    const look = async (mate: Mate) => {
      reach(mate, { x: rand(6, 90), y: rand(6, 88) });
      await wait(1100);
      return true;
    };

    const runs = {
      move: moveOne,
      type: rewrite,
      add,
      vote,
      check,
      archive,
      doodle,
      look,
    };
    const plan = Object.entries(scene.weights) as [keyof typeof runs, number][];
    const total = plan.reduce((s, [, w]) => s + w, 0);
    const act = async (mate: Mate) => {
      let roll = Math.random() * total;
      for (const [name, w] of plan) {
        roll -= w;
        if (roll <= 0) {
          if (!(await runs[name](mate))) await look(mate);
          break;
        }
      }
      put(mate.id, { action: "" });
    };
    MATES.forEach((mate, i) => {
      void (async () => {
        await wait(900 + i * 1400);
        while (alive) {
          await act(mate);
          await wait(rand(900, 2600));
        }
      })();
    });
    return () => {
      alive = false;
      timers.forEach(clearTimeout);
    };
  }, [scene]);

  const startNote = (event: React.PointerEvent, note: Note) => {
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const p = toPercent(event);
    const box = layoutRef.current.boxes.get(note.id) ?? {
      x: note.x,
      y: note.y,
    };
    drag.current = { id: note.id, dx: p.x - box.x, dy: p.y - box.y };
    setActive(note.id);
    // Raise the item with z-index rather than moving it in the DOM, which
    // would restart its entry animation.
    const z = ++topZ.current;
    setNotes((all) =>
      all.map((x) => (x.id === note.id ? { ...x, x: box.x, y: box.y, z } : x)),
    );
  };
  const moveNote = (event: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = toPercent(event);
    setNotes((all) =>
      all.map((x) =>
        x.id === d.id
          ? { ...x, x: clamp(p.x - d.dx, 0, 92), y: clamp(p.y - d.dy, 0, 90) }
          : x,
      ),
    );
  };
  const endNote = () => {
    const d = drag.current;
    drag.current = null;
    setActive(null);
    const lanes = scene.lanes;
    if (!d || !lanes) return;
    // A dropped item joins the column it is over, at the height it was let go.
    const now = layoutRef.current.boxes;
    const fills = [G, Y, B];
    setNotes((all) =>
      all.map((x) => {
        if (x.lane === undefined) return x;
        if (x.id !== d.id) return { ...x, y: now.get(x.id)?.y ?? x.y };
        let lane = laneAt(lanes, x.x + (now.get(x.id)?.w ?? 10) / 2);
        // In a retro, notes and action items keep to their own columns.
        if (scene.id === "retro")
          lane = x.kind === "task" ? 3 : Math.min(lane, 2);
        return {
          ...x,
          lane,
          color:
            scene.id === "retro" && x.kind === "sticky" ? fills[lane] : x.color,
        };
      }),
    );
  };

  const startDraw = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const p = toPercent(event);
    draw.current = {
      id: nextId.current++,
      points: [`${p.x.toFixed(1)} ${p.y.toFixed(1)}`],
    };
  };
  const moveDraw = (event: React.PointerEvent) => {
    const d = draw.current;
    if (!d) return;
    const p = toPercent(event);
    d.points.push(`${p.x.toFixed(1)} ${p.y.toFixed(1)}`);
    const path = { id: d.id, d: "M" + d.points.join(" L") };
    setStrokes((all) => [...all.filter((s) => s.id !== d.id), path]);
  };
  const endDraw = () => {
    const d = draw.current;
    draw.current = null;
    if (!d) return;
    setTimeout(
      () => setStrokes((all) => all.filter((s) => s.id !== d.id)),
      2400,
    );
  };
  const addNote = (event: React.MouseEvent) => {
    const p = toPercent(event);
    const draft = scene.make(notesRef.current, layoutRef.current, p);
    if (!draft) return;
    const id = nextId.current++;
    setNotes((all) => {
      const room = scene.lanes ? all : all.slice(-(scene.max - 1));
      return [
        ...room,
        {
          r: 0,
          ...draft,
          id,
          z: ++topZ.current,
          text:
            draft.kind === "step"
              ? "New step"
              : draft.kind === "task"
                ? "New action"
                : "New idea",
          people: draft.people ? ["Y"] : undefined,
        },
      ];
    });
  };

  // Connector lines in pixels; flowchart arrows end at the edge of a step.
  const px = (b: Box) => ({
    cx: ((b.x + b.w / 2) * W) / 100,
    cy: ((b.y + b.h / 2) * H) / 100,
    hw: (b.w * W) / 200,
    hh: (b.h * H) / 200,
  });
  const links = notes
    .filter(
      (x) => x.parent !== undefined && boxes.has(x.parent) && boxes.has(x.id),
    )
    .map((x) => {
      const a = px(boxes.get(x.parent!)!);
      const b = px(boxes.get(x.id)!);
      const dx = b.cx - a.cx,
        dy = b.cy - a.cy;
      if (scene.id === "flowchart") {
        const edge = (q: typeof a, pad: number) =>
          Math.min(
            dx ? (q.hw + pad) / Math.abs(dx) : 1,
            dy ? (q.hh + pad) / Math.abs(dy) : 1,
            0.45,
          );
        const s = edge(a, 4),
          t = edge(b, 8);
        return {
          id: x.id,
          d: `M ${a.cx + dx * s} ${a.cy + dy * s} L ${b.cx - dx * t} ${b.cy - dy * t}`,
          arrow: true,
        };
      }
      const mx = (a.cx + b.cx) / 2,
        my = (a.cy + b.cy) / 2;
      return {
        id: x.id,
        d: `M ${a.cx} ${a.cy} Q ${mx + dy * 0.12} ${my - dx * 0.12} ${b.cx} ${b.cy}`,
        arrow: false,
      };
    });

  return (
    <div className={`landing-art scene-${scene.id}`} aria-hidden="true">
      <div
        className="landing-board"
        ref={root}
        onPointerDown={startDraw}
        onPointerMove={moveDraw}
        onPointerUp={endDraw}
        onPointerCancel={endDraw}
        onDoubleClick={addNote}
      >
        {scene.lanes?.map((l, i) => (
          <div
            key={l.title}
            className="landing-lane"
            style={{
              left: `${l.x}%`,
              width: `${l.w}%`,
              top: `${LANE_TOP}%`,
              background: l.tint,
            }}
          >
            <span>{l.title}</span>
            <b>{notes.filter((x) => x.lane === i).length}</b>
          </div>
        ))}
        {links.length > 0 && (
          <svg className="landing-links" viewBox={`0 0 ${W} ${H}`}>
            <defs>
              <marker
                id="landing-arrow"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path
                  d="M1 1 L9 5 L1 9"
                  fill="none"
                  stroke="#9d9cb6"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </marker>
            </defs>
            {links.map((l) => (
              <path
                key={l.id}
                d={l.d}
                className={l.arrow ? "is-arrow" : undefined}
                markerEnd={l.arrow ? "url(#landing-arrow)" : undefined}
              />
            ))}
          </svg>
        )}
        <svg
          className="landing-ink"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          {strokes.map((s) => (
            <path
              key={s.id}
              d={s.d}
              vectorEffect="non-scaling-stroke"
              className={s.color ? "is-remote" : undefined}
              style={s.color ? { stroke: s.color } : undefined}
            />
          ))}
        </svg>
        {notes.map((x, i) => {
          const at = placed.get(x.id)!;
          const lastLane =
            scene.id === "kanban" && x.lane === (scene.lanes?.length ?? 0) - 1;
          return (
            <div
              key={x.id}
              ref={(el) => {
                // This callback is new on every render, so React calls the
                // old one with null each time. Forget only the element here;
                // sizes of removed items are pruned after layout, otherwise
                // every render would re-measure and render again, forever.
                if (el) els.current.set(x.id, el);
                else els.current.delete(x.id);
              }}
              className={[
                "landing-note",
                `is-${x.kind}`,
                x.size && x.lane === undefined && `size-${x.size}`,
                x.lane !== undefined && "in-lane",
                active === x.id && "dragging",
                x.heldBy && "is-remote",
                x.typing && "is-typing",
                (x.done || lastLane) && "is-done",
              ]
                .filter(Boolean)
                .join(" ")}
              style={
                {
                  left: at.left,
                  top: at.top,
                  width: at.width,
                  "--note": x.color,
                  background:
                    x.kind === "sticky" || x.kind === "step" || x.kind === "hub"
                      ? x.color
                      : undefined,
                  "--r": `${x.r}deg`,
                  "--delay": `${Math.min(i, 12) * 50}ms`,
                  zIndex: x.z ?? i + 1,
                  "--mate": x.heldBy || x.typing,
                } as React.CSSProperties
              }
              onPointerDown={(e) => startNote(e, x)}
              onPointerMove={moveNote}
              onPointerUp={endNote}
              onPointerCancel={endNote}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {x.art && <CardArt art={x.art} />}
              {!!x.tags?.length && (
                <span className="ln-tags">
                  {x.tags.map((t) => (
                    <span key={t.t} style={{ background: t.c }}>
                      {t.t}
                    </span>
                  ))}
                </span>
              )}
              <span className="ln-title">
                {x.kind === "task" && <i className="ln-box" />}
                <span className="landing-note-text">{x.text}</span>
              </span>
              {x.body && <span className="ln-body">{x.body}</span>}
              {!!x.checks?.length && (
                <span className="ln-checks">
                  {x.checks.map((c, j) => (
                    <span key={j} className={c.done ? "is-checked" : undefined}>
                      <i className="ln-box" />
                      {c.t}
                    </span>
                  ))}
                </span>
              )}
              {(!!x.people?.length ||
                !!x.dots?.length ||
                (!!x.checks && x.kind === "card")) && (
                <span className="ln-foot">
                  {x.checks && x.kind === "card" && (
                    <span className="ln-progress">
                      {x.checks.filter((c) => c.done).length}/{x.checks.length}
                    </span>
                  )}
                  {!!x.dots?.length && (
                    <span className="landing-dots">
                      {x.dots.map((c, j) => (
                        <i key={j} style={{ background: c }} />
                      ))}
                    </span>
                  )}
                  {!!x.people?.length && (
                    <span className="ln-people">
                      {x.people.map((p) => (
                        <i
                          key={p}
                          style={{ background: PEOPLE[p] ?? "#868e96" }}
                        >
                          {p}
                        </i>
                      ))}
                    </span>
                  )}
                </span>
              )}
            </div>
          );
        })}
        {mates.map((m) => (
          <div
            key={m.id}
            className={`landing-cursor ${m.action ? `is-${m.action}` : ""}`}
            style={
              {
                left: `${outside(m).x}%`,
                top: `${m.y}%`,
                "--mate": m.color,
              } as React.CSSProperties
            }
          >
            <svg width="24" height="24" viewBox="0 0 24 24">
              <path d="M4.5 3.5 20 11.2 11.6 12.9 7.9 20.5Z" />
            </svg>
            <CursorLabel
              name={m.name}
              status={cursorStatus(m.action, scene.id)}
            />
          </div>
        ))}
      </div>
      <p className="landing-hint">{scene.hint}</p>
    </div>
  );
}

function cursorStatus(action: Action, sceneId: string) {
  switch (action) {
    case "typing":
    case "adding":
      return "is typing…";
    case "moving":
      return sceneId === "kanban" ? "is moving a card" : "is moving something";
    case "voting":
      return "voted";
    case "checking":
      return "ticked a box";
    default:
      return "";
  }
}

/**
 * A teammate's name tag. When what they're doing changes, the tag eases to
 * its new width instead of jumping: a hidden copy measures the next label,
 * and the old words stay in place while the tag shrinks away from them.
 */
function CursorLabel({ name, status }: { name: string; status: string }) {
  const [shown, setShown] = useState(status);
  const [width, setWidth] = useState<number | undefined>(undefined);
  const sizer = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (status) setShown(status);
    const w = sizer.current?.getBoundingClientRect().width;
    if (w) setWidth(Math.ceil(w));
  }, [status, name]);
  return (
    <span
      className="landing-cursor-label"
      style={width ? { width } : undefined}
      onTransitionEnd={(e) => {
        if (e.propertyName === "width" && !status) setShown("");
      }}
    >
      <i className="landing-cursor-text">
        <b>{name}</b>
        {shown && <em className={status ? "" : "is-leaving"}> {shown}</em>}
      </i>
      <i className="landing-cursor-text landing-cursor-sizer" ref={sizer}>
        <b>{name}</b>
        {status && <em> {status}</em>}
      </i>
    </span>
  );
}
