import { type FormEvent, useEffect, useState } from "react";
import { authClient } from "./auth-client";

interface Note {
  id: string;
  body: string;
  created_at: number;
}

export function App() {
  const { data: session, isPending } = authClient.useSession();

  if (isPending) return <main className="page" aria-busy="true" />;
  return <main className="page">{session ? <Notes email={session.user.email} /> : <SignIn />}</main>;
}

function SignIn() {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState(() => new URLSearchParams(location.search).get("error") ?? "");

  async function sendLink(event: FormEvent) {
    event.preventDefault();
    setStatus("sending");
    setError("");
    const result = await authClient.signIn.magicLink({ email, callbackURL: "/", errorCallbackURL: "/" });
    if (result.error) {
      setError(result.error.message ?? "Could not send the link.");
      setStatus("idle");
    } else {
      setStatus("sent");
    }
  }

  async function google() {
    setError("");
    const result = await authClient.signIn.social({ provider: "google", callbackURL: "/", errorCallbackURL: "/" });
    if (result.error) setError(result.error.message ?? "Could not start Google sign-in.");
  }

  return (
    <section className="card">
      <h1>Sign in</h1>
      <button type="button" className="button" onClick={google}>
        Continue with Google
      </button>
      <p className="divider">or</p>
      {status === "sent" ? (
        <p role="status">Check {email} for a sign-in link. It works once and expires in 5 minutes.</p>
      ) : (
        <form onSubmit={sendLink}>
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <button type="submit" className="button button-quiet" disabled={status === "sending"}>
            Email me a link
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

function Notes({ email }: { email: string }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/notes")
      .then((response) => (response.ok ? (response.json() as Promise<{ notes: Note[] }>) : Promise.reject(response)))
      .then((data) => setNotes(data.notes))
      .catch(() => setError("Could not load notes."));
  }, []);

  async function add(event: FormEvent) {
    event.preventDefault();
    setError("");
    const response = await fetch("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body }),
    });
    if (!response.ok) return setError("Could not save the note.");
    const { note } = (await response.json()) as { note: Note };
    setNotes((current) => [note, ...current]);
    setBody("");
  }

  async function remove(id: string) {
    setError("");
    const response = await fetch(`/api/notes/${id}`, { method: "DELETE" });
    if (!response.ok) return setError("Could not delete the note.");
    setNotes((current) => current.filter((note) => note.id !== id));
  }

  return (
    <section className="card">
      <header className="bar">
        <p>{email}</p>
        <button type="button" className="button button-quiet" onClick={() => authClient.signOut()}>
          Sign out
        </button>
      </header>
      <h1>Notes</h1>
      <form onSubmit={add}>
        <label htmlFor="note">New note</label>
        <input id="note" required maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)} />
        <button type="submit" className="button">
          Add
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <ul className="notes">
        {notes.map((note) => (
          <li key={note.id}>
            <span>{note.body}</span>
            <button type="button" className="button button-quiet" onClick={() => remove(note.id)}>
              Delete
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
