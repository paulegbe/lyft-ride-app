# Team

This repo is built by a lead and five specialists. Each role owns a set of files so parallel work does not collide. If a task needs a file another role owns, the lead splits it or sequences the work.

Design source: [Figma file](https://www.figma.com/design/o6mUzXAqLFV8tRqWgdjSkf).

## Roles

### Lead
Plans the work, splits it into tasks, and merges pull requests.

Owns:
- `README.md`
- `TEAM.md`
- decisions about `ride-config.json` (opener lines, tour stops, timings, and copy)

The lead may edit `ride-config.json` when the ride flow changes. Other roles propose flow changes to the lead instead of editing that file on their own.

### Design
Owns the visual system and the passenger and driver look.

Owns:
- `public/css/`

Works from the Figma file. Does not change HTML structure, client scripts, or server behavior.

### Backend
Owns the server, ride state, and hosting.

Owns:
- `src/`
- `wrangler.jsonc`
- `data/`
- real-time sync over Server-Sent Events
- QR scan logging
- hosting and deploy notes that belong with the Worker

Does not change page markup, client scripts, or CSS.

### Frontend
Owns the two interfaces and the pages that connect them.

Owns:
- `public/*.html`
- `public/js/`

Does not change CSS, the server, or the ride-config decisions.

### Tester
Owns automated checks and the end-to-end ride.

Owns:
- `test/`

Runs a full ride end to end: driver start, passenger opener, live tour, QR, scan count, and reset to idle. Reports failures. Does not change product code except tests.

### Reviewer
Read-only. Checks bugs and security before merge.

Owns no files. Does not push commits. Looks for broken ride flow, leaked secrets or personal data, unsafe hosting defaults, and changes outside the author's owned files.

## Workflow

1. The lead opens one task and names the owning role.
2. That role works on one branch and opens one pull request for that task.
3. The tester runs the smoke test and a full ride end to end, and records the result on the pull request.
4. The reviewer checks the pull request for bugs, security, and file ownership.
5. The lead merges only after the tester and the reviewer have both passed it.

Do not commit secrets, tokens, driver keys, or real scan logs. `.dev.vars` stays local. Scan rows stay in Durable Object storage, not in git.
