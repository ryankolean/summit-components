---
"@summit/checks": minor
---

Add the `honest-offers` check (SUMMIT-638). It warns about a checkbox that starts ticked inside a form, a date promise with an explicit year that has passed ("Coming Summer 2026"), a scarcity or activity number typed into the page ("Only 3 left"), a decline button or link worded as a self-criticism, and `Review` or `AggregateRating` data in JSON-LD. Every finding is a `warn`, so `gate` never fails on it. `runChecks` accepts `now` so date promises can be read against a fixed clock.
