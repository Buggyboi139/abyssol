# Abyssol dashboard

The signed-in dashboard opens on Pearl Tide. Switch games or platforms in the
header. Home, Players, Retention, Revenue and Compare each scroll independently.
The bell opens source status, notification settings, diagnostics and sign-out.
Revenue opens checkout details directly. The first card matches Revenue’s
dates and platform. The diagnostic window below it shows errors divided by
price taps on the selected platform. Older snapshots label combined totals.
The shortfall card covers both stores.

**Unique players** counts distinct PostHog IDs seen in the selected Central
dates, including today. One ID seen in both stores contributes once to All.
A second grouped query checks the combined and per-store results for each
of the 7, 30 and 90 day windows. Expand Who counts for the sample and exclusions.
For players missing a first launch, the earliest versioned event supplies the
release check. These IDs can count toward activity. Retention still requires a
recorded first launch.
Add each Android release time to the on_sale list in config/games.json.
A missing release date appears on Players when it excludes active IDs.

**Player time** uses measured area timers when available. An ≈ marks a total
that also uses intervals between observed game events. A launch, exit, new
session ID or gap of 30 minutes ends a span. Time after the last event is
unknown. If the area cannot be inferred, that interval appears as Unassigned.
The card breaks out measured and estimated seconds. Session and event IDs
used to calculate the intervals stay in the sync job.

**Copy** prepares Markdown locally for a page, one game or both games. The full
report includes pooled and platform-specific results. The ranges and platforms
overlap. Use the player switch to omit individual records before sharing.
Player tags are pseudonyms. PostHog event names and counts describe activity
and possible alert triggers. Delivery is tracked by notification, never per player.

Home and Compare use complete Central dates. The Today card stays live.
Store, product and session snapshots that include today show their own dates.
The retention clock is Central. Each milestone pools the counts from all selected
starting versions over 7, 30 or 90 completed return dates through the latest
cohort snapshot. Start dates shift by the selected day. First week counts any
return on days 1–7 after day 7 closes. GameAnalytics remains an iOS UTC archive.

- **Page:** a Vite single-page app with SVG charts, served by Cloudflare Pages.
- **API and sign-in:** Cloudflare Pages Functions in `functions/api/`. The
  password and every key stay on the server.
- **Data:** one central Supabase Postgres project (`supabase/migrations/`).
- **Sync:** scripts in `sync/`, run by GitHub Actions on a schedule, pull from
  RevenueCat, PostHog, App Store Connect, Google Play, and each game's own
  database into the central one.

A game or platform that is not live shows a `Pre-launch` or `In review` badge
and "No live data yet". Its sync is skipped, and the skip is recorded.

## Turn it on

1. **Central database.** Create a Supabase project. In its SQL editor, run the
   two files in `supabase/migrations/` in order. Or, from this folder:

   ```bash
   bunx supabase db push --db-url "postgresql://postgres.<project-ref>:<password>@<pooler-host>:5432/postgres"
   ```

   Copy the project URL and the service role key (Project Settings, API keys).

2. **Username, password, and session secret.** Run these on your machine.
   Nothing is sent anywhere, and the password is not shown as you type it.

   ```bash
   bun install
   ```

   ```bash
   bun run set-login
   ```

   ```bash
   bun run hash-password --secret
   ```

   The first asks for a username and a password and prints
   `DASHBOARD_USERNAME` and the `DASHBOARD_PASSWORD` hash. The second prints a
   `SESSION_SECRET`. With wrangler signed in (`bun x wrangler login`) and the
   Pages project made, this sets all three on the project instead of printing
   them:

   ```bash
   bun run set-login --cloudflare <project-name> --new-secret
   ```

   To change the username or password later, run it again without
   `--new-secret`, then redeploy.

3. **Cloudflare Pages.** In Workers & Pages, create a Pages project connected
   to this repository:

   | Setting | Value |
   |---|---|
   | Production branch | `main` |
   | Framework preset | None |
   | Build command | `bun run build` |
   | Build output directory | `dist` |

   Add the variables in [Cloudflare Pages variables](#cloudflare-pages-variables)
   as **Secrets**, then deploy again so they take effect.

   Or upload from your machine with no Git connection (a direct-upload
   project, which is how `abyssol` is set up). A push to GitHub then deploys
   nothing: run this after each change, and after changing any secret.

   ```bash
   bun run deploy
   ```

4. **GitHub Actions.** In the repository's Settings, Secrets and variables,
   Actions, add the secrets in [GitHub Actions secrets](#github-actions-secrets).
   Run **Sync hourly** and **Sync daily** once by hand from the Actions tab.

   Because GitHub's `schedule` trigger drops and delays hourly jobs under load,
   a Cloudflare Worker Cron Trigger (`worker/sync-cron.js`) dispatches
   `sync-hourly.yml` (`7 * * * *`, and with `what: quick`, every source but the store listing, at `22,37,52 * * * *`) and `sync-daily.yml` (`20 2,14 * * *`) on
   time via `workflow_dispatch`. An extra quick pull runs at midnight Central.
   The Worker checks the scheduled instant at 05:00 and 06:00 UTC and dispatches
   only the one that matches midnight in Chicago. Deploy it and add a fine-grained GitHub token
   scoped to this repository with **Actions: Read and write**:

   ```bash
   bun run deploy:cron
   ```

   ```bash
   bun x wrangler secret put GITHUB_TOKEN --config worker/wrangler.toml
   ```

5. **Domain.** In the Pages project, Custom domains, add your domain. If the
   domain's DNS is at Cloudflare, Pages adds the record. If it's elsewhere,
   add a `CNAME` for a subdomain that points to `<project>.pages.dev`. An apex
   domain needs Cloudflare DNS. If the domain pointed at GitHub Pages before,
   turn GitHub Pages off in this repository's Settings, Pages.

## Cloudflare Pages variables

Set these in the Pages project (Settings, Variables and Secrets), type
**Secret**, for Production. Add them to Preview too if you use preview builds.

| Name | Value |
|---|---|
| `DASHBOARD_USERNAME` | The one username: 1 to 64 characters, no spaces, any case. Without it nobody can sign in. |
| `DASHBOARD_PASSWORD` | The hash from `bun run set-login`. It starts with `pbkdf2-sha256$`. Never the password itself: a value that is not a hash matches nothing. |
| `SESSION_SECRET` | 32 characters or more, from `bun run hash-password --secret`. Signs the session cookie. |
| `SUPABASE_URL` | The central project's URL, `https://<project-ref>.supabase.co`. |
| `SUPABASE_SERVICE_ROLE_KEY` | The central project's service role (secret) key. |
| `REVENUECAT_WEBHOOK_AUTH` | Optional. 16 characters or more. Only for the [RevenueCat webhook](#revenuecat-webhook). |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional. For [notifications](#notifications): `bun run push-keys` makes and sets all three. |

Changing `DASHBOARD_USERNAME`, `DASHBOARD_PASSWORD`, or `SESSION_SECRET` signs everyone out.

## GitHub Actions secrets

A source with no secret set is skipped, not failed, and its badge reads
"Not connected".

| Secret | Used by | Value |
|---|---|---|
| `SUPABASE_URL` | Both workflows | The central project's URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Both workflows | The central project's service role key. |
| `PEARL_TIDE_REVENUECAT_API_KEY` | Hourly | A RevenueCat v2 secret key for the Pearl Tide project, with read access to charts metrics. |
| `CHILLWATER_REVENUECAT_API_KEY` | Hourly | The same for Chillwater Lake. |
| `SILVERMOSS_REVENUECAT_API_KEY` | Hourly | The same for Silvermoss. |
| `<PREFIX>_REVENUECAT_EXCLUDE` | Hourly | Optional. RevenueCat customer ids or purchase ids to leave out of every number, separated by commas: your own test purchase made in production, for example. Set it with `gh secret set` so the id is never in the repository. |
| `POSTHOG_PERSONAL_API_KEY` | Hourly | A PostHog personal API key (`phx_...`) with the `query:read` scope, scoped to every game's project. Both games are projects in one organization, so one key covers them. |
| `PEARL_TIDE_POSTHOG_PROJECT_ID` | Hourly | The PostHog project id for Pearl Tide: `767644`. |
| `<PREFIX>_POSTHOG_EXCLUDE` | Hourly | Optional. Analytics ids (PostHog distinct ids, comma-separated) of the owner's and household's devices, left out of the exact-day retention cohorts. App Review, TestFlight, Google's pre-launch devices and emulators are left out by `posthog.cohorts` in config/games.json. |
| `CHILLWATER_POSTHOG_PROJECT_ID` | Hourly | The PostHog project id for Chillwater Lake: `768046`. |
| `SILVERMOSS_POSTHOG_PROJECT_ID` | Hourly | The PostHog project id for Silvermoss: `849594`. |
| `<PREFIX>_POSTHOG_PERSONAL_API_KEY` | Hourly | Optional. A key for one game, for a game whose project is in another PostHog account. |
| `POSTHOG_HOST` | Hourly | Optional. `https://us.posthog.com` (the default) or `https://eu.posthog.com`. `<PREFIX>_POSTHOG_HOST` sets it for one game. |
| `PEARL_TIDE_GAME_DB_URL` | Hourly | Optional. A read-only Postgres connection string for Pearl Tide's own Supabase project. See [A read-only role](#a-read-only-role-for-a-game-database). |
| `CHILLWATER_GAME_DB_URL` | Hourly | Optional. The same for Chillwater Lake (also used by Silvermoss when `SILVERMOSS_GAME_DB_URL` is unset, since both share that Supabase project). |
| `ASC_KEY_ID` | Both | The App Store Connect API key's id. A key with the Sales and Reports role is enough for both workflows. |
| `ASC_ISSUER_ID` | Both | The App Store Connect issuer id. |
| `ASC_PRIVATE_KEY` | Both | The whole text of the key's `.p8` file. |
| `ASC_VENDOR_NUMBER` | Daily | Your vendor number (App Store Connect, Payments and Financial Reports). Needed for sales reports. |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Daily | The service account's key file, as JSON. Invite the account in Play Console with "View app information and download bulk reports". |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Both | Optional. The same three as on the Pages project, for [notifications](#notifications). Without them, changes are noted and nothing is sent. |
| `GOOGLE_PLAY_BUCKET` | Daily | The `pubsite_prod_...` bucket name (Play Console, Download reports, Statistics, Copy Cloud Storage URI). Needed for installs and ratings. |

Game 4 reads `GAME4_*` secrets of the same names
(`GAME4_REVENUECAT_API_KEY`, `GAME4_POSTHOG_PROJECT_ID`, `GAME4_GAME_DB_URL`).
The workflows already pass them. `<PREFIX>_REVENUECAT_PROJECT_ID` is optional
for any game: without it, the key's first project is used. To give one game
its own Apple, Google, or PostHog account, add the secret with the game's
prefix (for example `CHILLWATER_ASC_KEY_ID`) and pass it in the workflow.

## Games and when one goes live

`config/games.json` lists the games in tab order: slug, name, bundle ids, the
status of the game and of each platform (`live`, `in_review`, or `prelaunch`),
and the secret prefix. Only public identifiers belong in it. It also holds
the reporting time zone (`timezone`, one for every game), and for a game its
`genre` (which store benchmarks apply), the App Store `storefronts` whose
ratings are added up, the `search_terms` whose rank is tracked, and each
platform's `launched` date.

When a platform goes live, change its status to `live` and push. The next sync
updates the `games` table and starts pulling that platform. To rename Game 3
or Game 4, edit `display_name` and the bundle ids. Keep the slug, or the
history stays under the old one.

## Sources

| Source | Schedule | What it brings | Runs when |
|---|---|---|---|
| Store listing | Hourly | The rating and rating count by storefront, the version on sale and any waiting for review, written reviews, and the rank for each search term | iOS is live |
| RevenueCat | Hourly | Revenue, proceeds, transactions, new, active, and returning players (testers left out), conversion to paying, revenue by product, today so far and the last 24 hours | Any platform is live |
| PostHog | Hourly | DAU, WAU, sessions, new users, exact-day retention cohorts (day 0 to 30), the first-steps funnel, the store funnel, unclean exits, errors, load time, graphics level, and a readable note on what each of the last day's players did | Any platform is live |
| Game database | Hourly | Player counts from the game's own Supabase project | Any platform is live |
| App Store Connect | Twice daily | Downloads, redownloads, updates, proceeds, impressions, page views (each also for App Store search alone), sessions, crashes | iOS is live |
| Google Play | Twice daily | Crash, ANR, low-memory-kill and slow-frame rates, active devices (vitals, once Play has enough devices); installs, uninstalls, ratings, crash and ANR counts, store listing visitors and installs, overall and from Play search and Explore (the statistics exports, several days late); reviews | Android is live |

Apple's analytics reports (impressions, page views, sessions, crashes) need an
ongoing report request for the app. Only an Admin key can create one: run the
daily workflow once with **create_report_request** and an Admin key, or create
it from any Admin session. After that a key with the **Sales and Reports** role
reads everything the sync needs: sales reports (with `ASC_VENDOR_NUMBER`),
analytics reports, versions, and written reviews.

How the analytics files are read:

- A daily file is stamped with the day Apple processed it and restates the two
  or three days before it. Each day is read from the newest file that has it,
  never added up across files, and the processing day itself gets no row.
- A page view is a view of the listing (page type `Product page` or
  `Store sheet`). The report also logs every look at a screenshot or video as
  a page view (`Media view`); those are left out.
- `an_downloads_direct` is first downloads with no page: **Get** tapped in the
  search results. Page to download leaves them out, since the page never
  opened.
- Only `Counts` is read. `Unique Counts` is unique within one row of the report
  (a day, a page type, a source, a device), so adding it across rows or days
  counts a device once for every row it is in. Every store rate is a total
  over a total.
- Analytics days are UTC days. Sales report days are Pacific days. First
  downloads on the charts come from sales reports, and from analytics reports
  when no vendor number is set. The store rates (page to download, impression
  to download) use the analytics count, which covers the same days as the page
  views beside it.

### PostHog events

The dashboard reads the event names the games already use for analytics. Send
them to PostHog with these names and one property:

| Event | Example | Feeds |
|---|---|---|
| `FTUE:<NN_step>` | `FTUE:01_Loaded`, `FTUE:02_Swam` | First-time funnel, in the steps' numbered order |
| `Load:Ready` | | Launches: the session count where the SDK sends no session id |
| `Store:<Step>:<product>` | `Store:Tap:pearls.pouch`, `Store:Sheet:...`, `Store:Bought:...`, `Store:Cancel:...` | Store funnel. `Buy` counts as `Tap` and `Fail` as `Error`. |
| `Session:UncleanExit:<where>` | `Session:UncleanExit:Playing` | Unclean exit rate |
| `App:Error` | | Error count |
| `Gfx:Level:<1-6>` | `Gfx:Level:3` | Graphics level |

Every event carries a `platform` property of `ios` or `android`. Without it,
PostHog's own `$os` is used. A player counts as new on the day of their first
event.

### A read-only role for a game database

In the game's own Supabase project (not the central one), in the SQL editor:

```sql
create role abyssol_reader login password '<a long random password>';
grant usage on schema runway to abyssol_reader;
grant select on all tables in schema runway to abyssol_reader;
-- Only if the tables have row level security on:
alter role abyssol_reader bypassrls;
```

Use the schema the game's queries in `config/games.json` read (`runway` for
Pearl Tide, `boards` for Chillwater Lake). The connection string is the
session pooler's, with the role's name before the project ref:

```text
postgresql://abyssol_reader.<project-ref>:<password>@<pooler-host>:5432/postgres
```

### RevenueCat webhook

Optional. With it, a sale shows within seconds instead of at the next hourly
pull. In RevenueCat (Project settings, Integrations, Webhooks), set:

- **URL:** `https://<your-domain>/api/webhooks/revenuecat?game=pearl-tide`
- **Authorization header:** the same text as `REVENUECAT_WEBHOOK_AUTH`

Production webhook receipts have separate counters and trigger an immediate
notification. Only a reconciled RevenueCat pull writes confirmed revenue and
products. The webhook and pull share a hashed store transaction key where
available. Without that key, the event ID still deduplicates webhook retries.

The sync uses a private `revenuecat.purchase_history` fact with hashed customer
keys. It refreshes changed histories first, then revisits prior purchases for
refunds. A large initial import can take several runs. Until it catches up,
the source reports incomplete coverage and leaves confirmed totals untouched.
The browser never receives the checkpoint.

### Diagnostics and comparison windows

The PostHog sync saves the current window and a disjoint preceding window in
`posthog.diagnostics`. The dashboard and regression checks use that pair when
the optional daily archive is missing or behind. Truncated scans omit the prior
window. The archive keeps 400 days of snapshots when installed.

On an existing production database, apply only missing migrations individually
after checking its schema. `20261209000100_diagnostics.sql` adds the daily
archive. `20261209000200_alerts.sql` adds independent regression subscriptions
and atomic claims. Review its update to existing subscriptions before applying
it. Older databases combine sync and regression notifications under one setting.

### Notifications

The dashboard installs as an app and sends notifications to the phones that
ask for them: new players (PostHog, within the hour), store downloads (the App
Store and Google Play, a day or two late), sales (within seconds with the
RevenueCat webhook, else within the hour), new App Store ratings and written
reviews, and a source that stops syncing or starts again. Each device picks
which of these it gets.

After each sync,
`dashboard_push_changes()` compares the watched numbers with what it last
told (`push_state`) and returns each rise once. A fall (a store correcting
itself, a refund) is noted without a word, and so is a source the first time
it reports for a game, so a new source never sends its history.
`server/notify.js` words them, and `server/webpush.js` sends them as Web Push
(RFC 8291 encryption, RFC 8292 VAPID) on Web Crypto alone, from the Pages
Functions and from the sync alike. A push service that says a device is gone
(404 or 410) drops it; ten failed rounds in a row drop it too. Only a browser's
push service is sent to (FCM, Apple, Mozilla, Windows): `POST /api/push`
refuses any other endpoint, and `PUSH_HOSTS` (comma-separated hosts) adds a
local or test one.

Turn it on:

1. Run the migration `20261127000100_push.sql`.
2. Make the keys and set them on the Pages project and in the Actions
   secrets, then deploy:

   ```bash
   bun run push-keys --subject https://<your-domain> --cloudflare <project> --github <owner/repo>
   ```

   ```bash
   bun run deploy
   ```

3. On Android, open the dashboard in Chrome, sign in, tap the bell, and tap
   **Turn on**. **Install** (or Chrome's menu, Add to Home screen) puts it on
   the home screen as an app. On an iPhone, add it to the Home Screen first
   (Share, Add to Home Screen) and turn notifications on from there: iOS gives
   notifications only to web apps on the Home Screen.

New keys make every device's subscription useless: turn notifications off and
on again on each one.

## API

Every route but the first three answers `401` without a valid session cookie.

| Route | What it does |
|---|---|
| `POST /api/login` | Body `{"username": "...", "password": "..."}`. Sets the session cookie. A wrong username and a wrong password get the same `401`. Ten tries per caller per 15 minutes. |
| `POST /api/logout` | Clears the cookie. |
| `GET /api/session` | `{"authenticated": true}` or `false`. |
| `GET /api/overview?range=7d\|30d\|90d` | Totals and a card a game. |
| `GET /api/game/:slug?range=7d\|30d\|90d&platform=all\|ios\|android` | One game's KPIs, charts, and sync health. |
| `POST /api/webhooks/revenuecat?game=:slug` | Its own secret, not the cookie. |
| `GET /api/push?endpoint=:url` | The VAPID public key, what this device gets, the kinds, and what was sent lately. |
| `POST /api/push` | Body `{"subscription": {...}, "kinds": [...], "device": "..."}`. Turns a device on or changes its kinds. |
| `DELETE /api/push` | Body `{"endpoint": "..."}`. Turns a device off. |
| `POST /api/push/test` | Body `{"endpoint": "..."}`. A test notification to that device alone. |

## Local development

Everything runs locally with made-up numbers: no accounts and no keys.

```bash
bun install
```

```bash
bun test
```

To see the dashboard, start the local database (it runs the real migrations
in PGlite, fills it from the mock APIs, and writes `.dev.vars`), then the
Pages server in a second terminal:

```bash
bun run local
```

```bash
bun run build && bun run pages
```

Open `http://localhost:8788`. The local sign-in is `admin` and `abyssol-local`.
`bun run local --force` fills the pre-launch games too, and `--empty`
fills none.

To try a sync without writing anything:

```bash
bun sync/run.mjs all --dry-run --mock
```

```bash
bun sync/run.mjs revenuecat --game pearl-tide --dry-run
```

The second reads real keys from the environment or from `.env` (copy
`.env.example`). Flags: `--game <slug>`, `--days <n>`, `--dry-run`, `--mock`,
`--force` (also pull platforms that are not live), `--strict` (exit 1 on a
source error), and `--create-report-request`.

## How the numbers are worked out

Both games start a new reporting date at midnight U.S. Central time
(`America/Chicago` in `config/games.json`). PostHog, RevenueCat, community
activity, dashboard ranges and notification counts follow that calendar.
A day can have 23 or 25 hours. Explicit rolling windows such as “last 24 hours”
measure elapsed time. Timestamps are stored as absolute instants.

Open dashboards refresh at midnight or on return from the background.
Missing readings stay pending until the new day's sync arrives. Apple and
Google aggregates keep their published dates because they lack event times.
Archived GameAnalytics days stay in UTC and are shown separately.

A change compares the range with the same number of days before it, and shows
only when at least half of those days have data and fall after launch.

**Testers.** A RevenueCat customer is left out of every number when its
platform is not live, it was first seen before the platform's `launched` date,
its app version is not a plain release number or is newer than the version on
sale, it has a sandbox purchase, or it is named in
`<PREFIX>_REVENUECAT_EXCLUDE`. The Today panel's `ⓘ` says how many were left out.

**Info buttons.** The page shows numbers, bars, and pills. Sources, rules,
time zone and data-lag notes, tester counts, and benchmark links sit behind the
`ⓘ` button on each card, panel, and benchmark row. A click or a tap opens it;
a second one, a click elsewhere, or `Escape` closes it.

**Against the average.** A row for each of the game's own numbers beside the
average for a launch like it: the number, a bar for it on a track with a tick
at the average and a band for the usual range, and a short verdict. The row's
`ⓘ` says how the number is worked out and where the average comes from, with a
link. `config/benchmarks.json` holds every average with its source. Where a
figure exists for a game launched with no marketing, that is the average used;
where none does, the row says whose average it is.

| Row | Our number | The average |
|---|---|---|
| Downloads, first month | The first 30 days on record; before that, the daily pace × 30 | Nine unmarketed solo launches of 2026; on Android, the three that gave Google Play's count |
| Store conversion | First downloads and redownloads ÷ impressions | Apple's peer percentiles when they are on record (those count each device once), else AppTweak's Games average |
| Page to download | First downloads made from the page (those from **Get** in the search results left out) ÷ page views | AppTweak, by genre |
| Store listing to install (Android) | Installs from the Google Play store listing ÷ its visitors, from launch day on | Google's peer percentiles when they are on record, else AppTweak's Google Play average |
| Search clicks | Page views from search ÷ impressions in search | AppFollow's category medians |
| Returning players, day 1, 7, 30 | The share of new players who came back N days later | On the iOS view, Apple's peer percentiles for day 1 and day 7 when they are on record; otherwise, and for day 30, GameAnalytics' yearly report (iOS and Android together; day 1's top quarter per platform) |
| Session length, playtime | Seconds a session and seconds a player a day | GameAnalytics' yearly report; on Android, Google's peer percentiles for time in the app per daily player |
| Daily ÷ monthly players, players lost (Android) | Play Console's own figures for the game, from launch day on | Google's peer percentiles; for players lost, less is better |
| Paying players | Everyone who has bought over everyone who has played, all time; a purchase counts the moment it is made (RevenueCat) | Published indie figures; on Android, RevenueCat's Android median |
| Proceeds per payer | The range's proceeds ÷ the different players who bought in it, each counted once (RevenueCat); shown once Apple's peer percentiles are on record | Apple's peer percentiles |
| Monthly buyers, revenue per purchase (Android) | Play Console's own figures for the game, from launch day on | Google's peer percentiles |
| Revenue, first month | RevenueCat revenue in the first 30 days | Six unmarketed launches of 2026 |

A row with no number yet says what it is waiting for. An average published for one platform sits in that entry's `ios` or `android` block in `config/benchmarks.json` and replaces the shared one on that platform's view. The App Store rows and Apple's peer percentiles are iOS only, and so is the hand-read GameAnalytics fact unless it carries `"platform"`: the Android view never shows them.

**Numbers read by hand.** A tool with no sync of its own can still fill a row.
GameAnalytics has no key in this project, so its figures are read in the browser
and kept as one private row in `game_facts` (key `manual.gameanalytics`), never
in this repository. Session length, playtime and the first-session funnel use
it until PostHog has its own, and say when it was read. To refresh it, upsert
the row with the same shape:

```json
{ "source": "GameAnalytics", "read_at": "YYYY-MM-DD",
  "session": { "secs": 0, "sessions": 0, "per_player_day_secs": 0, "player_days": 0, "note": "optional" },
  "ftue": [{ "key": "01_Step", "players": 0 }] }
```

**Retention is counted on exact days** (`server/cohorts.js`). Day 0 is a
player's first launch; day N counts them only if they played on that exact
calendar day, and only once that day has ended for them, so each day's n is
the players whose day N is over. The days between are never filled in.
PostHog's cohorts come from the sync (fact `posthog.cohorts`: one row a player
by first-launch day in Central time, the version and platform they started on,
and the later days they were seen; no ids), with App Review, TestFlight,
Google's pre-launch devices, emulators and `<PREFIX>_POSTHOG_EXCLUDE` left out
(`posthog.cohorts` in config/games.json holds each version's on-sale time).
GameAnalytics' are read by hand, kept apart as `manual.ga_cohorts` (iOS, UTC
days, its returns stopping at `last_day`):

```json
{ "platform": "ios", "source": "GameAnalytics", "read_at": "YYYY-MM-DD", "zone": "UTC",
  "versions": "1.3.2–1.3.7", "last_day": "YYYY-MM-DD", "note": "optional",
  "excluded": { "review": 0 },
  "groups": [{ "v": "1.3.4", "d0": "YYYY-MM-DD", "n": 0, "n_new": 0, "back": { "1": 0 }, "came": 0 }] }
```

Apple's peer percentiles (App Store Connect, Analytics, Benchmarks) come from a
signed-in console too, so they are kept the same way, one row a game, as
`manual.apple_peers`. Each figure is a share (0.0181 is 1.81%) or US dollars,
and a row ID's block is used in place of the published average on the iOS
view (`d1` and `d7` on the iOS view only, since Apple's are iOS players; the
all-platforms view keeps GameAnalytics'). A block's own `week` overrides the
fact's when Apple shows that metric for another week. `before` says, per row,
what the average was before Apple's, and shows under the row's source. The
row's source reads "Apple App Store Connect peer benchmarks, <group>, <week>
(read <read_at>)". `history` keeps earlier weeks; the dashboard doesn't read it.

```json
{ "week": "week of Nov 9–15 2026", "group": "Simulation, freemium", "read_at": "YYYY-MM-DD",
  "store_conversion": { "p25": 0, "p50": 0, "p75": 0 },
  "d1": { "p25": 0, "p50": 0, "p75": 0 }, "d7": { "p25": 0, "p50": 0, "p75": 0 },
  "proceeds_per_payer": { "p25": 0, "p50": 0, "p75": 0, "week": "week of ..." },
  "before": { "store_conversion": "Until ... the average here was ..." },
  "history": [{ "week": "...", "store_conversion": { "p25": 0, "p50": 0, "p75": 0 } }] }
```

When Apple adds a week, move the current week's figures into `history`, then
set `week`, `read_at` and the figures (only those Apple shows; leave the rest).

Google's are in Play Console, Statistics, Compare to peers, which has no API.
They are kept as `manual.google_peers`, with `"platform": "android"` so only
the Android view uses them. Each figure is the day-by-day percentile averaged
over the days read; times are seconds, money is US dollars. `ours` is Play
Console's own figure for the game, averaged over the days since launch only
(leave it out before there are any), and `ours_days` says which:

```json
{ "platform": "android", "read_at": "YYYY-MM-DD", "days": "the days read", "group": "Simulation",
  "page_to_download": { "p25": 0, "p50": 0, "p75": 0 },
  "playtime": { "p25": 0, "p50": 0, "p75": 0, "ours": 0, "ours_days": "..." },
  "...": "one entry like these for each metric below that Play shows",
  "not_shown": ["metrics Play showed no peer figures for"],
  "history": [{ "read_at": "...", "...": "the read before" }] }
```

When reading again, move the current read into `history`. Each metric in
Compare to peers, and its key:

| Category | Metric | Key | Format |
|---|---|---|---|
| Legacy Store listing performance | Store listing conversion rate, All users | `page_to_download` | % |
| Legacy Store listing performance | Store listing conversion rate, New users | `page_to_download_new` | % |
| Store listing performance | Install click-through rate | `install_ctr` | % |
| Engagement | Average App Usage Time Per DAU | `playtime` | seconds |
| Engagement | Average App Usage Time Per DAD | `playtime_per_device` | seconds |
| Engagement | DAU/MAU | `dau_mau` | % |
| Engagement | Returning users | `returning_dau` | % |
| Engagement | Monthly returning user rate | `monthly_returning` | % |
| Users | User loss rate | `user_loss` | % |
| Monetization | Daily buyer ratio | `daily_buyer_ratio` | % |
| Monetization | Monthly buyer ratio | `buyer_ratio` | % |
| Monetization | Average revenue per daily active user | `arpdau` | USD |
| Monetization | Average revenue per monthly active user | `arpmau` | USD |
| Monetization | Purchases per daily active user | `purchases_per_dau` | number |
| Monetization | Purchases per monthly active user | `purchases_per_mau` | number |
| Monetization | Purchases per daily buyer | `purchases_per_daily_buyer` | number |
| Monetization | Purchases per monthly buyer | `purchases_per_monthly_buyer` | number |
| Monetization | Daily average revenue per purchase | `purchase_value_daily` | USD |
| Monetization | Monthly average revenue per purchase | `purchase_value` | USD |

Audience growth rate, User loss change, DAU growth rate and MAU growth rate
showed no peer figures on 2026-11-29 and have no row. Android also shows exact-day PostHog retention
against the published mobile reference. The industry panel names the source for
each row. Rolling Android monthly measures require 28 dates since launch and
matching player and purchase snapshots. A rate uses only dates with both inputs.

| Key | Worked out as |
|---|---|
| `playtime` | PostHog session seconds ÷ active player-days. The detail also shows the mean of daily means. |
| `playtime_per_device`, `returning_dau`, `user_loss` | Play Console's own figures when available. Device counts cannot establish a rate of user loss. |
| `arpdau`, `purchases_per_dau`, `daily_buyer_ratio` | RevenueCat's revenue, purchases or buyer-days ÷ PostHog's player-days |
| `purchases_per_daily_buyer`, `purchase_value_daily` | RevenueCat's purchases ÷ buyer-days, or revenue ÷ purchases |
| `purchase_value` | RevenueCat's revenue ÷ purchases over 28 days |
| `arpmau`, `purchases_per_mau`, `buyer_ratio` | RevenueCat's revenue, purchases or different buyers in the last 28 days ÷ PostHog's different players in them (`posthog.players`) |
| `purchases_per_monthly_buyer` | Purchases in the last 28 days ÷ different buyers in them |

The daily rows are over the days PostHog counted players. Buyer-days are
RevenueCat's daily `buyers` rows.

| KPI | Rule |
|---|---|
| Revenue | The sum of RevenueCat's revenue. Proceeds and transactions sit under it. |
| Installs | App Store first-time downloads plus Google Play installs. Before those arrive: RevenueCat new customers (every install makes one), then PostHog new users. The card names its source. |
| DAU | Mean of observed closed days. Prefer filtered PostHog. RevenueCat last-seen counts are a lower bound. Suppress changes across partial or mixed-source windows. Portfolio activity sums by date before averaging. |
| D1 / D7 retention | Of the players who first played N days before each day in the range, the share who played again on day N. |
| Unclean exit / crash rate | Unclean exits over sessions (PostHog). Crash rate: App Store crashes over sessions, or Google Play's user-perceived crash rate. |
| Conversion rate | Everyone who has bought over everyone who has played, all time, from RevenueCat's live count: a purchase counts the moment it is made, however new the player. Without that count, the players whose seventh day fell in the range and the share of them who bought within their first 7 days. |

The sync stores each figure as a row in `metrics_daily` (`game_slug`,
`platform`, `date`, `source`, `metric_key`, `metric_value`), so a rerun
overwrites and never doubles. `sync_runs` keeps what each pull did, and the
Source sync health badges show the exact time of the last successful pull.

## Security

- The username and password are checked on the server, the password against
  a PBKDF2-SHA256 hash. The session cookie is signed (HMAC-SHA256) and set `HttpOnly; Secure;
  SameSite=Lax` with the `__Host-` prefix.
- The page holds no key. It only calls `/api`, and the Functions read the
  central database with the service role key.
- Every table has row level security on with no policies, so the anon key
  reads nothing.
- Keys live in Cloudflare Pages secrets and GitHub Actions secrets. `.env`,
  `.dev.vars`, `*.p8`, and service account files are ignored by git.
- On Cloudflare's free plan, a Function gets about 10 ms of CPU. If sign-in
  fails with error 1102, make the hash again with fewer rounds:
  `bun run set-login --iterations 50000`.
