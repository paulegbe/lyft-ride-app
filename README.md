# Tales ride screens

An in-car passenger tablet and a driver phone. Paul drives for Lyft and wants a passenger in the back seat to see his work, then leave with [akamapaul.com](https://akamapaul.com/). The first conversion goal is a QR scan. Later changes should follow real ride data.

Team roles, file ownership, and the merge workflow are in [TEAM.md](TEAM.md).

There are two interfaces:

1. **Driver** (`/driver`) — Paul’s phone, portrait. A large “I have a passenger” button starts the sequence. He can advance, pause, skip to the QR, and reset to idle when the ride ends. The screen shows what the tablet is displaying, plus QR scan counts.
2. **Passenger** (`/passenger`) — a cheap tablet in the car. Idle while waiting, a short opener, an automated tour of the live site, a QR code, then trivia that keeps going for the rest of the ride.

The first conversion goal is a QR scan. The ride flow lives in `ride-config.json`, so the opener lines, tour stops, and timings can change without rewriting the app.

## Run it

```bash
npm install
npx wrangler dev
```

Then open:

- Driver: [http://127.0.0.1:8787/driver](http://127.0.0.1:8787/driver)
- Passenger: [http://127.0.0.1:8787/passenger](http://127.0.0.1:8787/passenger)
- Both on one laptop: [http://127.0.0.1:8787/stage](http://127.0.0.1:8787/stage)

On a phone and tablet, use the computer’s LAN address instead of `127.0.0.1`, for example `http://192.168.1.20:8787/driver`. Both devices need to reach that same Worker. `npx wrangler dev --ip 0.0.0.0` listens on the LAN.

To try the driver key locally, copy `.dev.vars.example` to `.dev.vars` and set `DRIVER_KEY`, or set `DRIVER_KEY_SHA256` to the lowercase hex SHA-256 of that key. Do not commit `.dev.vars`.

```bash
npm test
```

Pull requests also run that smoke test in GitHub Actions. It starts `wrangler dev`, checks the live-site proxy, and walks a ride through start, pause, tour, QR, scan, and reset.

## How a ride runs

1. Passenger tablet stays on the idle photograph.
2. Paul taps **I have a passenger**. A ride session starts.
3. The tablet shows a short opener built from lines already on the site, including “Akama, can I tell you about yourself?”
4. The tablet walks the live site: home, the introspect story, selected work, Effy Kawira, Ruth and Boaz, Àdìrẹ, About, the Tales of a Village shop, and the American Dream drop. Each stop starts at the top, pauses, scrolls smoothly to the bottom, pauses again, and only then moves on.
5. After the tour, the tablet shows a split QR screen: the code on the left, and rotating lines on the right. Scanning it logs the ride and opens `/hi` on the passenger’s phone.
6. Before the first question, the tablet shows “Quick trivia while we ride” and a short challenge. Trivia then keeps looping: a question, a countdown, the answer, then the next question. After every 5 questions the same scan-tracked QR comes back, a brief trivia intro returns, and trivia continues.
7. **Ride ended** returns the tablet to idle.

The tour advances after each page finishes scrolling. A maximum stop time still moves the ride along if a page never reports that it reached the bottom. With the current scroll settings, a typical tour is about 7 minutes. Paul can still pause, jump ahead, or skip to the QR. Pause also holds the scroll, the trivia countdown, and a QR that is about to return to trivia. During trivia, Next skips to the next question, or to the QR when that question finishes a set of 5.

## Why the live site is shown through this Worker

akamapaul.com is a Webflow site. It responds with:

- `x-frame-options: SAMEORIGIN`
- `content-security-policy: frame-ancestors 'self'`

A normal browser will refuse to show `https://akamapaul.com` inside an iframe on any other origin. Screenshots are not used as the tour. The passenger screen loads the current HTML from akamapaul.com on each tour step.

What works in a plain browser:

- This app’s Worker fetches the live page from akamapaul.com, because Paul owns that site.
- It removes the frame-blocking headers and rewrites the site’s own links so they stay on the passenger screen.
- The passenger iframe then shows that live page. Photos, type, and layout still come from the current site, including Webflow’s scripts and the CDN images.
- The QR does not depend on the iframe. It opens the real akamapaul.com on the passenger’s phone.

What a plain browser cannot do:

- It cannot iframe akamapaul.com directly.
- If the passenger tablet navigates the whole window to akamapaul.com, the live site is fully real, but this app’s JavaScript is gone, so the driver phone can no longer pause or advance the tour unless the site itself is given a small script or the tablet runs a kiosk browser that can be told which URL to open.

Checkout, the contact form, and other Webflow posts are not the point of this ride tour. They may not complete correctly through the display proxy. The QR sends people to the real site for anything they want to do themselves.

## Real-time link

The driver phone and passenger tablet talk through one Cloudflare Worker.

- The tablet keeps an EventSource connection to `/api/events`.
- The phone posts commands to `/api/command`.
- A Durable Object named for this one car owns the ride state and the auto-advance alarm, then pushes the new state to every open screen.
- If the event stream drops, each screen also re-reads `/api/state` every few seconds.

That is enough for one car: one phone, one tablet, one ride at a time.

The Worker also serves the driver, passenger, and stage pages as static assets, proxies `/live/…` from akamapaul.com, and sends `/r/…` scan links through the same Durable Object so the count stays consistent.

## Scan log

Each QR points at `${PUBLIC_BASE_URL}/hi?session=…`, so a scan can be counted. The Durable Object records the time and the ride session when `/hi` opens. Older `/r/…` links still log the scan and then send the phone to `/hi`.

`/hi` is the phone page: Book a shoot, then a Hire me row with Portfolio, GitHub, and Résumé, plus Build my website. Page views and button taps are logged in the Durable Object. `/api/scans` returns those counts to the driver. The résumé file is `public/resume.pdf`. It stays out of git because the repo is public; drop the real PDF into the deploy bundle.

The driver screen shows scans for the current ride and for all rides. The same phone hitting the link again within 15 seconds is redirected but not counted twice.

Scan rows stay in Durable Object storage. They are not written to the public repo.

For a passenger phone on cellular data, the QR must use a public URL. Production sets `PUBLIC_BASE_URL` to `https://ride.akamapaul.com`. Local `wrangler dev` uses the address in the browser, so a laptop QR still works.

## Change the flow

Edit `ride-config.json`:

- `opener` — the lines shown after the ride starts
- `steps` — live paths, labels, and captions
- `openerMs` — how long the opening lines stay up
- `scrollTopPauseMs` and `scrollBottomPauseMs` — the brief holds at the top and bottom of each tour page
- `scrollPxPerSec` — how fast the page scrolls
- `scrollSettleMs` — how long the tablet waits for lazy images to finish changing the page height
- `stepMaxMs` — the longest a tour stop may last if the tablet never reports that scrolling finished
- `stepMs` — kept for older notes; tour stops no longer advance on this fixed timer
- `trivia.enabled`, `trivia.qrEvery`, `trivia.questionMs`, `trivia.answerMs`, `trivia.qrMs`, `trivia.introMs`, and `trivia.introRepeatMs` — whether trivia runs, how many questions pass before the QR returns, and how long each question, answer, QR, and intro stay up
- `trivia.kicker` and `trivia.challenge` — the trivia intro lines, including “Quick trivia while we ride”
- `pitch.lines`, `pitch.rotateMs`, and `pitch.footer` — the rotating QR-screen lines, how long each line stays up, and the footer under them
- `links.hire`, `links.github`, `links.book`, `links.website`, and `links.resume` — the `/hi` destinations. `links.resume` defaults to `/resume.pdf`. Résumé stays hidden if that value is empty
- `qr` and `idle` — the QR kicker and waiting copy

Trivia questions live in `data/trivia.json`, with credit to Wisdom Time’s quiz video. Questions 30, 63, and 70 are left out. When a question has `options` and `answerIndex`, the tablet shows A–D and highlights the correct option.

The Worker reads that file from the deployed bundle. After a change, run `npx wrangler deploy` so the next ride picks it up.

## Deploy to Cloudflare Workers

Paul chose Cloudflare as the host. The Worker name is `lyft-ride-app`, on the account that already holds the `akamapaul.com` zone. The free Workers plan is enough for one car.

1. Log in with Wrangler on a machine that can deploy to that account:

```bash
npx wrangler login
```

2. Set the driver secret. Prefer `DRIVER_KEY_SHA256`: the lowercase hex SHA-256 of the UTF-8 driver key. Wrangler will prompt for the value. Do not put the key or its hash in git, `wrangler.jsonc`, or a chat log.

```bash
npx wrangler secret put DRIVER_KEY_SHA256
```

If only the plaintext key is available, `DRIVER_KEY` still works. When `DRIVER_KEY_SHA256` is set, the Worker checks that hash and ignores `DRIVER_KEY`.

3. Deploy. The first deploy also creates the SQLite Durable Object class from the `v1` migration in `wrangler.jsonc`. There is no separate D1 database to create.

```bash
npx wrangler deploy
```

4. Confirm the custom domain `ride.akamapaul.com` is attached. Wrangler creates the DNS record and certificate for that hostname on the existing zone.

5. Open the driver phone at `https://ride.akamapaul.com/driver?key=YOUR_DRIVER_KEY`. The page stores the key in `sessionStorage` and sends it as the `x-driver-key` header on later commands. `/driver` without the key can watch the ride, but it cannot start, pause, skip, or reset. `/passenger` stays public so the tablet can follow along.

`PUBLIC_BASE_URL` is already set to `https://ride.akamapaul.com` in `wrangler.jsonc`, so QR codes use the public hostname.

Useful follow-up commands:

```bash
npx wrangler secret list
npx wrangler deployments list
```

To rotate the driver key, put the new `DRIVER_KEY_SHA256` (or `DRIVER_KEY`) secret again, then reopen the driver page with the new `?key=` value.

## Tablet setup

The passenger tablet should open `/passenger` with no browser address bar once a ride starts. A driver phone cannot force fullscreen on the tablet, because browsers only allow that from a tap on the tablet itself.

1. **iPad Safari.** Open `https://ride.akamapaul.com/passenger`, tap Share, then **Add to Home Screen**. Launch Tales Ride from that icon. It opens full screen, with no Safari bar.
2. **Android Chrome.** Open the same passenger page, open the menu, then **Install app** or **Add to Home screen**. Launch it from the home screen.
3. **Plain browser.** On the idle screen, tap **Tap to go full screen**. If the browser leaves fullscreen, the next tap asks again. The ride still runs if fullscreen is unavailable.
4. **Optional kiosk browser.** Fully Kiosk Browser on Android can lock the tablet to `/passenger`, landscape, with the screen kept on.

Keep the tablet in landscape. The home-screen app uses the black Tales Ride icon.

## Deploy for a real tablet

A workable car setup:

1. Host this Worker on Cloudflare so the passenger phone can open the QR from cellular data.
2. Keep `PUBLIC_BASE_URL` at `https://ride.akamapaul.com`.
3. Set `DRIVER_KEY_SHA256` (or `DRIVER_KEY`) as a Worker secret, and open the driver page as `/driver?key=...`. Without that key, anyone who finds the URL could start or reset a ride.
4. Put the tablet in a kiosk browser, locked to `/passenger`, landscape, screen always on. Fully Kiosk Browser on Android is a practical choice for a cheap tablet.
5. Keep the phone on `/driver`.

The tablet needs network for the live site. A phone hotspot is enough if `ride.akamapaul.com` is reachable. If the car has no network, the live tour cannot load; the QR still needs a network on the passenger’s phone.

A later setup can drop the display proxy: add a short custom-code snippet on the Webflow site that listens to this ride Worker, and have the kiosk open akamapaul.com itself. That keeps the tablet on the real domain for the whole tour. This prototype does not require that change to the live site.

## What this prototype does not do

- It does not book Muse sessions or take shop payments on the tablet.
- It does not identify passengers.
- It is one ride at a time, for one car.
