# @summit/seating-plan

The rules behind a seating chart: who sits where, what is wrong with the plan,
and a first plan made automatically. It has no screen of its own, so a wedding
site, a dinner or a fundraiser can all draw it their own way.

Pure functions on plain data. No runtime dependencies, no browser or Node APIs.

## Usage

```ts
import {
  autoSeat,
  catererList,
  createPlan,
  moveGuest,
  record,
  startHistory,
  undo,
  unseated,
  warnings,
  type Guest,
} from "@summit/seating-plan";

// Invented guests. A guest is an id, a household, a name, an answer
// ("yes", "no" or "none"), a meal and an allergy note.
const guests: Guest[] = [
  { id: "g1", household: "h1", name: "Sample Guest One", answer: "yes", meal: "fish", allergy: "" },
  { id: "g2", household: "h1", name: "Sample Guest Two", answer: "yes", meal: "beef", allergy: "no nuts" },
  { id: "g3", household: "h2", name: "Sample Guest Three", answer: "yes", meal: "fish", allergy: "" },
  { id: "g4", household: "h3", name: "Sample Guest Four", answer: "none", meal: "", allergy: "" },
];

let plan = createPlan([
  { id: "t1", name: "Birch", shape: "round", seats: 2 },
  { id: "t2", name: "Heron", shape: "long", seats: 4 },
]);
plan = { ...plan, apart: [["g1", "g3"]] }; // keep these two at different tables

// A first plan. g1 and g2 share a table, g3 sits elsewhere, g4 has not answered.
let history = startHistory(plan);
history = record(history, autoSeat(history.present, guests));
// history.present.seats:
// { g1: { table: "t1", seat: 1 }, g2: { table: "t1", seat: 2 }, g3: { table: "t2", seat: 1 } }

// A change by hand, and what it broke.
history = record(history, moveGuest(history.present, "g2", "t2"));
warnings(history.present, guests);
// [{ kind: "household-split", household: "h1", guests: ["g1", "g2"], tables: ["t1", "t2"] }]

history = undo(history); // g2 is back beside g1
warnings(history.present, guests); // []
unseated(history.present, guests); // [] (everyone who said yes has a seat)

catererList(history.present, guests)[0];
// { table: "t1", name: "Birch", guests: 2,
//   meals: [{ meal: "beef", count: 1 }, { meal: "fish", count: 1 }],
//   seats: [{ seat: 1, guest: "g1", name: "Sample Guest One", meal: "fish", allergy: "" },
//           { seat: 2, guest: "g2", name: "Sample Guest Two", meal: "beef", allergy: "no nuts" }] }

const saved = JSON.stringify(history.present); // a plan is plain JSON
```

## The data

```ts
interface Plan {
  tables: { id: string; name: string; shape: "round" | "long"; seats: number }[];
  seats: Record<string, { table: string; seat: number }>; // guest id to seat
  apart: [string, string][]; // pairs of guest ids to keep at different tables
}
```

Seats are numbered from 1. The plan holds guest ids only. Names, meals and
allergy notes stay in your guest list, and are passed in where a function needs
them. Keep-apart pairs are plain data: add or remove a pair by writing
`plan.apart`.

## Functions

| Function | What it does |
|---|---|
| `createPlan(tables?)` | An empty plan |
| `seatGuest(plan, guest, table, seat?)` | Seat a guest who has no seat. Without a seat number, the lowest free seat |
| `moveGuest(plan, guest, table, seat?)` | Move a seated guest to a free seat |
| `swapGuests(plan, a, b)` | Two seated guests trade seats |
| `unseatGuest(plan, guest)` | Take a guest off their table |
| `addTable(plan, table)` | Add a table |
| `renameTable(plan, table, name)` | Rename a table |
| `removeTable(plan, table)` | Remove a table. Its guests lose their seats and stay on the guest list |
| `autoSeat(plan, guests)` | Seat everyone who said yes and has no seat |
| `warnings(plan, guests)` | What is wrong with the plan |
| `catererList(plan, guests)` | Head count, meal counts and each seat with meal and allergy note, by table |
| `unseated(plan, guests)` | Ids of guests who said yes and have no seat |
| `guestsAt(plan, table)`, `freeSeats(plan, table)` | Who is at a table, and which seat numbers are free |
| `startHistory(plan)`, `record(history, plan)`, `undo(history)` | Undo |

Every change function returns a new plan and never touches the one it was
given. A change that cannot be made throws a `SeatingError` with a `code` and
`details`. A taken seat is an error, not a silent swap: use `swapGuests`.

### autoSeat

- Only guests who said yes are seated. Guests who declined or have not answered
  are never seated automatically.
- Seats already chosen are left alone.
- Largest households go first, counted by members who still need a seat.
- A household goes to one table whenever a table has room for all of it. A
  table where the household already sits wins, then the tightest fit, then the
  order of tables in the plan. Its members take seats side by side when a run
  of free seats exists.
- When no table holds the whole household, its members are seated one by one.
- Nobody is seated at a table with someone they are to be kept apart from. If
  that is the only seat left, or there are more guests than seats, the guest
  stays unseated: `unseated(plan, guests)` lists who still needs a seat.
- The same plan and guests always give the same answer, whatever order the
  guest list is in. Ties break on household id, then guest id, then table
  order, then lowest seat number.

### warnings

Each warning is `{ kind, guests, tables, household? }`, ids only, so the page
writes its own words.

| Kind | Meaning |
|---|---|
| `keep-apart` | A keep-apart pair shares a table |
| `declined` | A guest who declined still has a seat |
| `household-split` | Seated members of one household sit at more than one table |

### catererList

One entry per table in plan order. Guests who declined are left out even if
they still hold a seat, and guests with no meal are left out of the meal counts.

### Undo

Because no function changes the plan it is given, undo is exact: the history
is the list of plans you had. `record(history, next)` remembers a change,
`undo(history)` steps back one, and both return a new history. A change that
returned the same plan is not recorded. A history is plain JSON too.

## Privacy

Error messages and error details hold ids and seat numbers only. A guest name,
an allergy note or a table name never appears in one, and a test proves it for
every error the package can throw. Use opaque guest ids, not names.
