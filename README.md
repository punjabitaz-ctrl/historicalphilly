# historicalphilly
Historical Philly website project

## Hosting
Moving from GitHub Pages to Cloudflare Pages (see `booking/SETUP-CALL.md`, Part 3).
Cloudflare runs `sh build.sh`, which copies the website into `public/` and leaves out `booking/`.
`_headers` sets the security headers. A page that loads a new outside service (script, font, map
tiles, form) needs that host added to its Content-Security-Policy, and a change to the Plausible
snippet needs a new script hash there. `npm run e2e` in `booking/` tests the pages under these headers.

## Analytics
Every page loads Plausible (cookieless, privacy-friendly analytics) from plausible.io, with the snippet just before `</head>`. A new page needs the same snippet.
