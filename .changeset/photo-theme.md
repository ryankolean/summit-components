---
"@summit/photo-theme": minor
---

photo-theme: new package. `palette(pixels)` turns the pixels of a lead photo
into a page palette where body text, muted text and white on the accent always
reach 4.5 to 1. `findSubject(pixels, width, height)` finds the main subject, and
`placeTitle(pixels, width, height, options)` picks a title position clear of it
with the text tone and the weakest veil that keeps the title readable. Pure
functions on RGBA arrays, with no runtime dependencies.
