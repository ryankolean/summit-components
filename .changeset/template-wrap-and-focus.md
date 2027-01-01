---
"summit-astro-site": patch
"summit-next-site": patch
---

Hold the page width on a phone and show keyboard focus on form fields. `body`
in the templates' `site.css` now sets `overflow-wrap: break-word`, so a long
web address or email wraps instead of scrolling the page sideways. The brand
`:focus-visible` outline now also covers `button`, `input`, `select` and
`textarea`.
