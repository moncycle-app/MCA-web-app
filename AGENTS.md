# AGENTS.md

Working notes for coding agents (and for people) changing the moncycle.app web app. The README says how to run it; the API it talks to
(MCA-backend-and-API) has its own AGENT.md, and its OpenAPI file is the contract: this repository keeps no copy. The calls of the app
are built with `moncycle_config.api_url(path)` from `src/config.json`; every path must be a path of that contract. Text a user reads
comes from the catalogs of `src/i18n/` (English, the default, and French), code and comments are English. The app is a **wellbeing** application: no "health" wording, no identity.

## No jQuery

jQuery has been removed from the project (no dependency, no `<script>`, no `src/vendor/jquery.min.js`). Do not add it back. Use plain JS:
`document.querySelector`, `addEventListener`, `classList`, `hidden`, `textContent`, `append()`, `fetch` (through `moncycle_config.fetch`),
`Array.prototype.map`. The rules below still hold: user text goes in through `textContent` or text nodes, never as HTML.

## The web client

`src/js/`. The Content-Security-Policy is `script-src 'self'`:

- **No inline script and no inline handler anywhere.** The app is one module entry (`js/main.js`, `<script type="module">`) that imports each screen (`screens/*/`).
- **Nothing a user can store goes into the page as HTML.** Names, comments and labels go through `textContent`, `.value` or text nodes
  (`settings_say()` for a server message). `innerHTML` and `insertAdjacentHTML` read a `<` or an entity as HTML, so a text
  is `textContent` or `document.createTextNode()`. The terms of service (`TERMS_OF_SERVICE_URL`, `termsOfServiceUrl`) come from outside and are never read by
  the page: a sandboxed iframe (`sandbox` without `allow-scripts`, `referrerpolicy="no-referrer"`), and the CSP's `frame-src` names its
  origin. The news banner is a JSON file (`NEWS_URL`, the `newsUrl` of `GET /api/v3/server_info`): `js/news.js` (`moncycle_news.load`) fetches it
  (no cookie, no referrer), checks type, size, shape and the https link, and gives the item of the interface's language (the French one when the file has none), drawn with `textContent` only, by the
  timeline's banner and the settings' "Tech 4 Fertility actualités" panel; on any problem there is no item and the details go to the console. "OK merci" hides the article (its link) it was clicked on.
- **Forms carry the data, the script only submits it.** Every value sent to the remote API lives in an HTML `<form>` of the page: a
  visible field for what the user fills in, a hidden one (`<input type="hidden">`) for what the user need not know. The script catches
  the form's `submit` event (`preventDefault()`), reads the form, builds the JSON body, calls the API and shows the answer; it holds
  no value of its own that goes into the request. Where a page or function does not follow this yet (a body put together in the
  script, a click handler on a button that sends), bring it to this shape in the same change whenever the task touches that area, and
  do not copy the old pattern into new code. **One exception: the queue of `store.js`** (`data_pending`, `data_pending_descriptions`)
  is sent from localStorage, because localStorage survives a reload of the page and the form does not. What enters the queue still
  comes from a form's `submit`.
- **`store.js` is the local copy** (localStorage, in the API's own JSON): `data_day_YYYY-MM-DD`, `data_account` (the account of
  `GET /api/v3/account` plus the lists of cycles and pauses of the sync plus `newsUrl` of `server_info`), `data_account_etag`,
  `data_descriptions`, `data_cycles` (the cycles, below), `data_pending` (the queue of unsent days), `data_pending_descriptions` (descriptions made here that the server
  has not created), `data_pending_cycles` (unsent changes of cycles), `data_conflicts` (the days to check, below), `data_cycle_conflicts` (the cycles to check),
  `data_revisions` (the revision of a cleared day, which the copy does not keep), `data_last_sync`, `data_version`. It runs the sync (`GET /api/v3/server_info` once for the version, `GET /api/v3/account`
  with its ETag, then `GET /api/v3/timeline_sync?since=`, one answer, not paged), the queue and its retries, and the end of the session
  (a 401 `unauthorized` empties all of localStorage through `moncycle_store.clear_storage()`, the one place that empties it; the
  sign-in, sign-up and settings pages call it too).
  - **Revisions.** Every day of the copy keeps the `revision` the server gave it (`timeline_sync`, `GET /day/{date}`, the answer of a
    `POST`, the `ETag` of the `204` of a `DELETE`; `0` for a date with no row). A queued change (`data_pending`) holds the `base` it was
    built on: the revision of the day when the day form opened on it (`begin_edit` / `end_edit`), else the copy's when the change was
    queued; a day written again before it is sent keeps its first base, and a write answered meanwhile moves the base of the newer one.
    It is sent as `If-Match: "<base>"` on `POST` and `DELETE /day/{date}`. The answer of a write replaces the day in the copy (the stored
    form: cleaned texts, lower-cased labels, new revision). The days are sent a few at a time (`flush_concurrency`), the descriptions first.
  - **412 `revision_mismatch`: never a refusal, never a side picked for the user.** The day leaves the queue for `data_conflicts`
    (`{date, local: the change, server: details.current}`) and the copy keeps the user's version; the rest of the queue goes on. The one
    automatic case: the two days hold the same thing once stored (`same_day` of `js/model/day.js`, texts through `js/model/text.js`,
    the twin of the server's cleaning; label lists as sets): the server's day is taken. A sync that brings a day to check updates its
    server side only; a change made on such a day replaces its local side, unsent. `keep_mine(dates)` queues the change again with
    `base` = the server's revision (another 412 updates the conflict: no automatic retry), `keep_server(dates)` drops it and takes the
    server's day. The timeline links to `screens/conflicts/` ("N days to check"), which groups the days (cycle, else month), draws only
    the open group a page at a time, and asks one confirmation for a choice on many days.
  - **Cycles are objects of their own** (`Cycle` of the API: id, `startDate`, `comment` (the "note" of the cycle; a cycle has no title), a type `method` / `temperatureTracking`,
    `finished`, `revision`). `cycles` of `timeline_sync` comes whole and replaces the copy's (`merge_cycles`), but for what this device changed
    and has not sent, or has to check; the account's `allCyclesFirstDay` is their `startDate`. The local twin of the server (`recompute_cycles`,
    `place_days`) places the days in these cycles; a day written with `cycleFirstDay` makes or unmakes its cycle in the copy (`days_to_cycles`:
    a local id until the sync gives the server's). A change of a cycle (`queue_cycle_create`, `queue_cycle_update`, `queue_cycle_delete`) is
    queued like a day, one per cycle, sent before the days with `If-Match` = its base (a create has none; its answer's id replaces the local
    one), and marks its first day(s) in the days of the copy and of the queue (`cycles_to_days`), so that a day sent later carries
    `cycleFirstDay` as the cycles are. A 412 is a cycle to check (`same_cycle`: texts in their stored form, `revision`, the clocks and `finished`
    set aside; `keep_mine_cycles` sends what differs over the server's revision, `keep_server_cycles`); `cycle_exists`, `cycle_finished`,
    `not_found` and `stale_write` drop the change, read the cycles again and emit `cycle_failed`, which the timeline explains
    (`screens/timeline/cycle_actions.js`). A write of a day that deletes its cycle ("new cycle" unticked, the day cleared) is asked first
    (`confirm`); when the copy knows a comment, `release_cycle` queues a **release** (`POST /cycle/{id}` `{comment: ""}`, which moves no day
    revision) sent before the day, whose write then deletes the cycle; the day waits while its release has not gone. A 409
    `cycle_has_content` (a comment written elsewhere meanwhile) is dropped and said, the notice opens the cycle's options.
    **The options of a cycle** (its heading, or its "⋯"): first how much of it is filled in, a card (`cycle_stats.js`: no other figure; the figure, a meter that repeats it, the longest run or the current one),
    beside the days left to fill in of a finished cycle a link marks them all "not observed" (`queue_not_observed`: each day kept as it is), once a question has listed their dates, a line per run of days in a row (`not_observed_question`);
    then its exports on one line (their title, one segmented control, the anonymous option beside it); then, at the foot, its actions, a toolbar of
    quiet text buttons (`cycle_actions.js`, forms filled when the options open): its note, its first day moved within `start_bounds` (`js/model/cycles.js`:
    after the first day of the cycle before, before the next one's, both excluded, today at most for the latest; the first
    cycle has no lower bound; the field's `min`/`max`, a hint, `setCustomValidity` on a typed date, checked again on submit and by `queue_cycle_update`, `{out_of_bounds}`), its deletion apart at the end (only the cycle goes: the question says where its days go). **The note** shows under the
    heading (a `textarea` that reads as text, `form.cycle_note`): a focus edits it, leaving it saves it, Escape gives it back; the timeline
    is not drawn again while it is edited (`note_editing`), and a sync updates it in place (`refresh_cycle_notes`, the comment is not part of
    `structure_of`). **The heading** says "de Nj" when every day is filled in, "– Nj à renseigner" otherwise (the number in `--yellow`), and "à auj."
    for the cycle under way; it is drawn again when a day of the cycle changes (`refresh_cycle_heading`). The type of a cycle is changed in
    the settings only (the current cycle follows the account's).
    **Each cycle is shown in its own type** (`moncycle_store.type_at(date)`: its cycle's, else the account's): the parts `pas_*` of the
    markup are hidden cycle by cycle (`hide_method_parts`), the day form shows the parts of the day's cycle (`show_form_parts`). After
    `POST /account`, `meta.currentCycleUpdated` is read again (`reload_cycle`).
  - An entry queued before revisions (schema 9: no `base`) is sent without `If-Match`; a day it writes refused as late (409
    `stale_write`) is dropped from the queue and downloaded again, like any refusal (a 400 on `freeOther` too). With `If-Match` there is no 409.
  - Labels: `freeOther` only ever carries names of existing labels of type `undefined` (`to_day_fields`, the copy's days); a new label is
    a `sensation` or an `observation` (`queue_description` refuses anything else), and a rename of an `undefined` label sends no type.
  - A description made in the day form is shown at once from `moncycle_store.all_descriptions()` (the server's list plus the unsent
    ones, which have no id); a chip stands for a description by its **name**, which is what a day carries it by.
  - It holds no text and draws nothing: `screens/timeline/timeline.js` (the timeline) listens to its events (`changed`, `status`, `sent`, `failed`, `conflicts`, `cycle_failed`).
    `settings.js` only loads it, so that a 401 ends the session there too, and asks for a sync after a change.
  - Bump `moncycle_store.schema` when what is stored changes shape: copies of another schema are dropped (the queues and the
    conflicts are kept when the older shape can still be sent: schemas 8 to 11 today; the title of a cycle of schema 11 is dropped). An update of the app
    (`moncycle_store.schema`, or the `appVersion` of `server_info`, changes) drops the copy and reloads the page. Neither a build nor a
    commit is in `server_info`: a server update that keeps `APP_VERSION` does not reach a page that is open.
  - Exports are fetched and saved as a blob (`moncycle_store.download()`): the API answers its errors in JSON.
- **Styles: one look, one palette.** Every colour is a variable of `css/theme.css` (light and dark) and appears nowhere else, not
  in another stylesheet, not in the script (read a variable, or set one the CSS mixes, like `--heat`). `css/common.css` holds what
  the screens share (header, buttons, fields, cards, choice cards, messages); `css/public.css` the layout of the screens of someone
  not signed in (`.public_screen`, set by the router); a screen's own CSS only what is its own. The timeline and the day form set the
  look. Buttons: the default (grey), `.primary` or a submit input (the action of a form), `.red` (delete, leave), `.nav_button`
  (the header), `.link_button`.
- **The FertilityCare note is one typed text and six fields of the API** (`js/model/fc_notation.js`): `fc_score_to_codified` reads the text, `fc_score_from_api` writes it, and the
  text never reaches the API. `0` is a code: never test a field for truthiness. The notation has one B (brown): a letter only beside a discharge (`6BC`), else `codifiedBleedingBrown`. It has two L: at the start the light flow, elsewhere the lubricative letter, alone with a leading space (` L`). The boxes of the day form go through the same functions (`fc_note_from_boxes`, `fc_boxes_from_note`). A note that fails `fc_note_regex` is not sent: the form's hidden `fc_saved_note` is.
- **What a person reads follows the account's settings.** `GET /account` gives `settings` (each `{value, isSet, default}`) and `customSettings`
  (third-party apps: never read, never sent). `moncycle_store.setting(name)` is the value; `set_setting(name, value)` changes the copy at once
  (`null`: back to the default) and `restore_setting` undoes it when the server refuses; `account_saved(data)` takes the answer of a `POST /account`.
  `js/model/format.js` writes and reads **every date** (`format_date`, `parse_date`, `date_row`, `date_long`: the compact and the long date, in the account's
  `dateOrder`) and **every temperature** (`format_temperature`, `parse_temperature`: `temperatureUnit` C or F). Display only: the API and the copy carry ISO
  dates and **Celsius** (`day_to_api` takes the unit the form was typed in and sends Celsius). `dayBackgroundColor: false` puts `no_day_color` on `<html>`.
  The optional settings of the settings screen are forms of `form.setting_form` (`panels/affichage.js`), one key each, a reset sends `null`.
- **The thermal average line** (`js/model/thermal_average.js`, drawn by `screens/timeline/chart_view.js`): an optional reference line on the temperature chart of each cycle,
  a mathematical, indicative reading aid. It carries no meaning about fertility or the cycle and no text may suggest one. The rule is the contract's ("The thermal average line" of the
  OpenAPI file; the PDF of an export and the iOS app compute the same H, and the three test the same vectors, `test/thermal_average.test.mjs`). `thermal_average(days, peaks)` (Celsius, pure, no DOM)
  is the mean m of 3 consecutive days with a temperature: the last 3 of the last run when there is no peak, the days P-3, P-2, P-1 of the earliest peak P otherwise; fewer than 3, a gap or a day
  without temperature: `null` (nothing borrowed from an older run; calendar dates, never steps of 24 h). `thermal_line(m, unit)` is H = m + 0.3 °C, in Fahrenheit that H converted
  (0.3 is a delta: 0.54 °F, `offset_in`, never +32), **rounded as the unit is shown** (2 decimals in °C, 1 in °F, a half up: `round_shown`, not `to_unit`, whose `Math.round(x * 10) / 10`
  gives 98.1 for 98.15). The line, its label, the aria text and the axis maximum all use this rounded H. m is never drawn or labelled.
  Nothing is stored, queued or sent: it is computed at every draw from `state.graph_days` (ISO date -> Celsius, peak, day of the cycle, stamp; `state.graph_data`, the curve, is keyed by ISO date too and holds the account's unit, which is the unit of the y axis, of the line and of the tooltip). Both are filled
  by `graph_preparation_data` from the same value, so the average is made of exactly the points of the curve: only the days of the cycle as `cycle_span` gives it (a pause ends it), and no
  temperature on a day marked "not observed" (`charted_temperature`). It is a second dataset flagged `thermal` (dashed, `--thermal` of `css/theme.css`), outside tooltip and legend, its label
  drawn by a small inline plugin; the axis (`thermal_axis_max`) is raised, by one offset of the unit, only when the line is above the highest temperature. The choice is **the account's optional setting `thermalAverage`**
  (default `false`, synced across the person's devices): `moncycle_store.setting("thermalAverage")`, read at every draw, and part of `structure_of`, so a change (here or by a sync) draws
  the cycles again. Its box is a `form.setting_form` like the others, shown only with `temperatureTracking` **and** when the server sends `settings.thermalAverage` (an older server, or
  one of the person's own, has none: no box, no key sent, the line off).
- **The look of the temperature chart** (`screens/timeline/chart_style.js`; `chart_view.js` holds the data). Colours are read from `css/theme.css` when a chart is made
  (`palette()`, set on the chart by a `beforeInit` plugin: Chart.js draws once inside its constructor) and only mixed in the script (`mix`, `with_alpha`). Each point takes the colour of
  its day (`CURVE_COLOURS` of chart_style.js: `"stamp"`, the stamp's `--red` `--green` `--yellow`, the white one edged `--white-edge`, none `--neutral`; or `"heat"`, the
  temperature's, as the timeline's pills through `heat()` of `js/model/temperature.js`), and the curve between two points goes from one colour to the other (`segment`, a
  gradient per piece; a segment's context has no chart, a `holder` gets it in `beforeInit`); monotone (no bump beyond a reading), rounded joins. The x axis counts the days of the cycle (`day_number`); a tap near a day (interaction `index`)
  shows its day number, date, temperature in the account's unit, stamp and peak (`tooltip`, `timeline.chart_*` keys); a second tap on that day, a tap outside
  the chart or Escape closes it (`tap_plugin`, `close_tooltip`, one document listener). The peak day, always drawn: a soft band and a thin line in
  `--temp-hot`, a badge above the plot (`layout_padding` leaves the room): the app's peak emoji (`timeline.peak_mucus`: emojis are part of the app's identity) on a disc of `--bg` ringed in `--temp-hot`, centred from the glyph's own bounds (`centred_text_origin`, `measureText`), not the font's line box; and its point larger, ringed in `--temp-hot`. A point's edge is its fill: a ring of the page's colour cut the curve beside each point and vanished on a dark page.
  The thermal label is a rounded pill at the first place that covers no point (`pill_place`). What the drawings read (`chart.palette`, `chart.days`, `chart.peak_line`) is on the
  chart object, never in `chart.options`: Chart.js wraps its options in proxies that resolve every key (an array breaks them) and cannot be assigned into themselves.
- **Public device** (`js/core/device.js`, the "This is not my device" box of the sign-in): the token is asked with `expiresInDays: 1` (the API's least), no cookie, and
  sent as `Authorization: Bearer` (`moncycle_config.bearer()`). The session marker and token live in `device.keep` (sessionStorage there), the local copy and the view
  choices in `device.storage` (memory there). Code reads and writes those two, never `localStorage` directly. `device.watch` ends the session two hours after the sign-in.
- **Dev serves `src/`, production `dist/`** (`npm run build`, `scripts/build.mjs`: bundled, minified, hashed names). A new module needs no
  registration as long as it is imported (a static or a dynamic `import`); a file the app fetches by its name at run time (markup, JSON, image)
  must be copied by `build.mjs`, whose checks fail on a missing one only when a page names it.
- **The "Important information" box** (`js/core/important_info.js`): the operator's message (maintenance, update, incident; not the Tech 4 Fertility news) is `importantMessages` of `GET /api/v3/server_info`,
  a text per language, the language of the interface, else English, else no box. The router adds it to every screen, drawn with `textContent`. Only the timeline lets it be dismissed: the hash of the text goes in `device.keep`
  (`important_info_dismissed`, which `device.clear` keeps across a sign-out), so a changed text shows again. Its colour is `--notice` of `css/theme.css`.
- **A request to the API carries no cache-buster** (`cache: false` adds `_=...`, an unknown query parameter, which is refused).


- **`config.js` and `compat.js`** (added by the split): `config.js` reads `config.json` before the page's code runs (the app starts once it is read),
  builds the API addresses, and in remote mode (the API on another origin) keeps the token (`auth_token`, outside the `data_*` copy) and
  sends it as `Authorization: Bearer`. `compat.js` compares the API's `appVersion` with the range of `version.json`; out of it, `store.js`
  sends nothing and keeps the queue and the copy.
