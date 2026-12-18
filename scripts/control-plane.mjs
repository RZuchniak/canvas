import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const emailPattern = /^[^\s@]{1,100}@[^\s@]{1,150}\.[^\s@]+$/;
const randomToken = () => randomBytes(32).toString("base64url");
// The browser derives the sign-in key and encrypts the vault. The service
// stores ciphertext it has no key for.
const authKeyPattern = /^[A-Za-z0-9_-]{43}$/;
const sealedPattern = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/;
const sealed = (value, max) =>
  typeof value === "string" && value.length <= max && sealedPattern.test(value);
const VAULT_LIMIT = 48_000;
const ROOT = "/control/v1";
const MODEL = "@cf/qwen/qwen3.8-27b";
const DEMO_DRAFT = {
  title: "Sprint retrospective",
  sections: [
    { title: "Went well", notes: ["Share one win from the sprint"] },
    { title: "Could improve", notes: ["What slowed us down?"] },
    { title: "Actions", notes: ["Choose a next step and an owner"] },
  ],
};

class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function normalizedEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !emailPattern.test(email))
    throw new HttpError(400, "Enter a valid email address.");
  return email;
}

function accountStore(path) {
  if (path !== ":memory:") {
    process.umask(0o077);
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS account (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, password TEXT NOT NULL, credits INTEGER NOT NULL CHECK(credits >= 0));
    CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES account(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS backend (account_id TEXT NOT NULL REFERENCES account(id), origin TEXT NOT NULL, instance_id TEXT NOT NULL, PRIMARY KEY (account_id, origin));
    CREATE TABLE IF NOT EXISTS generation (account_id TEXT NOT NULL REFERENCES account(id), request_id TEXT NOT NULL, state TEXT NOT NULL, mode TEXT NOT NULL, created INTEGER NOT NULL, input_tokens INTEGER, output_tokens INTEGER, preview TEXT, PRIMARY KEY (account_id, request_id));
    CREATE TABLE IF NOT EXISTS vault (account_id TEXT PRIMARY KEY REFERENCES account(id), protected_key TEXT NOT NULL, data TEXT, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS recovery (account_id TEXT PRIMARY KEY REFERENCES account(id), salt TEXT NOT NULL, verifier TEXT NOT NULL, protected_key TEXT NOT NULL);`);
  return db;
}

function transaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

async function body(request, limit = 16384) {
  if (
    !request.headers["content-type"]
      ?.toLowerCase()
      .startsWith("application/json")
  )
    throw new HttpError(415, "Send a JSON request.");
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new HttpError(413, "Request is too large.");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error();
    return value;
  } catch {
    throw new HttpError(400, "Invalid JSON request.");
  }
}

function backendRegistration({ origin, instanceId }) {
  const url = typeof origin === "string" && URL.parse(origin);
  if (
    !url ||
    origin !== url.origin ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    ) ||
    typeof instanceId !== "string" ||
    !/^[a-f0-9]{64}$/.test(instanceId)
  )
    throw new HttpError(
      400,
      "Connect to a compatible Canvas instance before saving it.",
    );
  return { origin: url.origin, instanceId };
}

function validText(value, max) {
  return (
    typeof value === "string" &&
    value.trim().length &&
    [...value.trim()].length <= max &&
    !/[\p{Cc}]/u.test(value.trim())
  );
}

export function cloudflareInference(account, token) {
  if (!/^[0-9a-f]{32}$/i.test(account ?? "") || !token)
    throw new Error(
      "Set the Canvas service's Workers AI account ID and API token.",
    );
  return async (prompt) => {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(45000),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: MODEL,
          reasoning_effort: "low",
          max_completion_tokens: 4096,
          store: false,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content:
                'Create the initial content of a collaborative whiteboard. Return only JSON {"title":"…","sections":[{"title":"…","notes":["…"]}]}. Use 1 to 5 sections, at most 4 notes per section, 1 to 48 characters per title, and 1 to 140 characters per note. Use plain text in the language of the request. Canvas handles layout.',
            },
            { role: "user", content: prompt },
          ],
        }),
      },
    );
    if (!response.ok || !response.body)
      throw new Error("Provider request failed");
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 65536) throw new Error("Provider result exceeded the limit");
      chunks.push(chunk);
    }
    const output = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const choice = output.choices?.[0];
    if (choice?.finish_reason !== "stop")
      throw new Error("Incomplete provider result");
    return {
      draft: JSON.parse(choice.message.content),
      inputTokens: output.usage?.prompt_tokens,
      outputTokens: output.usage?.completion_tokens,
    };
  };
}

function validateDraft(draft) {
  if (
    !draft ||
    !validText(draft.title, 48) ||
    !Array.isArray(draft.sections) ||
    draft.sections.length < 1 ||
    draft.sections.length > 5 ||
    draft.sections.some(
      (s) =>
        !s ||
        !validText(s.title, 48) ||
        !Array.isArray(s.notes) ||
        s.notes.length > 4 ||
        s.notes.some((n) => !validText(n, 140)),
    )
  )
    throw new Error("Invalid board draft");
  return {
    title: draft.title.trim(),
    sections: draft.sections.map((s) => ({
      title: s.title.trim(),
      notes: s.notes.map((n) => n.trim()),
    })),
  };
}

export function controlPlane({
  path,
  demo = false,
  frontend,
  infer,
  signupCode,
}) {
  const signupHash = signupCode && Buffer.from(digest(signupCode), "hex");
  const db = accountStore(path);
  const mode = demo ? "demo" : "workers-ai";
  const inference = demo ? async () => ({ draft: DEMO_DRAFT }) : infer;
  transaction(db, () => {
    db.exec(`UPDATE account SET credits = credits + (SELECT count(*) FROM generation WHERE account_id = account.id AND state = 'reserved') WHERE EXISTS (SELECT 1 FROM generation WHERE account_id = account.id AND state = 'reserved');
      UPDATE generation SET state = 'failed' WHERE state = 'reserved';`);
  });
  const clearExpired = () => {
    db.prepare("DELETE FROM session WHERE expires < ?").run(Date.now());
    db.prepare(
      "UPDATE generation SET preview = NULL WHERE preview IS NOT NULL AND created < ?",
    ).run(Date.now() - 600000);
  };
  clearExpired();
  const cleanup = setInterval(clearExpired, 60000).unref();
  const profile = (id) => ({
    ...db.prepare("SELECT email, credits FROM account WHERE id = ?").get(id),
    recovery: !!db
      .prepare("SELECT 1 FROM recovery WHERE account_id = ?")
      .get(id),
    backends: db
      .prepare(
        "SELECT origin, instance_id AS instanceId FROM backend WHERE account_id = ? ORDER BY origin",
      )
      .all(id),
  });
  let inFlight = 0,
    authAttempts = 0,
    authWindow = 0;

  // One shared budget for every request that guesses at a secret.
  const throttle = () => {
    if (Date.now() >= authWindow) {
      authWindow = Date.now() + 60000;
      authAttempts = 0;
    }
    if (++authAttempts > 30)
      throw new HttpError(429, "Too many account requests. Try again shortly.");
  };
  const hashed = async (secret, salt) =>
    (await derive(secret, salt, 64)).toString("hex");
  const matches = (hash, expected) =>
    timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(expected, "hex"));
  const secretKey = (value) => {
    if (typeof value !== "string" || !authKeyPattern.test(value))
      throw new HttpError(400, "Reload Canvas to update this form.");
    return value;
  };
  const wrappedKey = (value) => {
    if (!sealed(value, 200)) throw new HttpError(400, "Invalid key vault.");
    return value;
  };
  function startSession(id) {
    const token = randomToken();
    db.prepare("INSERT INTO session VALUES (?, ?, ?)").run(
      digest(token),
      id,
      Date.now() + 7 * 86400000,
    );
    const { protectedKey } = db
      .prepare(
        "SELECT protected_key AS protectedKey FROM vault WHERE account_id = ?",
      )
      .get(id);
    return { token, protectedKey, ...profile(id) };
  }
  /** Replaces the password and signs every other session out. */
  async function setPassword(id, authKey, protectedKey) {
    const salt = randomToken();
    const hash = await hashed(authKey, salt);
    transaction(db, () => {
      db.prepare("UPDATE account SET salt = ?, password = ? WHERE id = ?").run(
        salt,
        hash,
        id,
      );
      db.prepare("UPDATE vault SET protected_key = ? WHERE account_id = ?").run(
        protectedKey,
        id,
      );
      db.prepare("DELETE FROM session WHERE account_id = ?").run(id);
    });
  }
  /** A signed-in session alone may not change how the account is opened. */
  async function confirmPassword(id, authKey) {
    throttle();
    const saved = db
      .prepare("SELECT salt, password FROM account WHERE id = ?")
      .get(id);
    if (!matches(await hashed(secretKey(authKey), saved.salt), saved.password))
      throw new HttpError(403, "That password is incorrect.");
  }
  async function recovering(input) {
    throttle();
    const email = normalizedEmail(input.email);
    const key = secretKey(input.recoveryAuthKey);
    const saved = db
      .prepare(
        "SELECT id, recovery.salt, verifier, protected_key AS protectedKey FROM account JOIN recovery ON account_id = id WHERE email = ?",
      )
      .get(email);
    const hash = await hashed(key, saved?.salt ?? "canvas-unknown-account");
    if (!saved || !matches(hash, saved.verifier))
      throw new HttpError(401, "Email or recovery key is incorrect.");
    return saved;
  }

  async function login(request, signup) {
    throttle();
    const input = await body(request);
    if (
      signup &&
      signupHash &&
      (typeof input.signupCode !== "string" ||
        !timingSafeEqual(
          Buffer.from(digest(input.signupCode), "hex"),
          signupHash,
        ))
    )
      throw new HttpError(403, "Enter the Canvas account setup code.");
    const email = normalizedEmail(input.email);
    const { authKey, protectedKey, password } = input;
    if (typeof authKey !== "string" || !authKeyPattern.test(authKey))
      throw new HttpError(400, "Reload Canvas to update the sign-in form.");
    let id;
    if (signup) {
      if (!sealed(protectedKey, 200))
        throw new HttpError(400, "Invalid key vault.");
      id = randomUUID();
      const salt = randomToken();
      const hash = await hashed(authKey, salt);
      transaction(db, () => {
        if (
          !db
            .prepare("INSERT OR IGNORE INTO account VALUES (?, ?, ?, ?, ?)")
            .run(id, email, salt, hash, demo ? 10 : 0).changes
        )
          throw new HttpError(409, "An account already exists for this email.");
        db.prepare("INSERT INTO vault VALUES (?, ?, NULL, 0)").run(
          id,
          protectedKey,
        );
      });
    } else {
      const find = () =>
        db
          .prepare(
            "SELECT id, salt, password, protected_key FROM account LEFT JOIN vault ON account_id = id WHERE email = ?",
          )
          .get(email);
      const saved = find();
      // An account without a vault row still has a hash of the password itself.
      // It is converted on the one sign-in that supplies both.
      const legacy = !!saved && saved.protected_key === null;
      if (
        legacy &&
        !(
          typeof password === "string" &&
          password.length <= 128 &&
          sealed(protectedKey, 200)
        )
      )
        throw new HttpError(409, "This account needs a one-time upgrade.", {
          upgrade: true,
        });
      const hash = await hashed(
        legacy ? password : authKey,
        saved?.salt ?? "canvas-unknown-account",
      );
      if (
        !saved ||
        !timingSafeEqual(
          Buffer.from(hash, "hex"),
          Buffer.from(saved.password, "hex"),
        )
      )
        throw new HttpError(401, "Email or password is incorrect.");
      id = saved.id;
      if (legacy) {
        const salt = randomToken();
        const upgraded = await hashed(authKey, salt);
        transaction(db, () => {
          // Another sign-in may have upgraded the account while this one hashed.
          if (find().protected_key !== null) return;
          db.prepare("INSERT INTO vault VALUES (?, ?, NULL, 0)").run(
            id,
            protectedKey,
          );
          db.prepare(
            "UPDATE account SET salt = ?, password = ? WHERE id = ?",
          ).run(salt, upgraded, id);
        });
      }
    }
    return startSession(id);
  }

  async function generate(request, id) {
    if (!inference) throw new HttpError(503, "Canvas AI is unavailable.");
    const { prompt, requestId } = await body(request);
    if (
      typeof prompt !== "string" ||
      !prompt.trim() ||
      [...prompt.trim()].length > 1000 ||
      !/^[a-f0-9-]{36}$/.test(requestId ?? "")
    )
      throw new HttpError(
        400,
        "Enter a board prompt of up to 1,000 characters.",
      );
    const existing = db
      .prepare(
        "SELECT state, preview, created FROM generation WHERE account_id = ? AND request_id = ?",
      )
      .get(id, requestId);
    if (existing) {
      if (existing.preview && existing.created > Date.now() - 600000)
        return { draft: JSON.parse(existing.preview), ...profile(id) };
      throw new HttpError(
        409,
        "This preview request was already processed. Generate another preview to continue.",
      );
    }
    if (inFlight >= 4)
      throw new HttpError(429, "Canvas AI is busy. Try again shortly.");
    transaction(db, () => {
      if (
        !db
          .prepare(
            "UPDATE account SET credits = credits - 1 WHERE id = ? AND credits > 0",
          )
          .run(id).changes
      )
        throw new HttpError(402, "This account is out of AI credits.");
      db.prepare(
        "INSERT INTO generation (account_id, request_id, state, mode, created) VALUES (?, ?, 'reserved', ?, ?)",
      ).run(id, requestId, mode, Date.now());
    });
    inFlight++;
    try {
      const result = await inference(prompt.trim());
      const draft = validateDraft(result.draft);
      const tokens = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
      db.prepare(
        "UPDATE generation SET state = 'complete', preview = ?, input_tokens = ?, output_tokens = ? WHERE account_id = ? AND request_id = ?",
      ).run(
        JSON.stringify(draft),
        tokens(result.inputTokens),
        tokens(result.outputTokens),
        id,
        requestId,
      );
      return { draft, ...profile(id) };
    } catch {
      transaction(db, () => {
        if (
          db
            .prepare(
              "UPDATE generation SET state = 'failed' WHERE account_id = ? AND request_id = ? AND state = 'reserved'",
            )
            .run(id, requestId).changes
        )
          db.prepare(
            "UPDATE account SET credits = credits + 1 WHERE id = ?",
          ).run(id);
      });
      throw new HttpError(
        502,
        "Canvas AI could not generate a board. Try again.",
      );
    } finally {
      inFlight--;
    }
  }

  const server = createServer(
    { requestTimeout: 20000 },
    async (request, response) => {
      const headers = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        Vary: "Origin",
      };
      const origin = request.headers.origin;
      if (origin && origin === frontend)
        headers["Access-Control-Allow-Origin"] = origin;
      const reply = (status, data) => {
        response.writeHead(status, headers);
        response.end(JSON.stringify(data));
      };
      const route = `${request.method} ${request.url}`;
      try {
        if (
          request.method === "OPTIONS" &&
          origin === frontend &&
          request.url?.startsWith(`${ROOT}/`)
        ) {
          response.writeHead(204, {
            ...headers,
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
          });
          return response.end();
        }
        if (route === `GET ${ROOT}/info`)
          return reply(200, {
            protocol: 1,
            ai: !!inference,
            demo,
            signupCodeRequired: !!signupHash,
          });
        if (
          route === `POST ${ROOT}/sign-up` ||
          route === `POST ${ROOT}/sign-in`
        )
          return reply(200, await login(request, route.endsWith("sign-up")));
        // Recovery is for someone who cannot sign in.
        if (route === `POST ${ROOT}/recovery-key`)
          return reply(200, {
            protectedKey: (await recovering(await body(request))).protectedKey,
          });
        if (route === `POST ${ROOT}/recover`) {
          const input = await body(request);
          const authKey = secretKey(input.authKey);
          const protectedKey = wrappedKey(input.protectedKey);
          const { id } = await recovering(input);
          await setPassword(id, authKey, protectedKey);
          return reply(200, startSession(id));
        }
        const credential = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
          request.headers.authorization ?? "",
        )?.[1];
        const hash = credential && digest(credential);
        const session =
          hash &&
          db
            .prepare(
              "SELECT account_id FROM session WHERE id = ? AND expires >= ?",
            )
            .get(hash, Date.now());
        if (!session)
          throw new HttpError(401, "Sign in to your Canvas account.");
        const id = session.account_id;
        if (route === `GET ${ROOT}/account`) return reply(200, profile(id));
        if (route === `DELETE ${ROOT}/session`) {
          db.prepare("DELETE FROM session WHERE id = ?").run(hash);
          return reply(200, {});
        }
        if (route === `PUT ${ROOT}/password`) {
          const input = await body(request);
          const authKey = secretKey(input.newAuthKey);
          const protectedKey = wrappedKey(input.protectedKey);
          await confirmPassword(id, input.authKey);
          await setPassword(id, authKey, protectedKey);
          return reply(200, startSession(id));
        }
        if (route === `PUT ${ROOT}/recovery`) {
          const input = await body(request);
          const key = secretKey(input.recoveryAuthKey);
          const protectedKey = wrappedKey(input.protectedKey);
          await confirmPassword(id, input.authKey);
          const salt = randomToken();
          db.prepare("INSERT OR REPLACE INTO recovery VALUES (?, ?, ?, ?)").run(
            id,
            salt,
            await hashed(key, salt),
            protectedKey,
          );
          return reply(200, profile(id));
        }
        const vault = () =>
          db
            .prepare("SELECT data, revision FROM vault WHERE account_id = ?")
            .get(id) ?? { data: null, revision: 0 };
        if (route === `GET ${ROOT}/vault`) return reply(200, vault());
        if (route === `PUT ${ROOT}/vault`) {
          const { data, revision } = await body(request, 65536);
          if (!sealed(data, VAULT_LIMIT) || !Number.isSafeInteger(revision))
            throw new HttpError(400, "Invalid key vault.");
          // A stale revision means another browser saved first.
          if (
            !db
              .prepare(
                "UPDATE vault SET data = ?, revision = revision + 1 WHERE account_id = ? AND revision = ?",
              )
              .run(data, id, revision).changes
          )
            throw new HttpError(409, "The key vault changed. Try again.", {
              stale: true,
            });
          return reply(200, vault());
        }
        if (route === `PUT ${ROOT}/backends`) {
          const saved = backendRegistration(await body(request));
          const old = db
            .prepare(
              "SELECT instance_id FROM backend WHERE account_id = ? AND origin = ?",
            )
            .get(id, saved.origin);
          if (old && old.instance_id !== saved.instanceId)
            throw new HttpError(
              409,
              "Remove the saved backend before replacing its identity.",
            );
          if (
            !old &&
            db
              .prepare(
                "SELECT count(*) AS count FROM backend WHERE account_id = ?",
              )
              .get(id).count >= 20
          )
            throw new HttpError(
              400,
              "This account has 20 saved backends. Remove one to add another.",
            );
          db.prepare("INSERT OR IGNORE INTO backend VALUES (?, ?, ?)").run(
            id,
            saved.origin,
            saved.instanceId,
          );
          return reply(200, profile(id));
        }
        if (route === `DELETE ${ROOT}/backends`) {
          const { origin: address } = await body(request);
          if (typeof address !== "string")
            throw new HttpError(400, "Invalid backend address.");
          db.prepare(
            "DELETE FROM backend WHERE account_id = ? AND origin = ?",
          ).run(id, address);
          return reply(200, profile(id));
        }
        if (route === `POST ${ROOT}/board-draft`)
          return reply(200, await generate(request, id));
        return reply(404, { error: "Not found." });
      } catch (error) {
        if (!response.destroyed)
          reply(error.status ?? 500, {
            error: error.status
              ? error.message
              : "Canvas account service is temporarily unavailable.",
            ...error.details,
          });
      }
    },
  );
  server.once("close", () => {
    clearInterval(cleanup);
    db.close();
  });
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const env = process.env;
  const path = env.CANVAS_CONTROL_DB;
  if (!path) throw new Error("Set CANVAS_CONTROL_DB to a private SQLite path.");
  const [command, email, credits] = process.argv.slice(2);
  if (command === "grant") {
    const amount = Number(credits);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10000)
      throw new Error("Enter a credit grant between 1 and 10,000.");
    const db = accountStore(path);
    try {
      const grant = db
        .prepare("UPDATE account SET credits = credits + ? WHERE email = ?")
        .run(amount, normalizedEmail(email));
      if (!grant.changes) throw new Error("Canvas account not found.");
      console.log(`Granted ${amount} AI credits.`);
    } finally {
      db.close();
    }
  } else if (command === "serve") {
    const signupCode = env.CANVAS_CONTROL_SIGNUP_CODE;
    if (
      (signupCode || env.CANVAS_CONTROL_REQUIRE_SIGNUP_CODE === "1") &&
      !/^[a-f0-9]{32,128}$/i.test(signupCode ?? "")
    )
      throw new Error(
        "Set CANVAS_CONTROL_SIGNUP_CODE to at least 16 random bytes encoded as hex.",
      );
    const demo = env.CANVAS_CONTROL_DEMO === "1";
    const infer =
      !demo && (env.CANVAS_CF_AI_ACCOUNT_ID || env.CANVAS_CF_AI_API_TOKEN)
        ? cloudflareInference(
            env.CANVAS_CF_AI_ACCOUNT_ID,
            env.CANVAS_CF_AI_API_TOKEN,
          )
        : undefined;
    const port = Number(env.CANVAS_CONTROL_PORT ?? 8096);
    const server = controlPlane({
      path,
      demo,
      frontend: env.CANVAS_CONTROL_FRONTEND_ORIGIN,
      infer,
      signupCode,
    });
    server.listen(port, env.CANVAS_CONTROL_BIND ?? "127.0.0.1", () =>
      console.log(
        `Canvas account service on port ${port}${demo ? " (demo inference)" : ""}.`,
      ),
    );
    for (const signal of ["SIGTERM", "SIGINT"])
      process.once(signal, () => server.close());
  } else
    throw new Error(
      "Usage: node scripts/control-plane.mjs serve|grant EMAIL CREDITS",
    );
}
