import { env, exports } from "cloudflare:workers";
import { getMigrations } from "better-auth/db/migration";
import { type MockInstance, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuth, maySignUp } from "../src/worker/auth";

const ORIGIN = "http://localhost:5173";

type Cookies = Map<string, string>;

/** Calls the Worker the way a browser would, keeping cookies between calls. */
async function call(path: string, init: RequestInit & { cookies?: Cookies } = {}): Promise<Response> {
  const { cookies, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set("origin", ORIGIN);
  if (rest.body) headers.set("content-type", "application/json");
  if (cookies?.size) headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));

  const response = await exports.default.fetch(new Request(new URL(path, ORIGIN), { ...rest, headers, redirect: "manual" }));

  for (const line of response.headers.getSetCookie()) {
    const [pair = "", ...attributes] = line.split(";");
    const name = pair.slice(0, pair.indexOf("=")).trim();
    const expired = attributes.some((attribute) => attribute.trim().toLowerCase() === "max-age=0");
    if (expired) cookies?.delete(name);
    else cookies?.set(name, pair.slice(pair.indexOf("=") + 1));
  }
  return response;
}

// The local sender writes the link to the log. Capturing it here also keeps
// the run silent.
let log: MockInstance<typeof console.log>;

beforeEach(() => {
  log = vi.spyOn(console, "log").mockImplementation(() => {});
});

/** Asks for a sign-in link and returns the link the sender was given. */
async function requestLink(email: string): Promise<string | undefined> {
  log.mockClear();
  const response = await call("/api/auth/sign-in/magic-link", {
    method: "POST",
    body: JSON.stringify({ email, callbackURL: "/", errorCallbackURL: "/sign-in-error" }),
  });
  expect(response.status).toBe(200);
  const line = log.mock.calls.map((args) => String(args[0])).find((text) => text.startsWith("[sign-in link]"));
  return line?.split(" ").at(-1);
}

async function signIn(email: string): Promise<Cookies> {
  const cookies: Cookies = new Map();
  const link = await requestLink(email);
  expect(link).toBeDefined();
  const response = await call(link!.slice(ORIGIN.length), { cookies });
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
  return cookies;
}

describe("protected routes", () => {
  it("return 401 to a signed-out request", async () => {
    for (const [method, path] of [
      ["GET", "/api/me"],
      ["GET", "/api/notes"],
      ["POST", "/api/notes"],
      ["DELETE", "/api/notes/any-id"],
      ["GET", "/api/anything-else"],
    ] as const) {
      const response = await call(path, { method });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe("emailed link", () => {
  it("signs a user in", async () => {
    const cookies = await signIn("ada@example.com");
    const response = await call("/api/me", { cookies });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ user: { email: "ada@example.com" } });
  });

  it("cannot be used twice", async () => {
    const link = await requestLink("ada@example.com");
    const first: Cookies = new Map();
    expect((await call(link!.slice(ORIGIN.length), { cookies: first })).status).toBe(302);
    expect((await call("/api/me", { cookies: first })).status).toBe(200);

    const second: Cookies = new Map();
    const reuse = await call(link!.slice(ORIGIN.length), { cookies: second });
    expect(reuse.status).toBe(302);
    expect(reuse.headers.get("location")).toContain("/sign-in-error?error=");
    expect((await call("/api/me", { cookies: second })).status).toBe(401);
  });

  it("is stored hashed, with a 5 minute expiry", async () => {
    await env.DB.prepare('DELETE FROM "verification"').run();
    const before = Date.now();
    const link = await requestLink("ada@example.com");
    const token = new URL(link!).searchParams.get("token")!;
    expect(token.length).toBeGreaterThan(16);

    const { results } = await env.DB.prepare('SELECT * FROM "verification"').all<Record<string, unknown>>();
    expect(results).toHaveLength(1);
    expect(JSON.stringify(results)).not.toContain(token);
    const expiresAt = new Date(String(results[0]!.expiresAt)).getTime();
    expect(Math.abs(expiresAt - before - 5 * 60 * 1000)).toBeLessThan(5000);
  });
});

describe("sign-up", () => {
  it("is closed by default: an address off the list gets no link and no account", async () => {
    expect(await requestLink("stranger@example.com")).toBeUndefined();
    const row = await env.DB.prepare('SELECT id FROM "user" WHERE email = ?').bind("stranger@example.com").first();
    expect(row).toBeNull();
  });

  it("refuses to create the account even when a link was issued", async () => {
    // A link issued while the address was on the list, opened after it left.
    const lenient = createAuth({ ...env, ALLOWED_EMAILS: "late@example.com" });
    log.mockClear();
    await lenient.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ email: "late@example.com", callbackURL: "/", errorCallbackURL: "/sign-in-error" }),
      }),
    );
    const link = log.mock.calls.map((args) => String(args[0])).find((text) => text.startsWith("[sign-in link]"));
    expect(link).toBeDefined();

    const cookies: Cookies = new Map();
    const response = await call(link!.split(" ").at(-1)!.slice(ORIGIN.length), { cookies });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("/sign-in-error?error=signup_closed");
    expect((await call("/api/me", { cookies })).status).toBe(401);
    const row = await env.DB.prepare('SELECT id FROM "user" WHERE email = ?').bind("late@example.com").first();
    expect(row).toBeNull();
  });

  it("still lets an existing user in after they leave the list", async () => {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
    )
      .bind("user-katherine", "Katherine", "katherine@example.com", new Date().toISOString(), new Date().toISOString())
      .run();
    const cookies = await signIn("katherine@example.com");
    expect((await call("/api/me", { cookies })).status).toBe(200);
  });

  it("opens to everyone only when OPEN_SIGNUP is true", () => {
    const closed: Env = { ...env, OPEN_SIGNUP: "false", ALLOWED_EMAILS: "ada@example.com" };
    expect(maySignUp(closed, "Ada@Example.com")).toBe(true);
    expect(maySignUp(closed, "stranger@example.com")).toBe(false);
    expect(maySignUp({ ...closed, ALLOWED_EMAILS: "" }, "")).toBe(false);
    expect(maySignUp({ ...closed, OPEN_SIGNUP: "true" }, "stranger@example.com")).toBe(true);
  });

  it("has no password login", async () => {
    const body = JSON.stringify({ name: "Ada", email: "ada@example.com", password: "correct horse battery staple" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const signUp = await call("/api/auth/sign-up/email", { method: "POST", body });
    const signInAttempt = await call("/api/auth/sign-in/email", { method: "POST", body });
    error.mockRestore();
    expect(signUp.status).toBeGreaterThanOrEqual(400);
    expect(signInAttempt.status).toBeGreaterThanOrEqual(400);
    expect(signUp.headers.getSetCookie()).toEqual([]);
    expect(signInAttempt.headers.getSetCookie()).toEqual([]);
  });
});

describe("notes", () => {
  it("a signed-in user reads and writes only their own rows", async () => {
    const ada = await signIn("ada@example.com");
    const grace = await signIn("grace@example.com");

    const created = await call("/api/notes", { method: "POST", cookies: ada, body: JSON.stringify({ body: "ada's note" }) });
    expect(created.status).toBe(201);
    const { note } = (await created.json()) as { note: { id: string } };
    await call("/api/notes", { method: "POST", cookies: grace, body: JSON.stringify({ body: "grace's note" }) });

    const list = async (cookies: Cookies) =>
      ((await (await call("/api/notes", { cookies })).json()) as { notes: { body: string }[] }).notes.map((n) => n.body);
    expect(await list(ada)).toEqual(["ada's note"]);
    expect(await list(grace)).toEqual(["grace's note"]);

    // Grace cannot delete Ada's note, and a user id in the request is ignored.
    expect((await call(`/api/notes/${note.id}`, { method: "DELETE", cookies: grace })).status).toBe(404);
    const adaId = ((await (await call("/api/me", { cookies: ada })).json()) as { user: { id: string } }).user.id;
    await call("/api/notes", { method: "POST", cookies: grace, body: JSON.stringify({ body: "forged", user_id: adaId }) });
    expect(await list(ada)).toEqual(["ada's note"]);

    expect((await call(`/api/notes/${note.id}`, { method: "DELETE", cookies: ada })).status).toBe(204);
    expect(await list(ada)).toEqual([]);
  });
});

describe("sign-out", () => {
  it("ends the session", async () => {
    const cookies = await signIn("ada@example.com");
    const stolen: Cookies = new Map(cookies);
    expect((await call("/api/me", { cookies })).status).toBe(200);

    expect((await call("/api/auth/sign-out", { method: "POST", cookies, body: "{}" })).status).toBe(200);

    expect((await call("/api/me", { cookies })).status).toBe(401);
    // The session is gone on the server, not only in the browser.
    expect((await call("/api/me", { cookies: stolen })).status).toBe(401);
  });
});

describe("Google sign-in", () => {
  it("redirects to Google using placeholder values", async () => {
    const response = await call("/api/auth/sign-in/social", {
      method: "POST",
      body: JSON.stringify({ provider: "google", callbackURL: "/" }),
    });
    expect(response.status).toBe(200);
    const { url, redirect } = (await response.json()) as { url: string; redirect: boolean };
    expect(redirect).toBe(true);
    expect(response.headers.get("location")).toBe(url);

    const target = new URL(url);
    expect(target.origin).toBe("https://accounts.google.com");
    expect(target.searchParams.get("client_id")).toBe("placeholder-google-client-id");
    expect(target.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`);
    expect(url).not.toContain("placeholder-google-client-secret");
  });
});

describe("database", () => {
  it("migrations match what Better Auth expects", async () => {
    const { toBeCreated, toBeAdded } = await getMigrations(createAuth(env).options);
    expect(toBeCreated).toEqual([]);
    expect(toBeAdded).toEqual([]);
  });
});
