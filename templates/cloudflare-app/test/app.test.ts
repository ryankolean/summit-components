import { env, exports } from "cloudflare:workers";
import { getMigrations } from "better-auth/db/migration";
import { type MockInstance, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuth, maySignUp } from "../src/worker/auth";
import { sendSignInLink } from "../src/worker/email";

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

const linkLine = () => log.mock.calls.map((args) => String(args[0])).find((text) => text.startsWith("[sign-in link]"));

/**
 * Asks for a sign-in link and returns the link the sender was given. The send
 * runs after the response, so this waits for it, and gives up after a moment
 * when no link is coming.
 */
async function requestLink(email: string, handler = (request: Request) => exports.default.fetch(request)): Promise<string | undefined> {
  log.mockClear();
  const response = await handler(
    new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ email, callbackURL: "/", errorCallbackURL: "/sign-in-error" }),
    }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: true });
  await vi.waitFor(() => expect(linkLine()).toBeDefined(), { timeout: 300, interval: 5 }).catch(() => {});
  return linkLine()?.split(" ").at(-1);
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
    const link = await requestLink("late@example.com", (request) => lenient.handler(request));
    expect(link).toBeDefined();

    const cookies: Cookies = new Map();
    const response = await call(link!.slice(ORIGIN.length), { cookies });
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

describe("sending the link", () => {
  const withMailer = (send: SendEmail["send"]) => createAuth({ ...env, EMAIL: { send } } as Env);

  it("answers before the mail is sent, the same for every address", async () => {
    let release = () => {};
    const sent: string[] = [];
    const slow = withMailer(async (message) => {
      sent.push(String((message as { to: string }).to));
      await new Promise<void>((resolve) => (release = resolve));
      return { messageId: "test" };
    });
    const ask = async (email: string) => {
      const response = await slow.handler(
        new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ email, callbackURL: "/" }),
        }),
      );
      return { status: response.status, body: await response.text() };
    };

    // The mailer never finishes until released, yet both replies arrive.
    const known = await ask("ada@example.com");
    const unknown = await ask("stranger@example.com");
    expect(known).toEqual({ status: 200, body: JSON.stringify({ status: true }) });
    expect(unknown).toEqual(known);

    await vi.waitFor(() => expect(sent).toEqual(["ada@example.com"]));
    release();
  });

  it("a failed send changes nothing in the reply and logs no address or link", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = withMailer(async () => {
      throw Object.assign(new Error("rejected for ada@example.com"), { code: "E_SENDER_NOT_VERIFIED" });
    });
    const response = await failing.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ email: "ada@example.com", callbackURL: "/" }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: true });

    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    const logged = JSON.stringify([...error.mock.calls, ...log.mock.calls]);
    error.mockRestore();
    expect(logged).toContain("E_SENDER_NOT_VERIFIED");
    expect(logged).not.toContain("ada@example.com");
    expect(logged).not.toContain("magic-link/verify");
  });

  it("never logs the link or the address unless LOG_SIGN_IN_LINKS is on", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const link = { to: "ada@example.com", url: `${ORIGIN}/api/auth/magic-link/verify?token=secret-token` };
    for (const setting of ["false", "", "TRUE", "1"]) {
      await sendSignInLink({ ...env, LOG_SIGN_IN_LINKS: setting }, link);
    }
    const logged = JSON.stringify([...error.mock.calls, ...log.mock.calls]);
    expect(error).toHaveBeenCalledTimes(4);
    error.mockRestore();
    expect(log).not.toHaveBeenCalled();
    expect(logged).not.toContain("ada@example.com");
    expect(logged).not.toContain("secret-token");

    await sendSignInLink({ ...env, LOG_SIGN_IN_LINKS: "true" }, link);
    expect(linkLine()).toBe(`[sign-in link] ${link.to} ${link.url}`);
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

describe("Google callback, with Google's reply faked", () => {
  const encode = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  /** Runs the whole round trip. No request leaves the test: fetch is replaced. */
  async function googleSignIn(profile: { email: string; email_verified: boolean }) {
    const cookies: Cookies = new Map();
    const start = await call("/api/auth/sign-in/social", {
      method: "POST",
      cookies,
      body: JSON.stringify({ provider: "google", callbackURL: "/", errorCallbackURL: "/sign-in-error" }),
    });
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;

    const idToken = [
      encode({ alg: "RS256", typ: "JWT" }),
      encode({
        iss: "https://accounts.google.com",
        aud: "placeholder-google-client-id",
        sub: `google-${profile.email}`,
        name: "Sample User",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 600,
        ...profile,
      }),
      "signature",
    ].join(".");
    const outbound: string[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      outbound.push(url);
      return Response.json({ access_token: "fake-access-token", id_token: idToken, token_type: "Bearer", expires_in: 600 });
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await call(`/api/auth/callback/google?code=fake-code&state=${encodeURIComponent(state)}`, { cookies });
      return { cookies, location: response.headers.get("location") ?? "", outbound };
    } finally {
      fetchMock.mockRestore();
      error.mockRestore();
    }
  }

  const userRow = (email: string) => env.DB.prepare('SELECT id FROM "user" WHERE email = ?').bind(email).first();

  it("signs in a verified address on the list", async () => {
    const { cookies, location, outbound } = await googleSignIn({ email: "grace@example.com", email_verified: true });
    expect(location).toBe("/");
    expect(outbound.length).toBeGreaterThan(0);
    expect(outbound.every((url) => new URL(url).hostname.endsWith("googleapis.com"))).toBe(true);
    expect(await (await call("/api/me", { cookies })).json()).toMatchObject({ user: { email: "grace@example.com" } });
  });

  it("refuses an address Google has not verified, even one on the list", async () => {
    // hedy@example.com is on the list and has no account yet.
    const { cookies, location } = await googleSignIn({ email: "hedy@example.com", email_verified: false });
    expect(location).toContain("/sign-in-error?error=email_not_verified");
    expect((await call("/api/me", { cookies })).status).toBe(401);
    expect(await userRow("hedy@example.com")).toBeNull();
  });

  it("refuses a verified address that is off the list", async () => {
    const { cookies, location } = await googleSignIn({ email: "stranger@example.com", email_verified: true });
    expect(location).toContain("/sign-in-error?error=signup_closed");
    expect((await call("/api/me", { cookies })).status).toBe(401);
    expect(await userRow("stranger@example.com")).toBeNull();
  });
});

describe("database", () => {
  it("migrations match what Better Auth expects", async () => {
    const { toBeCreated, toBeAdded } = await getMigrations(createAuth(env).options);
    expect(toBeCreated).toEqual([]);
    expect(toBeAdded).toEqual([]);
  });
});
