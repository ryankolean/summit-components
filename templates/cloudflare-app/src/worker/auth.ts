import { betterAuth } from "better-auth";
import { magicLink } from "better-auth/plugins";
import { sendSignInLink } from "./email";

// Login is Google sign-in plus an emailed link. There is no password login:
// password hashing is reported to exceed the 10 ms of compute the Workers Free
// plan allows per request.

/** Who may create an account. Existing users can always sign in. */
export function maySignUp(env: Env, email: string): boolean {
  if (env.OPEN_SIGNUP === "true") return true;
  const address = email.trim().toLowerCase();
  const allowed = env.ALLOWED_EMAILS.split(",").map((entry) => entry.trim().toLowerCase());
  return address !== "" && allowed.includes(address);
}

async function hasAccount(db: D1Database, email: string): Promise<boolean> {
  const row = await db.prepare('SELECT 1 FROM "user" WHERE email = ?').bind(email.trim().toLowerCase()).first();
  return row !== null;
}

export function createAuth(env: Env) {
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    // The D1 binding is passed as is; Better Auth detects it.
    database: env.DB,
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
      },
    },
    plugins: [
      magicLink({
        expiresIn: 60 * 5,
        // Only a hash of the token is stored, so a database leak leaks no links.
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => {
          // No mail to an address that could not finish signing in. The
          // response is the same either way, so it does not reveal who has an account.
          if (!maySignUp(env, email) && !(await hasAccount(env.DB, email))) return;
          await sendSignInLink(env, { to: email, url });
        },
      }),
    ],
    user: {
      // One gate for both sign-in methods, run before an account is created.
      validateUserInfo: ({ user, source }) => {
        if (source.action === "create-user" && !maySignUp(env, user.email ?? "")) {
          return { error: "signup_closed", errorDescription: "Sign-up is closed for this address." };
        }
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

let cached: Auth | undefined;

/** One instance per isolate: building it on every request costs compute. */
export function getAuth(env: Env): Auth {
  cached ??= createAuth(env);
  return cached;
}
