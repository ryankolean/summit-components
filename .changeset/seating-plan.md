---
"@summit/seating-plan": minor
---

seating-plan: new package. The rules behind a seating chart, with no screen of
its own. Pure functions seat, move, swap and unseat a guest and add, rename and
remove a table. `autoSeat(plan, guests)` makes a first plan: largest households
first, a household at one table when one has room, nobody beside someone they
are kept apart from, and seats already chosen left alone. `warnings(plan, guests)`
reports keep-apart pairs at one table, seated guests who declined and split
households. `catererList(plan, guests)` gives head counts, meals and allergy
notes by table. `startHistory`, `record` and `undo` step back through changes.
A plan is plain JSON, and there are no runtime dependencies.
