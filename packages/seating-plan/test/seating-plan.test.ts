import { describe, expect, it } from "vitest";
import {
  SEATING_ERROR_CODES,
  SeatingError,
  addTable,
  autoSeat,
  catererList,
  createPlan,
  freeSeats,
  guestsAt,
  moveGuest,
  record,
  removeTable,
  renameTable,
  seatGuest,
  startHistory,
  swapGuests,
  undo,
  unseatGuest,
  unseated,
  warnings,
  type Guest,
  type Plan,
  type Table,
} from "@summit/seating-plan";

// Everything here is generated in code from a fixed seed: no real guests.
const SEED = 648;
const LISTS = 50;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rng: () => number, min: number, max: number): number => min + Math.floor(rng() * (max - min + 1));
const pick = <T>(rng: () => number, items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;

interface Case {
  index: number;
  guests: Guest[];
  plan: Plan;
}

/** One generated guest list with tables, keep-apart pairs and a few seats already chosen. */
function makeCase(index: number): Case {
  const rng = mulberry32(SEED * 1000 + index);
  const guests: Guest[] = [];
  const households = int(rng, 4, 16);
  for (let h = 0; h < households; h++) {
    const size = rng() < 0.1 ? int(rng, 7, 9) : int(rng, 1, 5);
    for (let k = 0; k < size; k++) {
      const roll = rng();
      guests.push({
        id: `g${h}-${k}`,
        household: `h${h}`,
        name: `Guest ${h}-${k}`,
        answer: roll < 0.65 ? "yes" : roll < 0.8 ? "no" : "none",
        meal: pick(rng, ["meal-a", "meal-b", "meal-c", ""]),
        allergy: rng() < 0.2 ? `note ${h}-${k}` : "",
      });
    }
  }
  const tables: Table[] = [];
  const tableCount = int(rng, 2, 7);
  for (let t = 0; t < tableCount; t++) {
    tables.push({ id: `t${t}`, name: `Table ${t}`, shape: rng() < 0.8 ? "round" : "long", seats: int(rng, 4, 10) });
  }
  let plan = createPlan(tables);
  const apart: [string, string][] = [];
  for (let p = int(rng, 0, 5); p > 0; p--) {
    const a = pick(rng, guests).id;
    const b = pick(rng, guests).id;
    if (a !== b) apart.push([a, b]);
  }
  plan = { ...plan, apart };
  // Seats already chosen by hand, whatever the guest answered.
  for (let s = int(rng, 0, 6); s > 0; s--) {
    const guest = pick(rng, guests).id;
    const table = pick(rng, tables).id;
    const free = freeSeats(plan, table);
    if (!plan.seats[guest] && free.length) plan = seatGuest(plan, guest, table, pick(rng, free));
  }
  return { index, guests, plan };
}

const CASES = Array.from({ length: LISTS }, (_, i) => makeCase(i));

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** No seat holds two people, no person has two seats, every seat exists. */
function expectSound(plan: Plan): void {
  const taken = new Set<string>();
  const people = new Set<string>();
  for (const [guest, seat] of Object.entries(plan.seats)) {
    const table = plan.tables.find((t) => t.id === seat.table);
    expect(table, `table of ${guest}`).toBeDefined();
    expect(Number.isInteger(seat.seat) && seat.seat >= 1 && seat.seat <= table!.seats).toBe(true);
    const key = `${seat.table}#${seat.seat}`;
    expect(taken.has(key), `seat ${key} held twice`).toBe(false);
    taken.add(key);
    people.add(guest);
  }
  // Each person once across every table's roster.
  const rosters = plan.tables.flatMap((t) => guestsAt(plan, t.id));
  expect(rosters.length).toBe(people.size);
  expect(new Set(rosters).size).toBe(rosters.length);
}

const foesOf = (plan: Plan, guest: string): string[] =>
  plan.apart.filter((p) => p.includes(guest)).map(([a, b]) => (a === guest ? b : a));

/** One random change. Returns the same plan when the change was not possible. */
function randomChange(plan: Plan, guests: Guest[], rng: () => number, step: number): Plan {
  const seated = Object.keys(plan.seats);
  const guest = pick(rng, guests).id;
  const table = plan.tables.length ? pick(rng, plan.tables).id : "none";
  try {
    switch (int(rng, 0, 7)) {
      case 0:
        return seatGuest(plan, guest, table, rng() < 0.5 ? undefined : int(rng, 1, 10));
      case 1:
        return moveGuest(plan, seated.length ? pick(rng, seated) : guest, table, rng() < 0.5 ? undefined : int(rng, 1, 10));
      case 2:
        return swapGuests(plan, seated.length ? pick(rng, seated) : guest, seated.length ? pick(rng, seated) : guest);
      case 3:
        return unseatGuest(plan, seated.length ? pick(rng, seated) : guest);
      case 4:
        return addTable(plan, { id: `new${step}`, name: `New ${step}`, shape: "round", seats: int(rng, 2, 8) });
      case 5:
        return renameTable(plan, table, `Renamed ${step}`);
      case 6:
        return removeTable(plan, table);
      default:
        return autoSeat(plan, guests);
    }
  } catch (error) {
    if (error instanceof SeatingError) return plan;
    throw error;
  }
}

describe("on 50 generated guest lists", () => {
  it("generates the lists the same way every time", () => {
    expect(CASES.length).toBe(50);
    expect(JSON.stringify(makeCase(7))).toBe(JSON.stringify(CASES[7]));
    const answers = new Set(CASES.flatMap((c) => c.guests.map((g) => g.answer)));
    expect([...answers].sort()).toEqual(["no", "none", "yes"]);
    // The lists cover the hard cases: more guests than seats, and room to spare.
    const short = CASES.filter((c) => unseated(autoSeat(c.plan, c.guests), c.guests).length > 0);
    expect(short.length).toBeGreaterThan(5);
    expect(short.length).toBeLessThan(45);
  });

  it("no seat holds two people and no person has two seats, after autoSeat and after every change", () => {
    for (const c of CASES) {
      expectSound(c.plan);
      expectSound(autoSeat(c.plan, c.guests));
      const rng = mulberry32(SEED * 2000 + c.index);
      let plan = c.plan;
      for (let step = 0; step < 60; step++) {
        plan = randomChange(plan, c.guests, rng, step);
        expectSound(plan);
      }
    }
  });

  it("autoSeat never seats anyone who declined or has not answered", () => {
    for (const c of CASES) {
      const after = autoSeat(c.plan, c.guests);
      for (const g of c.guests) {
        if (g.answer !== "yes" && !c.plan.seats[g.id]) expect(after.seats[g.id], g.id).toBeUndefined();
      }
      // From an empty room too: only people who said yes end up seated.
      const fresh = autoSeat({ ...c.plan, seats: {} }, c.guests);
      const yes = new Set(c.guests.filter((g) => g.answer === "yes").map((g) => g.id));
      for (const id of Object.keys(fresh.seats)) expect(yes.has(id), id).toBe(true);
      expect(Object.keys(fresh.seats).length).toBeGreaterThan(0);
    }
  });

  it("undo after 20 random changes returns the exact starting plan", () => {
    for (const c of CASES) {
      const start = deepFreeze(structuredClone(c.plan));
      const startJson = JSON.stringify(start);
      const rng = mulberry32(SEED * 3000 + c.index);
      let history = startHistory(start);
      const snapshots: string[] = [];
      for (let step = 0; history.past.length < 20; step++) {
        expect(step, "ran out of changes").toBeLessThan(2000);
        const before = history.past.length;
        snapshots[before] = JSON.stringify(history.present);
        history = record(history, deepFreeze(randomChange(history.present, c.guests, rng, step)));
        if (history.past.length > before) {
          // A recorded change is a real change, and it left the plan before it alone.
          expect(JSON.stringify(history.present)).not.toBe(snapshots[before]);
          expect(JSON.stringify(history.past[before])).toBe(snapshots[before]);
        }
      }
      expect(history.past.length).toBe(20);
      for (let back = 19; back >= 0; back--) {
        history = undo(history);
        expect(JSON.stringify(history.present)).toBe(snapshots[back]);
      }
      expect(history.past).toEqual([]);
      expect(history.present).toEqual(c.plan);
      expect(JSON.stringify(history.present)).toBe(startJson);
      expect(undo(history)).toBe(history);
    }
  });

  it("autoSeat keeps a household together whenever one table has room for it", () => {
    let together = 0;
    let split = 0;
    for (const c of CASES) {
      const after = autoSeat(c.plan, c.guests);
      const groups = new Map<string, string[]>();
      for (const g of c.guests) {
        if (g.answer !== "yes" || c.plan.seats[g.id]) continue;
        groups.set(g.household, [...(groups.get(g.household) ?? []), g.id]);
      }
      for (const [household, ids] of groups) {
        if (ids.length < 2) continue;
        const tables = new Set(ids.map((g) => after.seats[g]?.table));
        if (tables.size === 1 && !tables.has(undefined)) {
          together++;
          continue;
        }
        split++;
        // Split or short of seats: then no table could have taken them all.
        // Seats only fill up as autoSeat runs, so a table that has room for
        // the whole household at the end had room when its turn came.
        const apartInside = ids.some((a) => foesOf(c.plan, a).some((b) => ids.includes(b)));
        if (apartInside) continue;
        for (const table of after.tables) {
          const own = ids.filter((g) => after.seats[g]?.table === table.id).length;
          const room = freeSeats(after, table.id).length + own;
          const others = guestsAt(after, table.id).filter((g) => !ids.includes(g));
          const clash = ids.some((g) => foesOf(c.plan, g).some((foe) => others.includes(foe)));
          expect(room < ids.length || clash, `case ${c.index} ${household} fits at ${table.id}`).toBe(true);
        }
      }
    }
    expect(together).toBeGreaterThan(50);
    expect(split).toBeGreaterThan(5);
  });

  it("autoSeat never seats a keep-apart pair at one table, and leaves nobody out while a clear seat exists", () => {
    let pairs = 0;
    let leftOut = 0;
    for (const c of CASES) {
      const after = autoSeat(c.plan, c.guests);
      for (const [a, b] of c.plan.apart) {
        const newly = !c.plan.seats[a] || !c.plan.seats[b];
        if (!newly || !after.seats[a] || !after.seats[b]) continue;
        pairs++;
        expect(after.seats[a]!.table, `case ${c.index} ${a} and ${b}`).not.toBe(after.seats[b]!.table);
      }
      for (const guest of unseated(after, c.guests)) {
        leftOut++;
        for (const table of after.tables) {
          const clash = foesOf(c.plan, guest).some((foe) => after.seats[foe]?.table === table.id);
          expect(freeSeats(after, table.id).length === 0 || clash, `case ${c.index} ${guest} at ${table.id}`).toBe(true);
        }
      }
    }
    expect(pairs).toBeGreaterThan(20);
    expect(leftOut).toBeGreaterThan(20);
  });

  it("autoSeat leaves seats already chosen alone", () => {
    let chosen = 0;
    for (const c of CASES) {
      const frozen = deepFreeze(structuredClone(c.plan));
      const after = autoSeat(frozen, c.guests);
      for (const [guest, seat] of Object.entries(c.plan.seats)) {
        chosen++;
        expect(after.seats[guest]).toEqual(seat);
      }
      expect(after.tables).toEqual(c.plan.tables);
      expect(after.apart).toEqual(c.plan.apart);
    }
    expect(chosen).toBeGreaterThan(50);
  });

  it("autoSeat gives the same answer twice, whatever order the guest list is in", () => {
    for (const c of CASES) {
      const first = autoSeat(c.plan, c.guests);
      expect(JSON.stringify(autoSeat(c.plan, c.guests))).toBe(JSON.stringify(first));
      const rng = mulberry32(SEED * 4000 + c.index);
      const shuffled = [...c.guests];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = int(rng, 0, i);
        [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
      }
      expect(autoSeat(c.plan, shuffled)).toEqual(first);
      // Running it again on its own result changes nothing.
      expect(autoSeat(first, c.guests)).toBe(first);
    }
  });

  it("warnings finds every keep-apart pair at one table, seated guest who declined and split household", () => {
    const counts = { "keep-apart": 0, declined: 0, "household-split": 0 };
    for (const c of CASES) {
      // Shuffle people across the room so every kind of problem turns up.
      const rng = mulberry32(SEED * 5000 + c.index);
      let plan: Plan = { ...c.plan, seats: {} };
      for (const g of c.guests) {
        const table = pick(rng, plan.tables).id;
        if (rng() < 0.7 && freeSeats(plan, table).length) plan = seatGuest(plan, g.id, table);
      }
      const found = warnings(plan, c.guests);
      const tableOf = (id: string) => plan.seats[id]?.table;

      const apart = plan.apart.filter(([a, b]) => tableOf(a) && tableOf(a) === tableOf(b));
      expect(found.filter((w) => w.kind === "keep-apart")).toEqual(
        apart.map(([a, b]) => ({ kind: "keep-apart", guests: [a, b], tables: [tableOf(a)] })),
      );

      const declined = c.guests.filter((g) => g.answer === "no" && tableOf(g.id));
      expect(found.filter((w) => w.kind === "declined")).toEqual(
        declined.map((g) => ({ kind: "declined", guests: [g.id], tables: [tableOf(g.id)] })),
      );

      const split = [...new Set(c.guests.map((g) => g.household))].filter(
        (h) => new Set(c.guests.filter((g) => g.household === h && tableOf(g.id)).map((g) => tableOf(g.id))).size > 1,
      );
      const splitFound = found.filter((w) => w.kind === "household-split");
      expect(splitFound.map((w) => w.household)).toEqual(split);
      for (const w of splitFound) {
        const members = c.guests.filter((g) => g.household === w.household && tableOf(g.id)).map((g) => g.id);
        expect(w.guests).toEqual(members);
        expect([...w.tables].sort()).toEqual([...new Set(members.map(tableOf))].sort());
      }
      expect(found.length).toBe(apart.length + declined.length + split.length);
      for (const w of found) counts[w.kind]++;
    }
    expect(counts["keep-apart"]).toBeGreaterThan(5);
    expect(counts.declined).toBeGreaterThan(50);
    expect(counts["household-split"]).toBeGreaterThan(50);
  });
});

const guest = (id: string, household: string, answer: Guest["answer"] = "yes", meal = "", allergy = ""): Guest => ({
  id,
  household,
  name: `Guest ${id}`,
  answer,
  meal,
  allergy,
});
const round = (id: string, seats: number): Table => ({ id, name: `Table ${id}`, shape: "round", seats });

describe("changes", () => {
  const plan = createPlan([round("t1", 4), round("t2", 2)]);

  it("seats, moves, swaps and unseats a guest", () => {
    let p = seatGuest(plan, "a", "t1");
    p = seatGuest(p, "b", "t1", 4);
    expect(p.seats).toEqual({ a: { table: "t1", seat: 1 }, b: { table: "t1", seat: 4 } });
    p = moveGuest(p, "a", "t2", 2);
    expect(p.seats.a).toEqual({ table: "t2", seat: 2 });
    expect(moveGuest(p, "a", "t2", 2)).toBe(p);
    p = swapGuests(p, "a", "b");
    expect(p.seats).toEqual({ a: { table: "t1", seat: 4 }, b: { table: "t2", seat: 2 } });
    p = unseatGuest(p, "a");
    expect(p.seats).toEqual({ b: { table: "t2", seat: 2 } });
    expect(plan.seats).toEqual({});
  });

  it("adds, renames and removes a table", () => {
    let p = addTable(plan, { id: "t3", name: "Third", shape: "long", seats: 12 });
    expect(p.tables.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
    p = renameTable(p, "t3", "Long table");
    expect(p.tables[2]).toEqual({ id: "t3", name: "Long table", shape: "long", seats: 12 });
    expect(renameTable(p, "t3", "Long table")).toBe(p);
    expect(removeTable(p, "t3").tables.map((t) => t.id)).toEqual(["t1", "t2"]);
  });

  it("removing a table unseats its guests and keeps them on the list", () => {
    const guests = [guest("a", "h1"), guest("b", "h1"), guest("c", "h2")];
    const seated = seatGuest(seatGuest(seatGuest(plan, "a", "t1"), "b", "t1"), "c", "t2");
    const after = removeTable(seated, "t1");
    expect(after.seats).toEqual({ c: { table: "t2", seat: 1 } });
    expect(unseated(after, guests)).toEqual(["a", "b"]);
    expect(guests.length).toBe(3);
  });

  it("a plan survives JSON", () => {
    const p = { ...seatGuest(plan, "a", "t1", 3), apart: [["a", "b"]] as [string, string][] };
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  });
});

describe("autoSeat", () => {
  it("seats the largest household first", () => {
    // One table of 4. The household of 4 gets it whole; the pair waits.
    const guests = [guest("a1", "a"), guest("a2", "a"), guest("b1", "b"), guest("b2", "b"), guest("b3", "b"), guest("b4", "b")];
    const after = autoSeat(createPlan([round("t1", 4)]), guests);
    expect(guestsAt(after, "t1")).toEqual(["b1", "b2", "b3", "b4"]);
    expect(unseated(after, guests)).toEqual(["a1", "a2"]);
  });

  it("puts a household at the tightest table that holds all of it, side by side", () => {
    const guests = [guest("a1", "a"), guest("a2", "a")];
    const plan = seatGuest(createPlan([round("big", 8), round("small", 5)]), "x", "small", 2);
    const after = autoSeat(plan, guests);
    // Seat 1 is free too, but 3 and 4 are next to each other.
    expect(after.seats).toMatchObject({ a1: { table: "small", seat: 3 }, a2: { table: "small", seat: 4 } });
    expect(guestsAt(after, "big")).toEqual([]);
  });

  it("joins the table where the household already sits", () => {
    const guests = [guest("a1", "a"), guest("a2", "a")];
    const plan = seatGuest(createPlan([round("t1", 2), round("t2", 6)]), "a1", "t2", 4);
    expect(autoSeat(plan, guests).seats.a2).toEqual({ table: "t2", seat: 1 });
  });

  it("leaves a guest unseated when the only free seat is beside someone to keep apart", () => {
    const guests = [guest("a", "h1"), guest("b", "h2")];
    const plan = { ...seatGuest(createPlan([round("t1", 2)]), "a", "t1"), apart: [["b", "a"]] as [string, string][] };
    const after = autoSeat(plan, guests);
    expect(after).toBe(plan);
    expect(unseated(after, guests)).toEqual(["b"]);
    // With another table, the guest is seated there.
    const roomy = autoSeat(addTable(plan, round("t2", 2)), guests);
    expect(roomy.seats.b).toEqual({ table: "t2", seat: 1 });
  });
});

describe("warnings", () => {
  const guests = [guest("a", "h1"), guest("b", "h1"), guest("c", "h2", "no"), guest("d", "h3")];
  const base = createPlan([round("t1", 4), round("t2", 4)]);

  it("is empty for a plan with nothing wrong", () => {
    const plan = seatGuest(seatGuest(seatGuest(base, "a", "t1"), "b", "t1"), "d", "t2");
    expect(warnings({ ...plan, apart: [["a", "d"]] }, guests)).toEqual([]);
  });

  it("finds a keep-apart pair at one table", () => {
    const plan = { ...seatGuest(seatGuest(base, "a", "t1"), "d", "t1"), apart: [["a", "d"]] as [string, string][] };
    expect(warnings(plan, guests)).toEqual([{ kind: "keep-apart", guests: ["a", "d"], tables: ["t1"] }]);
  });

  it("finds a seated guest who declined", () => {
    expect(warnings(seatGuest(base, "c", "t2"), guests)).toEqual([{ kind: "declined", guests: ["c"], tables: ["t2"] }]);
  });

  it("finds a household split across tables", () => {
    const plan = seatGuest(seatGuest(base, "a", "t1"), "b", "t2");
    expect(warnings(plan, guests)).toEqual([
      { kind: "household-split", household: "h1", guests: ["a", "b"], tables: ["t1", "t2"] },
    ]);
  });
});

describe("catererList", () => {
  it("lists each table with its head count, meal counts and allergy notes, without guests who declined", () => {
    const guests = [
      guest("a", "h1", "yes", "fish", "no nuts"),
      guest("b", "h1", "yes", "beef"),
      guest("c", "h2", "no", "fish"),
      guest("d", "h3", "yes", "fish"),
      guest("e", "h4", "none"),
    ];
    let plan = createPlan([round("t1", 4), round("t2", 2)]);
    plan = seatGuest(plan, "b", "t1", 3);
    plan = seatGuest(plan, "a", "t1", 1);
    plan = seatGuest(plan, "c", "t1", 2);
    plan = seatGuest(plan, "d", "t1", 4);
    plan = seatGuest(plan, "e", "t2");
    plan = seatGuest(plan, "stranger", "t2");
    expect(catererList(plan, guests)).toEqual([
      {
        table: "t1",
        name: "Table t1",
        guests: 3,
        meals: [
          { meal: "beef", count: 1 },
          { meal: "fish", count: 2 },
        ],
        seats: [
          { seat: 1, guest: "a", name: "Guest a", meal: "fish", allergy: "no nuts" },
          { seat: 3, guest: "b", name: "Guest b", meal: "beef", allergy: "" },
          { seat: 4, guest: "d", name: "Guest d", meal: "fish", allergy: "" },
        ],
      },
      { table: "t2", name: "Table t2", guests: 1, meals: [], seats: [{ seat: 1, guest: "e", name: "Guest e", meal: "", allergy: "" }] },
    ]);
  });
});

describe("errors", () => {
  it("never carry a guest name, an allergy note or a table name", () => {
    const NAME = "Zz-Name-Sentinel";
    const ALLERGY = "zz-allergy-sentinel";
    const TABLE = "Zz-Table-Sentinel";
    const guests: Guest[] = [
      { id: "g1", household: "h1", name: NAME, answer: "yes", meal: "fish", allergy: ALLERGY },
      { id: "g2", household: "h1", name: `${NAME} Two`, answer: "yes", meal: "fish", allergy: ALLERGY },
    ];
    const twice = [...guests, guests[0]!];
    let plan = createPlan([{ id: "t1", name: TABLE, shape: "round", seats: 1 }]);
    plan = seatGuest(plan, "g1", "t1");

    const attempts: (() => unknown)[] = [
      () => seatGuest(plan, "g2", "nowhere"),
      () => moveGuest(plan, "g1", "nowhere"),
      () => renameTable(plan, "nowhere", TABLE),
      () => removeTable(plan, "nowhere"),
      () => freeSeats(plan, "nowhere"),
      () => addTable(plan, { id: "t1", name: TABLE, shape: "round", seats: 4 }),
      () => addTable(plan, { id: "t2", name: TABLE, shape: "round", seats: 0 }),
      () => addTable(plan, { id: "t2", name: TABLE, shape: "round", seats: 2.5 }),
      () => addTable(plan, { id: "t2", name: TABLE, shape: "oval" as "round", seats: 2 }),
      () => seatGuest(plan, "g2", "t1", 0),
      () => seatGuest(plan, "g2", "t1", 2),
      () => seatGuest(plan, "g2", "t1", 1.5),
      () => seatGuest(plan, "g2", "t1", 1),
      () => seatGuest(plan, "g2", "t1"),
      () => seatGuest(plan, "g1", "t1"),
      () => moveGuest(plan, "g2", "t1"),
      () => unseatGuest(plan, "g2"),
      () => swapGuests(plan, "g1", "g2"),
      () => swapGuests(plan, "g1", "g1"),
      () => autoSeat(plan, twice),
      () => warnings(plan, twice),
      () => catererList(plan, twice),
    ];
    const codes = new Set<string>();
    for (const attempt of attempts) {
      let error: unknown;
      try {
        attempt();
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(SeatingError);
      const e = error as SeatingError;
      codes.add(e.code);
      const text = [e.message, String(e), e.stack ?? "", JSON.stringify(e), JSON.stringify(e.details)].join("\n");
      for (const secret of [NAME, ALLERGY, TABLE, "fish"]) {
        expect(text.toLowerCase(), `${e.code} leaks`).not.toContain(secret.toLowerCase());
      }
      expect(e.message.startsWith(e.code)).toBe(true);
    }
    // Every error the package can throw was checked.
    expect([...codes].sort()).toEqual([...SEATING_ERROR_CODES].sort());
    expect(new SeatingError("seat-taken", { guests: ["g2"], table: "t1", seat: 1 }).message).toBe(
      "seat-taken: guest g2, table t1, seat 1",
    );
  });
});

describe("README", () => {
  it("usage example does what it says", () => {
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
    plan = { ...plan, apart: [["g1", "g3"]] };
    let history = startHistory(plan);
    history = record(history, autoSeat(history.present, guests));
    expect(history.present.seats).toEqual({
      g1: { table: "t1", seat: 1 },
      g2: { table: "t1", seat: 2 },
      g3: { table: "t2", seat: 1 },
    });
    history = record(history, moveGuest(history.present, "g2", "t2"));
    expect(warnings(history.present, guests)).toEqual([
      { kind: "household-split", household: "h1", guests: ["g1", "g2"], tables: ["t1", "t2"] },
    ]);
    history = undo(history);
    expect(warnings(history.present, guests)).toEqual([]);
    expect(unseated(history.present, guests)).toEqual([]);
    expect(catererList(history.present, guests)[0]).toEqual({
      table: "t1",
      name: "Birch",
      guests: 2,
      meals: [
        { meal: "beef", count: 1 },
        { meal: "fish", count: 1 },
      ],
      seats: [
        { seat: 1, guest: "g1", name: "Sample Guest One", meal: "fish", allergy: "" },
        { seat: 2, guest: "g2", name: "Sample Guest Two", meal: "beef", allergy: "no nuts" },
      ],
    });
    expect(JSON.parse(JSON.stringify(history.present))).toEqual(history.present);
  });
});
