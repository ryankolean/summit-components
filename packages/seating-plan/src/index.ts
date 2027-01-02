// The rules behind a seating chart: who sits where, what is wrong with the
// plan, and a first plan made automatically. Plain data in, plain data out.
// No runtime dependencies and no browser or Node APIs, so it runs anywhere.
//
// Every change function returns a new plan and never touches the one it was
// given. That is what makes undo exact: keep the plans you had.

export type Answer = "yes" | "no" | "none";
export type TableShape = "round" | "long";

export interface Table {
  id: string;
  name: string;
  shape: TableShape;
  /** Number of seats. Seats are numbered 1 to `seats`. */
  seats: number;
}

export interface Seat {
  table: string;
  seat: number;
}

/** Plain data, safe to save with JSON.stringify and load with JSON.parse. */
export interface Plan {
  tables: Table[];
  /** Guest id to the seat that guest holds. */
  seats: Record<string, Seat>;
  /** Pairs of guest ids who should not share a table. */
  apart: [string, string][];
}

export interface Guest {
  id: string;
  household: string;
  name: string;
  answer: Answer;
  meal: string;
  allergy: string;
}

export const SEATING_ERROR_CODES = [
  "unknown-table",
  "duplicate-table",
  "invalid-table",
  "invalid-seat",
  "seat-taken",
  "table-full",
  "already-seated",
  "not-seated",
  "same-guest",
  "duplicate-guest",
] as const;

export type SeatingErrorCode = (typeof SEATING_ERROR_CODES)[number];

export interface SeatingErrorDetails {
  guests?: string[];
  table?: string;
  seat?: number;
}

/**
 * Thrown when a change cannot be made. The message and details hold ids and
 * seat numbers only: never a guest name, an allergy note or a table name.
 */
export class SeatingError extends Error {
  readonly code: SeatingErrorCode;
  readonly details: SeatingErrorDetails;

  constructor(code: SeatingErrorCode, details: SeatingErrorDetails = {}) {
    const parts: string[] = [];
    if (details.guests?.length) parts.push(`guest ${details.guests.join(", ")}`);
    if (details.table !== undefined) parts.push(`table ${details.table}`);
    if (details.seat !== undefined) parts.push(`seat ${details.seat}`);
    super(parts.length ? `${code}: ${parts.join(", ")}` : code);
    this.name = "SeatingError";
    this.code = code;
    this.details = details;
  }
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const seatOf = (plan: Plan, guest: string): Seat | undefined =>
  Object.hasOwn(plan.seats, guest) ? plan.seats[guest] : undefined;

function requireTable(plan: Plan, tableId: string): Table {
  const table = plan.tables.find((t) => t.id === tableId);
  if (!table) throw new SeatingError("unknown-table", { table: tableId });
  return table;
}

function requireSeat(plan: Plan, guest: string): Seat {
  const seat = seatOf(plan, guest);
  if (!seat) throw new SeatingError("not-seated", { guests: [guest] });
  return seat;
}

/** The guest ids at a table, in seat order. */
export function guestsAt(plan: Plan, tableId: string): string[] {
  return Object.keys(plan.seats)
    .filter((g) => plan.seats[g]!.table === tableId)
    .sort((a, b) => plan.seats[a]!.seat - plan.seats[b]!.seat);
}

/** The free seat numbers at a table, lowest first. */
export function freeSeats(plan: Plan, tableId: string): number[] {
  const table = requireTable(plan, tableId);
  const taken = new Set(guestsAt(plan, tableId).map((g) => plan.seats[g]!.seat));
  const free: number[] = [];
  for (let n = 1; n <= table.seats; n++) if (!taken.has(n)) free.push(n);
  return free;
}

/** A free seat at the table: the one asked for, or the lowest free one. */
function openSeat(plan: Plan, tableId: string, seat: number | undefined, guest: string): number {
  const table = requireTable(plan, tableId);
  const free = freeSeats(plan, tableId);
  if (seat === undefined) {
    const first = free[0];
    if (first === undefined) throw new SeatingError("table-full", { guests: [guest], table: tableId });
    return first;
  }
  if (!Number.isInteger(seat) || seat < 1 || seat > table.seats) {
    throw new SeatingError("invalid-seat", { guests: [guest], table: tableId, seat });
  }
  if (!free.includes(seat)) {
    throw new SeatingError("seat-taken", { guests: [guest], table: tableId, seat });
  }
  return seat;
}

/** An empty plan. */
export function createPlan(tables: Table[] = []): Plan {
  return tables.reduce<Plan>((plan, table) => addTable(plan, table), { tables: [], seats: {}, apart: [] });
}

/** Seat a guest who has no seat yet. Without a seat number, the lowest free seat. */
export function seatGuest(plan: Plan, guest: string, tableId: string, seat?: number): Plan {
  if (seatOf(plan, guest)) throw new SeatingError("already-seated", { guests: [guest] });
  const n = openSeat(plan, tableId, seat, guest);
  return { ...plan, seats: { ...plan.seats, [guest]: { table: tableId, seat: n } } };
}

/** Move a seated guest to a free seat. Without a seat number, the lowest free seat. */
export function moveGuest(plan: Plan, guest: string, tableId: string, seat?: number): Plan {
  const from = requireSeat(plan, guest);
  if (from.table === tableId && from.seat === seat) return plan;
  const n = openSeat(plan, tableId, seat, guest);
  return { ...plan, seats: { ...plan.seats, [guest]: { table: tableId, seat: n } } };
}

/** Two seated guests trade seats. */
export function swapGuests(plan: Plan, a: string, b: string): Plan {
  if (a === b) throw new SeatingError("same-guest", { guests: [a] });
  const seatA = requireSeat(plan, a);
  const seatB = requireSeat(plan, b);
  return { ...plan, seats: { ...plan.seats, [a]: { ...seatB }, [b]: { ...seatA } } };
}

/** Take a guest off their table. The guest stays on the guest list. */
export function unseatGuest(plan: Plan, guest: string): Plan {
  requireSeat(plan, guest);
  const seats = { ...plan.seats };
  delete seats[guest];
  return { ...plan, seats };
}

export function addTable(plan: Plan, table: Table): Plan {
  if (plan.tables.some((t) => t.id === table.id)) {
    throw new SeatingError("duplicate-table", { table: table.id });
  }
  const shapeOk = table.shape === "round" || table.shape === "long";
  if (!shapeOk || !Number.isInteger(table.seats) || table.seats < 1) {
    throw new SeatingError("invalid-table", { table: table.id });
  }
  const { id, name, shape, seats } = table;
  return { ...plan, tables: [...plan.tables, { id, name, shape, seats }] };
}

export function renameTable(plan: Plan, tableId: string, name: string): Plan {
  if (requireTable(plan, tableId).name === name) return plan;
  return { ...plan, tables: plan.tables.map((t) => (t.id === tableId ? { ...t, name } : t)) };
}

/** Remove a table. Its guests lose their seats and stay on the guest list. */
export function removeTable(plan: Plan, tableId: string): Plan {
  requireTable(plan, tableId);
  const seats: Record<string, Seat> = {};
  for (const g of Object.keys(plan.seats)) {
    if (plan.seats[g]!.table !== tableId) seats[g] = plan.seats[g]!;
  }
  return { ...plan, tables: plan.tables.filter((t) => t.id !== tableId), seats };
}

function requireUniqueGuests(guests: Guest[]): void {
  const seen = new Set<string>();
  for (const g of guests) {
    if (seen.has(g.id)) throw new SeatingError("duplicate-guest", { guests: [g.id] });
    seen.add(g.id);
  }
}

/** Guests who said yes and have no seat, in guest list order. */
export function unseated(plan: Plan, guests: Guest[]): string[] {
  return guests.filter((g) => g.answer === "yes" && !seatOf(plan, g.id)).map((g) => g.id);
}

/** The first `count` free seats that sit side by side, or the lowest ones. */
function sideBySide(free: number[], count: number): number[] {
  for (let i = 0; i + count <= free.length; i++) {
    if (free[i + count - 1]! - free[i]! === count - 1) return free.slice(i, i + count);
  }
  return free.slice(0, count);
}

/**
 * Seat every guest who said yes and has no seat. Seats already chosen stay.
 *
 * - Guests who declined or have not answered are never seated.
 * - Largest households go first (by how many members still need a seat).
 * - A household goes to one table when a table has room for all of it and
 *   nobody there is to be kept apart from any of them. A table where the
 *   household already sits wins, then the tightest fit, then plan order.
 * - Otherwise its members are seated one by one.
 * - Nobody is put at a table with someone they are kept apart from. A guest
 *   with no other seat stays unseated; see `unseated`.
 *
 * The result depends only on the plan and the set of guests, not on the order
 * of the guest list: ties break on household id, guest id, table order in the
 * plan and lowest seat number.
 */
export function autoSeat(plan: Plan, guests: Guest[]): Plan {
  requireUniqueGuests(guests);
  const todo = guests.filter((g) => g.answer === "yes" && !seatOf(plan, g.id));
  if (todo.length === 0) return plan;

  const work: Plan = { ...plan, seats: { ...plan.seats } };
  const householdOf = new Map(guests.map((g) => [g.id, g.household]));
  const apart = new Map<string, Set<string>>();
  for (const [a, b] of plan.apart) {
    if (!apart.has(a)) apart.set(a, new Set());
    if (!apart.has(b)) apart.set(b, new Set());
    apart.get(a)!.add(b);
    apart.get(b)!.add(a);
  }
  const clashes = (guest: string, tableId: string): boolean =>
    guestsAt(work, tableId).some((other) => apart.get(guest)?.has(other));
  const isHome = (household: string, tableId: string): boolean =>
    guestsAt(work, tableId).some((other) => householdOf.get(other) === household);

  const groups = new Map<string, string[]>();
  for (const g of todo) {
    if (!groups.has(g.household)) groups.set(g.household, []);
    groups.get(g.household)!.push(g.id);
  }
  const order = [...groups.entries()]
    .map(([household, ids]) => ({ household, ids: [...ids].sort(compare) }))
    .sort((a, b) => b.ids.length - a.ids.length || compare(a.household, b.household));

  let placed = 0;
  for (const { household, ids } of order) {
    const apartInside = ids.some((a) => ids.some((b) => apart.get(a)?.has(b)));
    let best: { table: string; free: number[]; home: boolean } | undefined;
    if (!apartInside) {
      for (const table of work.tables) {
        const free = freeSeats(work, table.id);
        if (free.length < ids.length || ids.some((g) => clashes(g, table.id))) continue;
        const home = isHome(household, table.id);
        const better =
          !best || (home && !best.home) || (home === best.home && free.length < best.free.length);
        if (better) best = { table: table.id, free, home };
      }
    }
    if (best) {
      const run = sideBySide(best.free, ids.length);
      for (let i = 0; i < ids.length; i++) {
        work.seats[ids[i]!] = { table: best.table, seat: run[i]! };
      }
      placed += ids.length;
      continue;
    }
    for (const g of ids) {
      const open = work.tables.filter((t) => freeSeats(work, t.id).length > 0 && !clashes(g, t.id));
      const table = open.find((t) => isHome(household, t.id)) ?? open[0];
      if (!table) continue;
      work.seats[g] = { table: table.id, seat: freeSeats(work, table.id)[0]! };
      placed++;
    }
  }
  return placed === 0 ? plan : work;
}

export type WarningKind = "keep-apart" | "declined" | "household-split";

export interface Warning {
  kind: WarningKind;
  /** The guest ids involved. */
  guests: string[];
  /** The table ids involved. */
  tables: string[];
  /** Set for `household-split`. */
  household?: string;
}

/**
 * What is wrong with the plan. Ids only, so the caller writes its own words.
 *
 * - `keep-apart`: a keep-apart pair shares a table.
 * - `declined`: a guest who declined still has a seat.
 * - `household-split`: seated members of one household sit at more than one table.
 */
export function warnings(plan: Plan, guests: Guest[]): Warning[] {
  requireUniqueGuests(guests);
  const found: Warning[] = [];
  for (const [a, b] of plan.apart) {
    const seatA = seatOf(plan, a);
    const seatB = seatOf(plan, b);
    if (a !== b && seatA && seatB && seatA.table === seatB.table) {
      found.push({ kind: "keep-apart", guests: [a, b], tables: [seatA.table] });
    }
  }
  const households = new Map<string, { guests: string[]; tables: string[] }>();
  for (const g of guests) {
    const seat = seatOf(plan, g.id);
    if (!seat) continue;
    if (g.answer === "no") found.push({ kind: "declined", guests: [g.id], tables: [seat.table] });
    if (!households.has(g.household)) households.set(g.household, { guests: [], tables: [] });
    const entry = households.get(g.household)!;
    entry.guests.push(g.id);
    if (!entry.tables.includes(seat.table)) entry.tables.push(seat.table);
  }
  for (const [household, entry] of households) {
    if (entry.tables.length > 1) found.push({ kind: "household-split", household, ...entry });
  }
  return found;
}

export interface CatererSeat {
  seat: number;
  guest: string;
  name: string;
  meal: string;
  allergy: string;
}

export interface CatererTable {
  table: string;
  name: string;
  /** How many people to serve at this table. */
  guests: number;
  /** Meal counts for this table, sorted by meal. Guests with no meal are left out. */
  meals: { meal: string; count: number }[];
  /** One line per person, in seat order. */
  seats: CatererSeat[];
}

/**
 * What the kitchen needs, table by table in plan order: head count, meal
 * counts, and each seat with its meal and allergy note. Guests who declined
 * are left out even if they still hold a seat, and so are seats held by ids
 * that are not on the guest list.
 */
export function catererList(plan: Plan, guests: Guest[]): CatererTable[] {
  requireUniqueGuests(guests);
  const byId = new Map(guests.map((g) => [g.id, g]));
  return plan.tables.map((table) => {
    const seats: CatererSeat[] = [];
    const counts = new Map<string, number>();
    for (const id of guestsAt(plan, table.id)) {
      const g = byId.get(id);
      if (!g || g.answer === "no") continue;
      seats.push({ seat: plan.seats[id]!.seat, guest: id, name: g.name, meal: g.meal, allergy: g.allergy });
      if (g.meal) counts.set(g.meal, (counts.get(g.meal) ?? 0) + 1);
    }
    const meals = [...counts.entries()]
      .map(([meal, count]) => ({ meal, count }))
      .sort((a, b) => compare(a.meal, b.meal));
    return { table: table.id, name: table.name, guests: seats.length, meals, seats };
  });
}

/** The plan now, and the plans before it, oldest first. Plain data. */
export interface History {
  past: Plan[];
  present: Plan;
}

export function startHistory(plan: Plan): History {
  return { past: [], present: plan };
}

/** Remember a change. A change that returned the same plan is not recorded. */
export function record(history: History, next: Plan): History {
  if (next === history.present) return history;
  return { past: [...history.past, history.present], present: next };
}

/** Step back one change. With nothing to undo, the history comes back as it was. */
export function undo(history: History): History {
  const previous = history.past[history.past.length - 1];
  if (!previous) return history;
  return { past: history.past.slice(0, -1), present: previous };
}
