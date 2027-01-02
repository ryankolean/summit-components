import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the Workers runtime against a local D1 database. Every
// binding below is a fixed placeholder, so a local .dev.vars cannot change a
// result and nothing reaches Google or a mail provider.
const placeholders = {
  BETTER_AUTH_URL: "http://localhost:5173",
  BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else",
  GOOGLE_CLIENT_ID: "placeholder-google-client-id",
  GOOGLE_CLIENT_SECRET: "placeholder-google-client-secret",
};

// wrangler.jsonc lists these as required secrets. Setting them here lets the
// suite run with no .dev.vars file, as it does in CI.
Object.assign(process.env, placeholders);

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          ...placeholders,
          OPEN_SIGNUP: "false",
          LOG_SIGN_IN_LINKS: "true",
          ALLOWED_EMAILS: "ada@example.com, grace@example.com, hedy@example.com",
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
        },
      },
    })),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
