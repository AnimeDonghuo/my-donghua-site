# 🔥 Anime Donghuo

**Anime Donghuo** is a specialized, mobile-first Chinese animation (Donghua) streaming and download platform built with Next.js, React 19, Tailwind CSS, MongoDB, and Mongoose.

---

## ✨ Features

- **Cinematic Dark Theme**: Premium visual styling with fiery orange/red accents, smooth transitions, and high-res backdrops.
- **Complete Home Page**: Dynamic hero banners, latest episode releases, ongoing series, completed Donghua, movies, genre and release year filters, text search, and ranking boards.
- **Series & Movie Management**: Supports multi-season series, standalone feature films, unlimited episodes, custom titles, audio/subtitle information, and multiple video servers.
- **High-Speed Download Panel**: Visually prominent download center with unlimited download sources, Telegram links, direct downloads, and quality selectors (480p, 720p, 1080p, 2K, 4K).
- **Interactive Player Experience**: Multi-server switcher, previous/next episode navigation, autoplay toggle, picture-in-picture mini player, bookmarking (My List), and stream reporting.
- **Complete Visual Admin Dashboard**: No raw JSON editing. Visual form controls, live image previews, episode manager, Telegram broadcast tools, and stats overview.
- **AniList & MyAnimeList Metadata Importer**: Search any Donghua title and auto-fill metadata with one click.
- **Telegram Automatic Announcements**: Format-matched announcements sent via Telegram Bot API with poster images, episode details, download links, and configurable subtitle commands (`/subtitle eng`, `/subtitle indo`, `/subtitle both`).
- **Private Publishing API**: Programmatic publishing protected by API key authentication, rate limiting, and the required `AYU` security phrase check. Documented in `API-DOCUMENTATION.md`.
- **PWA & Android TWA Project**: Installable Progressive Web App with service worker offline caching plus complete Android Trusted Web Activity source code in `android/`.
- **Legal & Compliance Pages**: Dedicated About Us, Contact Us, Privacy Policy, Terms, DMCA Takedown, Disclaimer, Cookie Policy, and Community Guidelines pages.

---

## 🚀 Environment Variables

Configure the following variables in Koyeb or your `.env.local` file:

```env
# Database
MONGODB_URI=mongodb+srv://USERNAME:PASSWORD@cluster.example.mongodb.net/donghua

# Security
JWT_SECRET=at-least-32-random-characters-secret-string
ADMIN_PASSWORD=your-secure-admin-password
PUBLISH_API_KEY=your-secret-publish-api-key

# Telegram
TELEGRAM_BOT_TOKEN=123456789:ABCdefGHIjklMNOpqrSTUvwxYZ
TELEGRAM_CHANNEL_ID=@AnimeDonghuo
TELEGRAM_WEBHOOK_SECRET=optional-webhook-secret

# Public Site
NEXT_PUBLIC_SITE_NAME=Anime Donghuo
NEXT_PUBLIC_SITE_URL=https://animedonghuo.com
NEXT_PUBLIC_CONTACT_EMAIL=contact@animedonghuo.com
NEXT_PUBLIC_APK_URL=https://animedonghuo.com/app
```

---

## 🛠️ Local Development & Deployment

```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Create optimized production build
npm run build

# Start production server
npm start
```

### Docker / Koyeb Deployment
The included `Dockerfile` uses a multi-stage Alpine Node.js image with Next.js standalone output for ultra-lightweight, rapid deployment on Koyeb.

---

## 🛡️ Security & Hardening (what is enforced)

| Layer | What it does |
| --- | --- |
| `middleware.js` | Blocks stream rippers / site cloners / exploit scanners (`1DM`, `1DM+`, `IDM`, `ADM`, `HTTrack`, `WebCopier`, `sqlmap`, `nikto`, `nuclei`, `dirbuster`, …) **before any HTML is rendered**, while always allowing `Googlebot`, `bingbot`, `DuckDuckBot`, `YandexBot`, `Applebot`, `TelegramBot`, `Twitterbot`, `facebookexternalhit`, `Discordbot`. Instantly `403`s `/.env`, `/.git`, `/wp-admin`, `/phpmyadmin`, `/actuator`, … |
| Player API guard | `/api/player/*` only answers **same-origin** browser contexts (`Sec-Fetch-Site` / `Referer`), rejects script clients (`curl`, `python-requests`, `okhttp`, `puppeteer`, …) and is rate limited (300 req/min/IP). |
| Payload sealing | Every player/download URL is XOR-sealed per request and decrypted **only in the browser after mount**, so `view-source:` / 1DM page-source / JS-disabled scrapers see no stream or download URL at all. |
| Admin CSRF | `/api/admin/*` mutations reject any cross-origin `Origin` header. |
| Admin login | `ADMIN_PASSWORD` compared in constant time, HTTP-only JWT cookie, 5 attempts / 15 min / IP lockout. |
| Telegram bot | Webhook requires `X-Telegram-Bot-Api-Secret-Token` (`TELEGRAM_WEBHOOK_SECRET`); `/login` has **no default code**, uses constant-time compare and is rate limited. |
| Error hygiene | Public API responses never echo driver/Mongo/host error text (mapped through `lib/public-data.js` → `publicError()`). |
| Client data hygiene | All catalogue reads are projected through `toPublicSeries()` — `_id`, `__v`, `telegramMessageId`, `published` and internal flags are stripped before RSC serialization. |
| Headers | HSTS (2y, preload), CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Permissions-Policy`, `Referrer-Policy`, `X-DNS-Prefetch-Control: off`; `X-Powered-By` removed; `Server` rewritten to `cloudflare-edge`. |
| `SecurityShield.jsx` | Detects DevTools opened **from the browser menu** (⋯ → More tools → Developer tools), docked *or* undocked: resize-gap detection, console getter probes, debugger timing trap and a heartbeat pause detector. Blocks `F12`, `Ctrl+Shift+I/J/C/K`, `Ctrl+U`, `Ctrl+S`, `Ctrl+P`, right-click and 1DM/Eruda/vConsole sniffers. **Non-destructive by design:** a 6s grace period, 3-strike confirmation, huge (≥300px) viewport thresholds, no DOM wipe and no `about:blank` redirect — it only overlays a recoverable panel that auto-dismisses when the signal disappears. Disabled on `/admin` and `/api/publish`; the owner can also disable it for 24h by visiting any page with `?shield=off` (`?shield=on` re-enables), or permanently via Admin → Settings → Anti-inspect protection. |

### 🍯 Honeypot & decoy layer
`lib/honeypot.js` + `middleware.js` never say "403" to a scraper — they hand it **fake data**:

- Blocked clients (1DM, IDM, ADM, HTTrack, WebCopier, curl/python/okhttp scripts, empty User-Agent)
  receive a convincing catalogue page whose stream/download URLs point at `*.invalid` hosts that can
  never resolve, and the source IP is quietly banned for 2 hours (banned IPs get decoys everywhere).
- Scanner paths (`/.env`, `/.git`, `/wp-admin`, `/phpmyadmin`, `/backup.zip`, `/db.sql`, `/actuator`, `/cgi-bin`, …)
  answer `200 OK` with decoy JSON/HTML instead of a 403 fingerprint that confirms the probe worked.
- Hidden `nofollow` links (`/trap/*`) exist in the page for link-following scrapers only — humans never see
  them, Google is told to ignore them, and any hit instantly bans the crawler.
- `/api/player/*` opened directly, or from another site, returns a fake HLS manifest instead of the real one.

Legitimate crawlers and social previews (`Googlebot`, `bingbot`, `DuckDuckBot`, `YandexBot`, `Applebot`,
`TelegramBot`, `Twitterbot`, `facebookexternalhit`, `Discordbot`) are never decoyed.

### ⚡ Batch AnimeXin multi-post
Admin → **⚡ Batch Multi-Post** (its own tab, completely separate from the Episode Manager): paste any number of AnimeXin episode links
(one per line) — they can belong to **many different donghua at once**. Press **Scan Links**, edit the
detected series title / episode number / title in the table, then **Create & Post**:

- every distinct series is created automatically (grouped by series title, so 10 episodes of one
  show and 5 of another produce exactly 2 series + 15 episodes),
- each row targets **its own** series title: the slug is always recomputed from the text in that row
  (or from an existing show you pick in the row's dropdown), so renaming / clearing a row can never
  attach the episode to whichever series happened to be selected elsewhere,
- new series get their **metadata auto-filled from Shikimori → AniList → Bangumi** (poster, banner,
  alt title, synopsis, genres, year, studio, rating, status) via `fetchBestMetadata()` — one lookup
  per series, cached 10 min; existing series only get *empty* fields filled, nothing is overwritten,
- players are merged and de-duplicated, existing episodes are never duplicated,
- one Telegram announcement per episode is posted sequentially with a 1.2 s gap (Bot API safe).

After scanning, the batch opens an **episode-by-episode editor** (max 5 links per batch) that works
exactly like the Episode Manager: one episode on screen with series (or an existing-show picker),
episode number, season, title, quality, subtitle, an editable player list and download list, plus
Previous / Next / Skip. Duplicates are detected during the scan: an episode that already exists is
marked **⚠️ exists** and you decide per episode — **Merge new players** (default, never duplicates),
**Overwrite episode**, or **Skip**. Series are merged by name (no more "Ancient  God" vs "Ancient God"
duplicates) and the report lists exactly where each episode landed.

### 🏷️ Player names
Mirror labels are stored/displayed as the short provider name — `Hardsub English Ok.ru` (and duplicated
variants like `Hardsub English Ok.ru Hardsub English Ok.ru`) render as **Ok.ru**. `lib/server-names.js`
(`canonicalServerName`) is applied to every player list on the public site (DTO), when an episode or
series is saved, in the AnimeXin scraper and in the batch importer. Existing rows are repaired with
Content → **🧹 Clean links & player names**.

### 📱 Player rotation / landscape
The PWA manifest no longer forces `portrait-primary` (that lock is why the player could never turn
horizontal and Dailymotion's rotate + volume buttons overlapped). It is now `orientation: "any"`, and
`VideoPlayer` reacts to the browser's `fullscreenchange` event — including when Dailymotion's own
fullscreen/rotate control inside the iframe is used — by calling `screen.orientation.lock("landscape")`
and unlocking when fullscreen exits. No extra buttons were added: tapping the existing player control
now turns the phone horizontal, and `.player-shell` styles fill the viewport in landscape so the
embedded control bar is never clipped.

### ⬇️ Download links: never invented, never duplicated
- The batch editor shows **no download section** until you press “+ Add a download link”; an episode
  created without downloads stores `downloadServers: []`, so the public **Download panel stays hidden**
  (it only renders for real `http(s)` / `tg:` links).
- Every save path (batch, episode save, series save, public DTO, watch page) drops empty rows, requires
  a real URL, and removes duplicate links — so the panel can never appear empty or twice.
- Already broken? Admin → **🎬 Content → 🔀 Merge… → 🧹 Clean empty / duplicate download links**
  (`POST /api/admin/series/clean-downloads`) repairs existing records and reports how many rows it
  removed.

### 📚 Mass batch — whole series from one details page
Admin → **⚡ Batch Multi-Post → 📚 Mass batch — one series page**: paste only the AnimeXin
**series/details** URL. It reads that page (`scrapeAnimexinSeriesPage`), finds every episode link
(`parseAnimexinSeriesHtml`), shows them with a `new` / `exists` badge, and after you confirm it extracts
each episode's players, creates/merges the episodes and posts them to Telegram — all in one run.

- **Episode detection** only accepts links that really belong to the series you pasted (at least two
  shared slug words, same origin, no bookmarks/pagination/other series). Bare `/episode-12/` pages fall
  back to a lenient pass. Numbers come from the URL (`-episode-505-…`), the query string or the link
  text, so `…/wan-jie-du-zun-ten-thousand-worlds` with 505 episodes is read correctly.
- **Only these episodes** (optional) accepts exact numbers and ranges — `1, 20, 500-505` — and wins over
  the range, so it scrapes exactly what you typed and nothing else.
- **English server only:** when a page labels its mirrors by language, only the entry literally
  named **English** is used (whatever host it sits on — Dailymotion, Rumble, Ok.ru, Odysee…).
  `All Sub Player`, `Indonesia`, `Portuguese`, `Turkish`, `Spanish`, `Italian` are never selected.
  Only when an episode has no English-labelled mirror at all does it fall back to a recognised host.
- **Pick the post after the scan:** the mass panel asks *"These episodes belong to"* — search your
  existing posts by name and click one, or **➕ Create post** (name, poster, banner, genres, year,
  synopsis) with **🔍 Search free APIs** (AniList / MyAnimeList / Kitsu / Shikimori / Bangumi) filling
  the fields before **💾 Save post**, which publishes it immediately. Every episode in the run is then
  attached to that post; episodes that already exist are still skipped untouched.
- **Fullscreen button:** the player row has a **⛶ Fullscreen** button (next to *Reload*). It puts the
  **player** — never the site — into fullscreen and locks the screen to landscape, so the player's own
  settings/quality controls keep working normally. Press it again (now labelled *Exit*) to leave. On
  phones held upright without an orientation lock (iOS) the player is rotated with CSS instead, and
  only while fullscreen is genuinely active, so nothing can take over the page.
- **Long shows stay fast:** the series page and the watch page no longer render one card/chip per
  episode. Both show the **newest few** (5 cards / 12 chips) plus **10-episode batches**
  (`1-10`, `11-20`, …); picking a batch renders only those ten. A 500-episode series therefore
  builds at most ~10 cards instead of 500, on the server and in the browser. The series page also
  ships a trimmed episode list (no player/download arrays) to the client.
- **No pop-ups, redirects or "verify you are human":** every third-party player iframe runs in a
  sandbox that grants playback but **not** `allow-popups`, `allow-top-navigation` or `allow-modals`,
  so an embed can no longer open ad tabs, redirect the page or fire dialogs. JW Player mirrors
  (common on older episodes) are no longer embedded at all: `/api/player/jw` reads the public JW
  config and plays the real HLS/MP4 in our own player — zero ads, zero redirects. If a stored link is
  the *page* that hosts the JW player, that page is fetched once and the real manifest is taken out
  of it (public hosts only, no SSRF).
- **MEGA:** every MEGA shape (`mega.nz/file/<id>#KEY`, old `mega.nz/#!<id>!<KEY>`,
  `…/folder/<id>#KEY`, `mega.co.nz`) is rewritten to `mega.nz/embed/<id>#KEY` on save **and** on
  render — the `/file/` form is what produced MEGA's "Content not found". A link without its key
  now shows an explanation + *Open on MEGA* instead of a black box.
- **MEGA is only scraped from `animixplay.com`, `animix.com.in` and `aniwaves.org`** (those pages
  publish MEGA mirrors next to their players). On any other source a MEGA link is ignored.
- **APK line:** every announcement ends with `⬇ DOWNLOAD APK: <link>` (Telegram setting → site
  `apkFileUrl` → site `apkDownloadUrl` → `<site>/download`), range posts included. "Download Link"
  in the status line still means the *episode's* download link.
- **Security baseline (do not regress):** document routes answer only GET/HEAD/OPTIONS (everything
  else is a 405 with `Allow`), unknown URLs are a real 404, API bodies over 1 MB are rejected with 413,
  `/api/*` is rate limited at the edge (180/min; 120/min for `/api/admin/*`, which is also always
  `private, no-store`), JWTs are verified with `algorithms: ["HS256"]`, login requires JSON and is
  locked out per IP and globally, and the CSP has no `unsafe-eval`, no `https:` in script/style/font
  and an explicit `frame-src` allowlist. Player endpoints only accept proxy URLs that already exist
  in our own proxy pool, and every outbound streaming fetch re-validates redirect hops so a 302 to
  localhost/RFC1918/metadata is refused (SSRF guard, `lib/url-safety.js`). Outbound fetches go through
  a **pinned resolver**: the public address that passes validation is the address that is dialled, and
  the resolver itself refuses private answers, so a DNS rebinding flip between check and connect cannot
  reach an internal service. Legacy IPv4 spellings (`2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`),
  IPv4-mapped IPv6 (`::ffff:127.0.0.1`, `::ffff:7f00:1`), NAT64/6to4 embedders, ULA, link-local,
  multicast and reserved ranges are all classified as internal. Proxy fetches are redirect-checked too,
  so an allowed proxy cannot be aimed (directly or via a 3xx) at an internal destination.
  Pool proxies are guarded on their own leg as well: the proxy URL must be public, its
  hostname is resolved through the pinned resolver, and the peer address of every new
  socket (including reconnects) is checked, so an admin-entered proxy cannot point at
  loopback, RFC1918, link-local, metadata or reserved space. The client
  address comes from `lib/client-ip.js`: `CF-Connecting-IP` is honoured only when `CF-Ray` proves
  Cloudflare, otherwise the right-most `X-Forwarded-For` hop (the one the edge appended) is used, so a
  spoofed header cannot reset a rate limit or ban somebody else's IP. Login additionally has a bucket
  keyed on that edge-appended hop, which a client cannot forge by rotating `CF-Connecting-IP`.
- **Honeypot false positives & owner recovery:** `/admin`, `/api/admin/*` and `/api/publish` are never
  decoyed, a player-API hit only bans the player APIs (not the whole site), a missing client IP is
  never banned (so one bad request can't decoy the site for everyone), and `?shield=off` clears the
  ban and remembers a 24 h shield for that device (`?shield=on` removes it). Bans live in memory, so
  a redeploy clears them too.
- **Downloads are per-episode, never inherited:** a series episode shows the Download panel only
  for links added to *that* episode. Series-level download links belong to a movie and are never
  copied onto episodes, so a mass batch can never produce "fake" download buttons — and the
  Download panel needs a real `http(s)`/`tg:` URL to render at all.
- **Download links:** nothing invents them, but a batch can attach them: the mass panel has
  **Download link for every episode (optional)** with an `{ep}` placeholder
  (`https://t.me/channel/{ep}` → 501, 502, …) plus a label (1080p). Single episodes: **Content →
  Episode Manager → episode → ⬇️ Download links**. Rows with no URL stay empty and the Download
  panel stays hidden on the site.
- **Poster fallback:** metadata comes from Shikimori first; if that entry has no poster the lookup
  keeps going and borrows the cover/banner from **AniList**, then Bangumi. A strong Shikimori match
  *with* a poster still costs just one request.
- **One Telegram post for a whole run:** with **One post for the range** ticked (default in the mass
  panel) a 1-60 run sends a single message — `🟡 Episodes: 1-60` — whose button/link points at the
  **series page** (`/series/<slug>`), not at each episode. Untick it if you really want one post per
  episode. Nothing is posted when **Post to Telegram** is off.
- **Mass-batch episodes are hidden from Latest Releases by default:** the mass panel has a
  **Show in Latest Releases** tick-box (off by default). Episodes imported by a batch run are stored
  with `hiddenFromLatest: true`, so adding ep 1-200 to an old show never pushes it to the home page,
  even when the show had no higher episodes yet. Untick/keep off for backfills, tick it for a run that
  really is new. (Normal single-episode publishes stay visible.)
- **Home "Latest Episode Releases" = one card per series:** each show appears once with its
  **highest episode number**, ordered by that show's newest upload. A run that adds EP 1-7 can no
  longer fill the whole row with the same donghua.
- **Detail page "Latest" = highest episode numbers,** never "most recently added": 505, 504, 503 …
  A backfilled old episode can therefore never appear as the newest one. Only the 10-episode batch
  buttons use plain 1 → 10 order.
- **Dailymotion = our own player by default:** native volume/mute and fullscreen that always work,
  and no CSS rotation (a rotated cross-origin iframe made Dailymotion collapse its own control bar and
  hide the volume slider). **🎬 Studio Player** switches back to the Dailymotion iframe if needed.
- **Backfilled episodes are not "new":** if a lower-numbered episode is added after a higher one
  already exists (e.g. a mass batch of ep 21-40 on a show already at 505), it is treated as a
  backfill: it is **hidden from Latest Releases** and stamped with the show's existing upload time
  instead of "now", so the old show never jumps back to the top. This also applies to episodes
  already imported before the rule existed — no re-import needed.
- **Defaults:** new posts and new episodes are created at **1080p**, subtitle **English**. The run
  summary shows the episodes as a compact range (`Episode 1-15`) and whether Telegram posted them.
- **Language-labelled mirrors:** on some episodes the site names its servers only by language
  (`All Sub Player`, `All Sub Player 2`, `Indonesia`, `English`, `Portuguese`, `Turkish`, `Spanish`,
  `Italian`). There the **English / All Sub Player** entries are taken whatever host they use
  (Dailymotion, Rumble, Ok.ru, Odysee …) and each is named after the detected host; `Indonesia` and
  the other languages are ignored. If a mirror points at an internal gateway page instead of a player,
  that page is fetched (max 3, in parallel) and the real player URL is swapped in before saving.
- **Bypassing IP blocks:** every series-page and episode request goes through the admin **Proxy Pool**
  (`⚙️ Site & API → Proxy Pool`, online proxies first), then the AnimeXin mirror hosts, then public
  CORS relays (allorigins, codetabs, corsproxy, cors.lol, thingproxy) and finally a text reader
  (`r.jina.ai`, whose markdown links are converted back to anchors). So the mass batch works even when
  the datacenter IP is blocked.
- **How to use it:** paste the series URL → type the episodes (`501-503`) → *Scan series page* → untick
  anything unwanted → *Extract & publish*. The series page is only used for the title/cover and any
  links it happens to expose; the episode URLs are built from the slug (`{slug}-episode-{n}/`, then
  `-subtitle-indonesia/`) and the **real episode scan** (which races the site, mirrors and relays)
  verifies and extracts them. A 200 s budget per request means a huge range is simply split across
  runs instead of timing out.
- **Lazy-loaded episode lists** (AnimeXin only renders older episodes after you scroll): the page is
  read plus up to 3 paginated pages, and any episode number still missing is resolved by building the
  URL from the series slug (`{slug}-episode-{n}/`, then `-subtitle-indonesia/`) and verifying it really
  is that episode (`resolveEpisodeUrlsByNumber`, capped at 24 probes per run). Rows resolved that way
  show `URL built`; numbers that cannot be verified are listed as "Could not verify … — left out".
- **One details page per run**, with a **range** (`from` … `to`, blank `to` = latest) so you never
  overload the free-tier container.
- **Max 100 episodes per run** (`limit`, default 30); when the range has more, it publishes the first
  batch and tells you to run the next range.
- Publishing runs in **chunks of 10 episodes** (scan + import per chunk), so a 100-episode run never
  keeps one request open for minutes and a single slow episode can't stall the rest; the report at
  the end covers the whole run.
- Episodes already in the database are **locked and skipped**: shown with 🔒 `already added — skipped`,
  never sent to the importer, so their players, title and downloads are not touched and nothing is
  re-posted. Only genuinely new episodes are created/posted.
- `POST /api/admin/batch-animexin` `{ mode: "series-scan", url, from, to, limit }` returns the episode
  list without writing anything; publishing reuses the normal scan + import pipeline.

### 🔀 Merging duplicates afterwards
Admin → **🎬 Content → 🔀 Merge a duplicate series into another**: pick the duplicate (source) and the
one to keep (target); episodes are moved, players/downloads combined without duplicates, missing
poster/banner/genres copied over, and the empty duplicate deleted (`POST /api/admin/series/merge`).

### 🖼 Removing a poster / ✈️ deleting a channel post
- Content list: **🖼✕** removes the poster, **🖼▭✕** removes the banner (`PATCH /api/admin/series`
  now accepts empty `cover`/`banner`), **✈️🗑** deletes that item's Telegram channel post(s).
- Edit form: **✕ Remove poster / ✕ Remove banner** buttons clear the image before saving.
- Episode Manager: **✈️🗑** on an episode deletes that episode's channel post and resets its message
  id so the next save creates a clean new post (`POST /api/admin/telegram` `action: "delete_post"`).

Metadata is used as **content only** — provider names (Shikimori/AniList/…) and credit lines are
stripped (`stripMetadataCredits()`) and never written to the database or shown to visitors.

### 🔗 Link Checker (admin)

**Admin → 🔗 Link Checker** opens a link once, the way a desktop browser would (normal
browser `User-Agent` + `Accept` headers, exactly one visit per click) and shows:

- the **full redirect chain** (status + URL + latency for every hop, limit 6 hops),
- the **final URL** and whether the link redirected at all,
- the page **title / content-type** and a short text preview,
- failure reasons in plain words (`ECONNREFUSED`, timeouts, `403`, blocked targets…).

Two ways to run it:

1. **Direct (server IP)** — from the Koyeb container.
2. **Through a saved proxy** — pick any proxy from the DM proxy pool; the request is
   tunnelled through it with the same SSRF guard and pinned DNS resolver as the
   player (`ProxyAgent` + connection-level peer checks). Only proxies already in the
   pool are accepted, so this can never be used as a generic open tunnel.

**Two proxy buttons:**

- **🎲 Try 1 proxy** — picks one proxy from the pool and runs the check through it.
- **🔁 Try all proxies** — runs one check per saved proxy, one at a time with a 1.2 s
  gap and `■ Stop` to cancel mid-run, and reports **checked / reached / failed** with
  each proxy's HTTP status, latency, stay-active badge and final URL. The
  **proxies to test** box is **blank by default = the whole pool** (37 saved proxies →
  37 tested, 100 → 100). Type a number to cap the run — `5` tests only the first five
  and the summary reads `5 checked of 23`. The box shows `(all of 37)` next to it so
  the target is never ambiguous. Stop the run at any
  time; a proxy that fails is reported for that link only and stays usable everywhere
  else in the site.

**Why a sweep can be greyed out:** the button is disabled (and the reason shown in
the tooltip / under the result) whenever the target is not one of our hosts, so an
unusable button never fires a pointless 403 request. Each swept proxy row also shows
`▶ Dailymotion host` / `no Dailymotion host` and an expandable **"N hops followed"**
list, so the full redirect chain of every proxy is inspectable.

**Shortened links:** paste the shortener, press `Open link` — the chain is followed to
the real destination. If that destination is one of our hosts (e.g. a
`geo.dailymotion.com` embed), a green **🔁 Sweep the destination (host)** button
appears: the sweep then runs against **the resolved destination**, so the shortener
itself gets exactly one visit while your proxies are tested against the player host.
The sweep summary also counts how many proxies **landed on a Dailymotion host**.

**Testing a domain someone else asked you to check:** sweeps only run against your
own hosts by default. If a third party asks you to verify *their* site from your
proxy pool (a class project, a judge's demo), add their domain to deployment config —
`LINK_CHECK_SWEEP_EXTRA_HOSTS=their-site.dev,another.dev` — and their URL becomes
sweep-eligible. It is env config rather than a UI toggle on purpose: enabling it for a
domain is a deliberate decision, and it should only ever hold domains whose owner gave
you the link to test.

**Live progress:** while a sweep runs, the panel shows `3 / 10 proxies — trying
http://…`, a percentage, a two-tone bar that fills **green** for passes and **red**
for failures, and one small block per proxy that turns green/red as each one finishes
(pulsing grey while waiting). The blocks keep their tooltip with the proxy, result and
error, so you can watch the run proxy by proxy.

**When a sweep is refused:** a sweep is a reachability check, so it runs on your own
hosts and on any ordinary link (a project site, a demo URL, a plain product page).
It is refused with a 403 when the link — or any URL in its redirect chain — carries
**referral/affiliate attribution**: Amazon `tag=`, `aff_id`-style parameters, or a
link-service host such as `wishlink.com`. The link is resolved once per 5 minutes,
every hop is inspected, and the reason is shown in the panel, e.g.
*"Proxy sweep refused: the link carries referral attribution (tag=wishlink_…)"*.
A sweep that credits someone is traffic inflation, not a check, so it stops there.
Single checks (`Open link`, `🎲 Try 1 proxy`) still work on any URL.

**Testing a domain someone else asked you to check:** sweeps only run against your
own hosts by default. If a third party asks you to verify *their* site from your
proxy pool (a class project, a judge's demo), add their domain to deployment config —
`LINK_CHECK_SWEEP_EXTRA_HOSTS=their-site.dev,another.dev` — and their URL becomes
sweep-eligible. It is env config rather than a UI toggle on purpose: enabling it for a
domain is a deliberate decision, and it should only ever hold domains whose owner gave
you the link to test.

**Scope of the sweep:** `Try all proxies` is accepted only for our own site, the
player host (`*.dailymotion.com`) and the AnimeXin mirrors — i.e. "can my proxy pool
reach the player / the mirror". A sweep against an arbitrary third-party link is
refused with a 403, because N proxies visiting someone else's link is traffic
inflation rather than a health check. Single checks (**Open link**, **🎲 Try 1
proxy**) work for any link.

**Stay-active test (on by default):** a proxy can answer once and die a second
later, which looks "reachable" but is useless for streaming. With the checkbox on,
the checker loads the page, **waits 4 s**, then requests the same URL once more on
the same route and reports `↻ still active after 4s` (+ the re-check latency) or
`⚠ dropped after 4s` with the reason (`ECONNRESET`, timeout…). So you get both
answers per proxy: *can it reach the site* **and** *does the session survive*.
The wait window is `hold` in the API (`0`–`8000` ms, off unless sent); each check
with it on makes exactly two requests — the page, then one re-check.

After a check that redirects, **↗ Open the destination as well** performs a second,
separate single check on the final URL, so you see both the link you pasted and where
it lands — each one real request, nothing repeated in the background.

API: `POST /api/admin/link-check` (`{ "url": "...", "proxy": "http://…" }`), admin
cookie required, 40 checks/minute per IP, `Cache-Control: no-store`. All hops are
validated against loopback / RFC1918 / link-local / metadata ranges, so the checker
cannot be pointed at internal services.

### 🚩 Visitor stream reports
The **⚠️ Report** button inside the player now posts to `POST /api/reports` (rate limited, 6 per
10 min per IP, duplicate submissions collapsed, IP stored only as a SHA-256 hash). Push

Admin → **🚩 Reports** shows every report with the series, episode, player name, the reason the
viewer picked, their free-text description, plus one-click **🛠 Fix episode**, **✓ Mark fixed**,
**Dismiss**, **↺ Re-open** and delete. The open count is always shown on the tab.
`POST /api/admin/batch-animexin` (`mode: "scan"` is a dry run, `mode: "import"` writes + posts).

### ⚡ Koyeb Free Tier (0.1 vCPU / 512 MB) optimisations
- `next/image` optimisation disabled (covers are already CDN URLs) — no sharp/squoosh CPU burn.
- Catalogue, slug, site-config and sitemap caches (stale-while-revalidate) → a page render costs ~0 DB queries.
- Public HTML is sent with `s-maxage=90, stale-while-revalidate=600, stale-if-error=86400`, so a Cloudflare
  proxy in front absorbs most traffic; APIs get their own short `s-maxage` (search 60s).
- `robots.txt` revalidates daily and `sitemap.xml` hourly instead of being rebuilt per crawl.
- Player resolve endpoints are rate limited and HLS manifests are cached in memory (bounded to 80 entries).
- `productionBrowserSourceMaps: false`, `poweredByHeader: false` and the server runs with
  `--max-old-space-size=320`.

### 🔒 Hiding the hosting provider in the Network tab
The app itself scrubs every header it controls. The outer Koyeb load balancer still
adds `server: envoy` (plus `x-envoy-*`) *after* the app responds, and no application
code can remove that. To mask it completely:

1. Put the domain behind **Cloudflare (orange cloud / proxied)** — the `A`/`CNAME`
   record for the site must be proxied, not DNS-only.
2. Cloudflare dashboard → **Rules → Transform Rules → Modify Response Header**:
   - `Set` `server` → `cloudflare`
   - `Remove` `x-envoy-upstream-service-time`, `x-envoy-decorator-operation`, `x-envoy-attempt-count`
3. Result: Network tab shows `server: cloudflare`, zero `koyeb` / `envoy` traces.

This also gives free DDoS protection, bot-fight and edge caching in front of the app.

### 🔐 Locking the origin so only Cloudflare can reach it (recommended)
Every Koyeb service keeps a public `*.koyeb.app` hostname. Anyone who learns it can
skip Cloudflare entirely — which means `CF-Ray` and `CF-Connecting-IP` become ordinary
client-written headers and the edge rate limiter / honeypot bans can be spoofed.
The app ships an **opt-in** gate for exactly that case:

- Environment: `ORIGIN_AUTH_SECRET` (runtime variable, **no rebuild needed** — verified
  on the standalone build). When it is empty the gate is completely off and nothing
  changes; when it is set, any request without the matching header gets `403`.
- Header: `X-Origin-Auth` (constant-time comparison, value never logged, never echoed).
- Exempt: `GET/HEAD /api/health` only — the liveness probe a platform health check hits
  directly. Point the Koyeb health check at `/api/health`.

Setup (secrets are stored only in Cloudflare's rule and in the Koyeb env, never in git):

1. Generate a value locally, e.g. `openssl rand -hex 32` (do not commit it).
2. Cloudflare → **Rules → Transform Rules → Modify Request Header → Create rule**
   - Rule name: `origin-auth`
   - Expression: `true` (all incoming requests), or `http.host eq "your-domain.tld"`
   - Action: **Set static** · Header name `X-Origin-Auth` · Value `<the generated value>`
   - `Set static` *overwrites* any value the client sent, so a forged header is replaced
     at the edge and only Cloudflare-originated requests carry the real one.
3. Koyeb → service → **Environment** → add `ORIGIN_AUTH_SECRET` = the same value →
   save/redeploy the service (no code change, no image rebuild required for the gate to
   activate; the variable is read at request time).
4. Koyeb → service → **Health checks** → path `/api/health`.
5. Verify:
   - `curl -I https://<service>.koyeb.app/` → `403` (direct origin access is dead)
   - `curl -I https://your-domain.tld/` → `200` (through Cloudflare, header present)
   - `curl -I https://<service>.koyeb.app/api/health` → `200` (health probe still works)

Notes and limits:
- Rotate by updating the Cloudflare rule and the Koyeb variable together; the app picks
  the new value up on the next request (no restart needed), the old value stops working
  immediately.
- If your Cloudflare plan/account or Koyeb service can additionally restrict the origin
  (IP allowlist, private networking, mTLS "Authenticated Origin Pulls"), enable it as a
  second layer — the header gate keeps working regardless and needs no code change.
- The gate is deliberately not enabled by default: a missing/mistyped variable would make
  the site unreachable, so it is an explicit deployment decision.

---

## 🔍 SEO (Google Search)

- `app/robots.js` → dynamic `/robots.txt` (public pages allowed, `/admin`, `/api/`, `/my-list` disallowed, sitemap advertised).
- `app/sitemap.js` → dynamic `/sitemap.xml` with every static page, every `/series/[slug]` and every `/watch/[slug]/[ep]` URL (`lastModified`, `changeFrequency`, `priority`).
- `lib/seo.js` → shared `buildPageMetadata()` (canonical, keywords, OpenGraph, Twitter `summary_large_image`, Googlebot directives) plus JSON-LD builders.
- Structured data: `WebSite` + `SearchAction` + `Organization` site-wide, `TVSeries` / `Movie` + `BreadcrumbList` on series pages, `VideoObject` + `TVEpisode` + `BreadcrumbList` on watch pages, `ItemList` on `/movies`.
- After deploying: add the domain in **Google Search Console**, submit `https://<domain>/sitemap.xml`, and use *URL Inspection → Request indexing* for key pages.

---

## 📱 Android App (APK)
See the [android/README.md](android/README.md) file for instructions on building and signing the Android Trusted Web Activity APK.
