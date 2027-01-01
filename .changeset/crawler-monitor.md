---
"@summit/checks": minor
"@summit/cli": patch
---

checks: add `summit-checks monitor <url>`, a live check that search engines and
AI assistants can reach a site. It fetches the page and its robots.txt and
reports a robots.txt block on a search or answer crawler (error) or a training
crawler (warning), names the "BEGIN Cloudflare Managed content" block when the
live file has one, reports noindex in the meta tag or the `X-Robots-Tag`
header, and warns when the page refuses a crawler's user agent. Exit 0 with no
error, 1 with an error, 3 when the site cannot be reached.

Bodies are read as a stream up to a limit, and a redirect from a public host to
a loopback, link-local or private address is refused unless `--allow-private`
is passed.

robots.txt is now read as RFC 9309 describes, by one parser shared with the
built-file `robots-txt` check, which also reports a named search or answer
crawler that is blocked.

`main()` is now async and resolves to the exit code. `summit check monitor
<url>` runs the new command.
