// Sample data: each user's own notes. Every query is scoped by user_id, which
// comes from the session and never from the request.

interface NoteRow {
  id: string;
  body: string;
  created_at: number;
}

const MAX_BODY = 2000;

export async function handleNotes(request: Request, url: URL, db: D1Database, userId: string): Promise<Response | null> {
  if (url.pathname === "/api/notes" && request.method === "GET") {
    const { results } = await db
      .prepare("SELECT id, body, created_at FROM note WHERE user_id = ? ORDER BY created_at DESC LIMIT 100")
      .bind(userId)
      .all<NoteRow>();
    return Response.json({ notes: results });
  }

  if (url.pathname === "/api/notes" && request.method === "POST") {
    const input = (await request.json().catch(() => null)) as { body?: unknown } | null;
    const body = typeof input?.body === "string" ? input.body.trim() : "";
    if (!body || body.length > MAX_BODY) {
      return Response.json({ error: `body must be 1 to ${MAX_BODY} characters` }, { status: 400 });
    }
    const note: NoteRow = { id: crypto.randomUUID(), body, created_at: Date.now() };
    await db
      .prepare("INSERT INTO note (id, user_id, body, created_at) VALUES (?, ?, ?, ?)")
      .bind(note.id, userId, note.body, note.created_at)
      .run();
    return Response.json({ note }, { status: 201 });
  }

  const id = url.pathname.match(/^\/api\/notes\/([^/]+)$/)?.[1];
  if (id && request.method === "DELETE") {
    const result = await db.prepare("DELETE FROM note WHERE id = ? AND user_id = ?").bind(id, userId).run();
    // Someone else's note looks the same as a missing one.
    if (result.meta.changes === 0) return Response.json({ error: "not found" }, { status: 404 });
    return new Response(null, { status: 204 });
  }

  return null;
}
