# Tales ride screens

An in-car passenger tablet and a driver phone. Paul drives for Lyft and wants a passenger in the back seat to see his work, then leave with [akamapaul.com](https://akamapaul.com/). The first conversion goal is a QR scan. Later changes should follow real ride data.

Team roles, file ownership, and the merge workflow are in [TEAM.md](TEAM.md).

There are two interfaces:

1. **Driver** (`/driver`) — Paul’s phone, portrait. A large “I have a passenger” button starts the sequence. He can advance, pause, skip to the QR, and reset to idle when the ride ends. The screen shows what the tablet is displaying, plus QR scan counts.
2. **Passenger** (`/passenger`) — a cheap tablet in the car. Idle while waiting, a short opener, an automated tour of the live site, then a large QR code.

The first conversion goal is a QR scan. The ride flow lives in `ride-config.json`, so the opener lines, tour stops, and timings can change without rewriting the app.

## Run it

```bash
npm install
npm start
```

Then open:

- Driver: [http://127.0.0.1:8787/driver](http://127.0.0.1:8787/driver)
- Passenger: [http://127.0.0.1:8787/passenger](http://127.0.0.1:8787/passenger)
- Both on one laptop: [http://127.0.0.1:8787/stage](http://127.0.0.1:8787/stage)

On a phone and tablet, use the computer’s LAN address instead of `127.0.0.1`, for example `http://192.168.1.20:8787/driver`. Both devices need to reach that same server.

```bash
npm test
```

Pull requests also run that smoke test in GitHub Actions. It starts the server, checks the live-site proxy, and walks a ride through start, pause, tour, QR, scan, and reset.

## How a ride runs

1. Passenger tablet stays on the idle photograph.
2. Paul taps **I have a passenger**. A ride session starts.
3. The tablet shows a short opener built from lines already on the site, including “Akama, can I tell you about yourself?”
4. The tablet walks the live site: home, the introspect story, selected work, Effy Kawira, Ruth and Boaz, Àdìrẹ, About, the Tales of a Village shop, and the American Dream drop.
5. The sequence ends on a QR code. Scanning it logs the ride and sends the passenger’s phone to akamapaul.com.
6. **Ride ended** returns the tablet to idle.

The tour advances on its own. Paul can still pause, jump ahead, or skip straight to the QR.

## Why the live site is shown through this server

akamapaul.com is a Webflow site. It responds with:

- `x-frame-options: SAMEORIGIN`
- `content-security-policy: frame-ancestors 'self'`

A normal browser will refuse to show `https://akamapaul.com` inside an iframe on any other origin. Screenshots are not used as the tour. The passenger screen loads the current HTML from akamapaul.com on each tour step.

What works in a plain browser:

- This app’s server fetches the live page from akamapaul.com, because Paul owns that site.
- It removes the frame-blocking headers and rewrites the site’s own links so they stay on the passenger screen.
- The passenger iframe then shows that live page. Photos, type, and layout still come from the current site, including Webflow’s scripts and the CDN images.
- The QR does not depend on the iframe. It opens the real akamapaul.com on the passenger’s phone.

What a plain browser cannot do:

- It cannot iframe akamapaul.com directly.
- If the passenger tablet navigates the whole window to akamapaul.com, the live site is fully real, but this app’s JavaScript is gone, so the driver phone can no longer pause or advance the tour unless the site itself is given a small script or the tablet runs a kiosk browser that can be told which URL to open.

Checkout, the contact form, and other Webflow posts are not the point of this ride tour. They may not complete correctly through the display proxy. The QR sends people to the real site for anything they want to do themselves.

## Real-time link

The driver phone and passenger tablet talk through one small Node server.

- The tablet keeps an EventSource connection to `/api/events`.
- The phone posts commands to `/api/command`.
- The server owns the ride state and the auto-advance timer, then pushes the new state to every open screen.
- If the event stream drops, each screen also re-reads `/api/state` every few seconds.

That is enough for one car: one phone, one tablet, one ride at a time.

## Scan log

Each QR points at this app, not straight at akamapaul.com, so a scan can be counted. The server records the time, the ride session, and then redirects to `https://akamapaul.com/`.

Scans are appended to `data/scans.jsonl`. The driver screen shows scans for the current ride and for all rides. The same phone hitting the link again within 15 seconds is redirected but not counted twice.

For a passenger phone on cellular data, the QR must use a public URL. Set `PUBLIC_BASE_URL` to that URL. A LAN address only works if the passenger’s phone can reach the car’s server.

## Change the flow

Edit `ride-config.json`:

- `opener` — the lines shown after the ride starts
- `steps` — live paths, labels, and captions
- `openerMs` and `stepMs` — how long each beat stays up
- `qr` and `idle` — the closing and waiting copy

The next ride picks up the file. Restart is not required for a new ride, because the server reads the file when it builds the state.

## Deploy for a real tablet

A workable car setup:

1. Host this Node app on a small public server (a VPS, Render, Fly, or similar) so the passenger phone can open the QR from cellular data.
2. Set `PUBLIC_BASE_URL` to that public `https` address.
3. Set `DRIVER_KEY` to a private value, and open the driver page as `/driver?key=...`. Without that key, anyone who finds the URL could start or reset a ride.
4. Put the tablet in a kiosk browser, locked to `/passenger`, landscape, screen always on. Fully Kiosk Browser on Android is a practical choice for a cheap tablet.
5. Keep the phone on `/driver`.

The tablet needs network for the live site. A phone hotspot is enough if the public server is reachable. If the car has no network, the live tour cannot load; the QR still needs a network on the passenger’s phone.

A later setup can drop the display proxy: add a short custom-code snippet on the Webflow site that listens to this ride server, and have the kiosk open akamapaul.com itself. That keeps the tablet on the real domain for the whole tour. This prototype does not require that change to the live site.

## What this prototype does not do

- It does not book Muse sessions or take shop payments on the tablet.
- It does not identify passengers.
- It is one ride at a time, for one car.
