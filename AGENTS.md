# AGENTS.md

Rules for coding agents (and people) changing the moncycle.app web app: what the code alone does not tell. The README says how to run it.
The API (MCA-backend-and-API) has its own AGENT.md; its OpenAPI file is the contract and this repository keeps no copy of it. How the
sync works across the server and the apps: `../MCA-backend-and-API/docs/sync.md`.

## Contract, language, wording

- Every call is built with `moncycle_config.api_url(path)`, and every path is a path of the contract.
- A request carries no cache-buster: the API refuses an unknown query parameter.
- Text a person reads comes from the catalogs of `src/i18n/` (English, the default, and French). Code and comments are in English.
- The app is a **wellbeing** application: no "health" wording, no identity.
- No jQuery and no new dependency.

## Security

- **CSP `script-src 'self'`:** no inline script and no inline handler anywhere. The app is one module entry, `js/main.js`.
- **Nothing a person can store goes into the page as HTML.** Use `textContent`, `.value` or text nodes, never `innerHTML` or
  `insertAdjacentHTML` with data. `router.js` puts only the app's own markup in with `innerHTML`.
- **Terms of service:** they come from another site and are never read by the page. They open in a sandboxed iframe (no
  `allow-scripts`, `referrerpolicy="no-referrer"`), and the CSP's `frame-src` names their origin.
- **News file (`js/services/news.js`):** fetched with no cookie and no referrer. Its type, size, shape and https link are checked, and
  it is drawn with `textContent` only. On any problem there is no item, and the details go to the console.
- **Forms carry the data; the script only submits it.** Every value sent to the API lives in a `<form>` (a hidden input for what the
  person need not see). The script catches `submit`, reads the form, sends, and shows the answer. Bring older code to this shape when a
  task touches it.
  - The one exception is the queue of `store.js`: it is sent from storage, because the queue must survive a reload. What enters the
    queue still comes from a form's `submit`.
- **Public device** ("This is not my device" on the sign-in):
  - The token is asked with `expiresInMinutes: 120` (`device.limit_minutes`, the one constant, `device.limit_ms / 60000`) and `tokenDelivery: "body"`,
    and sent as `Authorization: Bearer`. The server enforces the lifetime; `device.watch()` and the `DELETE /token` of `main.js` end the session on time
    on this side, and a 401 before the deadline empties storage through `clear_storage()` all the same.
  - `device.keep` (the session marker and the token) is sessionStorage there; `device.storage` (the copy) is memory.
  - Code reads and writes those two, never `localStorage` directly. The session ends two hours after sign-in.
- **Where the API is and how the token travels are two questions** (`config.js`): `remote` (another origin) and `delivery` (`cookie` or `body`).
  - The API of this origin: always `cookie`. The token is in no answer the script reads, and the calls use `credentials: "same-origin"`.
  - Another origin: `body` (the token kept outside the `data_*` copy, sent as `Bearer`, `credentials: "omit"`), unless `config.json` declares
    `tokenDelivery: "cookie"` (`credentials: "include"`). Never guess it from host names.
  - A public device is always `body`. The token is read from the answer only when the sign-in asked for `body`.
  - A token made in the settings (custom tokens) is always `body`: the person copies it.

## The local copy and the sync (`js/model/store.js`)

The rules are in `sync.md`; a change of the loop, triggers, queue, merge or conflicts updates that doc in the same change. What must
not move:

- **Stored keys** (localStorage, the API's own JSON):
  - `data_day_YYYY-MM-DD`, `data_account`, `data_account_etag`, `data_descriptions`, `data_cycles`
  - the queues: `data_pending`, `data_pending_descriptions`, `data_pending_cycles`
  - the conflicts: `data_conflicts`, `data_cycle_conflicts`
  - `data_revisions`, `data_stale`, `data_last_sync`, `data_version`, `data_full_pull`
  - outside the copy: `auth`, the token, `actu_hidden` (the news dismissed), `important_info_dismissed`
- **Bump `moncycle_store.schema` when what is stored changes shape.**
  - A copy of another schema is dropped, its queues and conflicts with it. In production a bump loses the unsent changes of the
    people who have some: keep an older queue that can still be sent, or ask first.
  - A new `appVersion` of `server_info` drops the copy and reloads the page; the queues and the conflicts stay.
- **401 `unauthorized` ends the session:** all of storage is emptied through `moncycle_store.clear_storage()`, the one place that does it.
- **Revisions:**
  - Each day and each cycle keeps the `revision` the server gave it.
  - A queued change keeps the `base` it was built on (the revision when the day form opened, else the copy's) and is sent with
    `If-Match`. A day written again before it is sent keeps its first base.
  - An entry from before revisions (schema 9, no `base`) is sent without `If-Match`.
- **412 `revision_mismatch` is never a refusal, and the app never picks a side for the person.**
  - The change goes to the conflicts, and the copy keeps the person's version.
  - The one automatic case: both sides hold the same thing once stored (`same_day`, `same_cycle`). The server's is then taken.
  - `keep_mine` sends again over the server's revision; another 412 is a conflict again, never an automatic retry.
- **A `304` of `timeline_sync` repairs nothing:** it says the server did not change, not that the copy matches it. Whatever drops or
  undoes a local change calls `need_full_pull()` (`data_full_pull`: the next pull omits `since`); `last_sync` is not nulled for that,
  a copy without a cursor is wiped at boot.
- **Cycles are objects of their own.**
  - The `cycles` of `timeline_sync` replace the copy's, except what this device changed and has not sent, or has to check.
  - Cycle changes are sent before days.
  - A day that ends a cycle with a comment waits for the cycle's release (`POST /cycle/{id} {comment: ""}`).
  - Refusals (`cycle_exists`, `cycle_finished`, `not_found`, `stale_write`) drop the change, read the cycles again and emit
    `cycle_failed`.
- **Labels:** `freeOther` only carries names of existing labels of type `undefined`. A new label is a `sensation` or an `observation`.
- **Out of the API's range** (`compat.js` with `version.json`): nothing is sent, and the queue and the copy stay.
- **No text and no drawing in `store.js`:** the screens listen to its events.

## What a person sees

- **Each cycle is shown in its own type**, its cycle's else the account's: `moncycle_store.type_at(date)`. A cycle's type is changed in
  the settings only.
- **A cycle's first day** moves only within `start_bounds`: after the previous cycle's first day and before the next one's (both
  excluded), and today at most for the latest.
- **Account settings:**
  - `settings` of `GET /account` (`{value, isSet, default}`) are read with `moncycle_store.setting(name)`.
  - `customSettings` (third-party apps) are never read and never sent.
- **Dates and temperatures:** every date and temperature is written and read by `js/model/format.js`, following `dateOrder` and
  `temperatureUnit`. The API and the copy carry ISO dates and **Celsius**.
- **FertilityCare note (`js/model/fc_notation.js`):** one typed text maps to six fields of the API, and the text never reaches the API.
  - `0` is a code: never test a field for truthiness.
  - B only beside a discharge, else `codifiedBleedingBrown`.
  - L at the start is the light flow; elsewhere it is the lubricative letter.
  - A note that fails `fc_note_regex` is not sent.
- **One palette:**
  - Every colour is a variable of `css/theme.css` (light and dark), nowhere else: not in another stylesheet, not in the script (read
    a variable, or set one the CSS mixes, like `--heat`).
  - `common.css` holds what the screens share, `public.css` the signed-out screens, and a screen's CSS only its own.
  - Buttons: the default, `.primary` (a form's action), `.red` (delete, leave), `.nav_button`, `.link_button`.
- **Temperature chart (Chart.js):**
  - Colours are read from `theme.css` when a chart is made.
  - What the drawings read lives on the chart object, never in `chart.options` (Chart.js wraps its options in proxies).
- **"Important information" box:** `importantMessages` of `server_info`, drawn with `textContent`. Only the timeline lets it be
  dismissed (by the text's hash, so a changed text shows again).

## The thermal average line (`js/model/thermal_average.js`)

An optional, indicative reading aid on each cycle's temperature chart. It carries no meaning about fertility or the cycle, and no text
may suggest one. The rule is the contract's; the backend PDF and the iOS app compute the same value, and `test/thermal_average.test.mjs`
holds the shared vectors.

- **m** is the mean of 3 consecutive days with a temperature:
  - with no peak, the last 3 days of the last run;
  - with a peak P (the earliest), the days P-3, P-2 and P-1.
  - Fewer than 3 days, a gap, or a day without a temperature gives `null`. Nothing is borrowed from an older run, and days are
    calendar dates, never steps of 24 h.
- **H = m + 0.3 °C.** In Fahrenheit, H is converted (0.3 is a delta: 0.54 °F) and **rounded as the unit is shown**: 2 decimals in °C,
  1 in °F, half up (`round_shown`).
  - The line, its label, the aria text and the axis maximum all use this rounded H. m is never drawn.
- **Data:** it is computed at every draw from the points of the curve (the days of the cycle; none on a "not observed" day). Nothing is
  stored or sent.
- **Setting:** it is shown with the account's setting `thermalAverage` (default off, synced). Its box is shown only with
  `temperatureTracking` and when the server sends that setting.

## Build

Dev serves `src/`, production `dist/` (`npm run build`). A module only needs to be imported. A file the app fetches by its name at run
time (markup, JSON, image) must be copied by `scripts/build.mjs`.
