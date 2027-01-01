# Rollback and database restore on Cloudflare

How to undo a bad release of a site or app hosted on Cloudflare: put the
previous version of the code back, and restore the database when the data is
the problem. This is the "Rollback plan" item in SUMMIT-252 (SUMMIT-606). DNS
cutover stays in SUMMIT-252.

**Undoing a release puts the code back and leaves the data as it is.** A
rollback never touches D1, KV or R2 data. So a database change has to be safe
for the old code too, or the database has to be restored as a separate step.

Examples here use placeholders (`YOUR_DATABASE`, `<BOOKMARK>`). This repo is
public: real database ids and account details never go in it.

## Which one do I need

| What is wrong | Do this |
|---|---|
| The new code is broken, the data is fine | Undo the release: [Worker](#undo-a-worker-release) or [Pages](#undo-a-pages-release) |
| The data is wrong (bad migration, bad bulk write), the code is fine | [Restore the D1 database](#restore-a-d1-database) |
| Both: the release shipped a schema change the old code cannot run on | Undo the release first so traffic is on known code, then restore the database |
| The old code would work on the new schema | Undo the release only. This is what [Before any database change](#before-any-database-change) buys |

Undo the code first when in doubt. It does not lose data, and releasing again
puts the new code back. A database restore overwrites data.

## Undo a Worker release

Reference: https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/

From the Worker's directory:

```bash
wrangler rollback                # pick the version when prompted
wrangler rollback <VERSION_ID>   # or name the version
```

Or in the dashboard: Workers & Pages, select the Worker, Deployments, the three
dot menu on the version to go back to, Rollback.

Limits:

- Only the 100 most recently published versions are targets.
- Resources connected to the Worker are not changed. D1, KV and R2 keep the
  data they have now.
- It is blocked when the version being restored is bound to an R2 bucket, KV
  namespace or queue that no longer exists.
- It is blocked when a Durable Object class change happened between the target
  version and the live one.

When a rollback is blocked, fix forward: revert the commit on a branch and
release that.

## Undo a Pages release

Reference: https://developers.cloudflare.com/pages/configuration/rollbacks/

Dashboard only, as documented:

1. Workers & Pages, select the Pages project, Deployments.
2. In All deployments, open the three dot menu on the deployment to go back to
   and select "Rollback to this deployment".
3. Confirm in the dialog.

Limits:

- Any production deployment that built successfully and has not been deleted
  is a target. Preview deployments are not.
- Deployments older than 30 days are deleted, except the 100 most recent and
  the current production deployment.
- After a rollback, newer deployments are still targets, so rolling forward
  again is the same three steps.

## Restore a D1 database

Reference: https://developers.cloudflare.com/d1/reference/time-travel/

D1 Time Travel restores a database to any minute in the last 7 days on the
Workers Free plan and the last 30 days on Workers Paid, at no extra cost. A
restore is destructive: it overwrites the database in place, and queries in
flight are cancelled. Everything written after the restore point is gone from
the live database.

1. Note where the database is now, so the restore itself can be undone:

   ```bash
   wrangler d1 time-travel info YOUR_DATABASE
   ```

2. Find the restore point. Use the bookmark noted before the change (see
   [Before any database change](#before-any-database-change)), or look one up
   by time:

   ```bash
   wrangler d1 time-travel info YOUR_DATABASE --timestamp="2026-01-15T17:31:11+00:00"
   ```

3. Restore to the bookmark, or to a Unix timestamp:

   ```bash
   wrangler d1 time-travel restore YOUR_DATABASE --bookmark=<BOOKMARK>
   wrangler d1 time-travel restore YOUR_DATABASE --timestamp=UNIX_TIMESTAMP
   ```

   Wrangler warns that all data will be overwritten and asks before it runs.

4. Keep the output. It prints the previous bookmark; restoring to that
   bookmark undoes the restore.

Notes:

- A bookmark outside the plan's retention window cannot be used.
- Restoring does not delete older bookmarks.
- The current bookmark can move on its own from internal maintenance. A newer
  bookmark does not mean the data changed.
- Time Travel cannot clone a database to a new copy. There is no "restore next
  to it and compare": the restore happens on the live database.

## Before any database change

Two habits make a bad release cheap to undo.

**1. Note the current bookmark first.** Before a migration or a bulk write
against production, run:

```bash
wrangler d1 time-travel info YOUR_DATABASE
```

Paste the bookmark and the time into the release PR or ticket. That is the
restore point if the change goes wrong, and it saves looking one up by
timestamp under pressure.

**2. Add in one release, remove in a later one.** New columns and tables go
out in one release. Old ones are removed in a later release, after the first
has proven itself. In between, both the old code and the new code run on the
same schema, so undoing the release needs no database restore.

Worked example: rename `bookings.phone` to `bookings.phone_number`.

The unsafe way is one release that renames the column and ships code reading
`phone_number`. Undo that release and the old code queries `phone`, which no
longer exists. The rollback put the code back and left the schema changed.

The safe way is two releases:

| Release | Schema change | Code | If undone |
|---|---|---|---|
| 1 | Add `phone_number`, copy `phone` into it. `phone` stays. | Writes both columns, reads `phone_number` | Old code reads and writes `phone`, which is still there. Nothing breaks. |
| 2, later | Drop `phone` | No longer mentions `phone` | Release 1 code writes `phone`, which is gone. Restore to the bookmark noted before release 2, or fix forward. |

```sql
-- release 1
ALTER TABLE bookings ADD COLUMN phone_number TEXT;
UPDATE bookings SET phone_number = phone WHERE phone_number IS NULL;

-- release 2, only once release 1 will not be undone
ALTER TABLE bookings DROP COLUMN phone;
```

Release 2 is the only step that cannot be undone by code alone, which is why
it ships on its own, later, with a bookmark noted first.

**Preview and staging never point at the production database.** A preview or
staging copy of a site gets its own D1 database, so a migration can be tried,
and a restore rehearsed, without touching production data. In `wrangler.jsonc`
the staging environment declares its own binding with its own id:

```jsonc
{
  "name": "example-site",
  "main": "src/index.ts",
  "compatibility_date": "2026-01-01",
  // production
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "example-site-prod",
      "database_id": "<production-database-id>"
    }
  ],
  "env": {
    "staging": {
      "d1_databases": [
        {
          "binding": "DB",
          "database_name": "example-site-staging",
          "database_id": "<staging-database-id>"
        }
      ]
    }
  }
}
```

The binding name is the same in both, so the code does not change. The
`database_name` and `database_id` differ. Review rule: the production id
appears exactly once in the file, at the top level, and never under `env`.

## After an undo

- Load the live site and confirm it is on the version you expect, and that the
  broken path works again.
- Record what was undone and when in the ticket: the version or deployment
  rolled back to, and for a restore, both bookmarks (restored to, and the
  previous one that undoes it).
- After a database restore, work out what was written between the restore
  point and the restore. Those rows are gone from the live database and may
  need re-entering.
- Do not re-release the same commit. Fix on a branch, try it against staging,
  then release.
- If the release included a schema change, check it against
  [Before any database change](#before-any-database-change) before it goes out
  again.
