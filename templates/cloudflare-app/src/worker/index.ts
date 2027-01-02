import { getAuth } from "./auth";
import { handleNotes } from "./notes";

// The Worker only sees /api/* (see run_worker_first in wrangler.jsonc). The
// React app and its files are served as static assets without running it.
//
//   /api/auth/*  Better Auth: Google, emailed link, session, sign-out
//   /api/*       everything else needs a session
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const auth = getAuth(env);

    if (url.pathname.startsWith("/api/auth/")) return auth.handler(request);

    if (url.pathname.startsWith("/api/")) {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });

      if (url.pathname === "/api/me" && request.method === "GET") {
        const { id, email, name } = session.user;
        return Response.json({ user: { id, email, name } });
      }

      const notes = await handleNotes(request, url, env.DB, session.user.id);
      if (notes) return notes;
    }

    return Response.json({ error: "not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
