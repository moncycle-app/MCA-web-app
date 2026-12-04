/* moncycle.app
**
** Copyright (C) 2021-2026 Tech 4 Fertility, aka. T4F (https://tech4fertility.org)
** SPDX-License-Identifier: AGPL-3.0-or-later
**
** This program is free software: you can redistribute it and/or modify it under
** the terms of the GNU Affero General Public License as published by the Free
** Software Foundation, either version 3 of the License, or (at your option) any
** later version. It is distributed WITHOUT ANY WARRANTY; see the licence for details.
**
** https://www.moncycle.app
** https://github.com/moncycle-app/backend-api-web-app
*/

/* The start of the app: the address of the API (config.json), the catalog, the local copy when someone is signed in, then the router. */
import { moncycle_config } from "./core/config.js";
import { ready as i18n_ready, resolve_language, set_language, requested_language } from "./core/i18n.js";
import { set_session_end_handler } from "./core/api.js";
import { moncycle_store } from "./model/store.js";
import { device } from "./core/device.js";
import { send } from "./core/api.js";
import { start, refresh, has_session } from "./core/router.js";

await Promise.all([moncycle_config.ready, i18n_ready]);
set_session_end_handler(() => moncycle_store.expire_session());
// A development build kept the thermal average choice on the device (`thermal_average`); it is the account's `thermalAverage` now. The old key
// is removed, its value is not carried over (that build never shipped). Harmless to run again; can go in a later version.
try { device.storage.removeItem("thermal_average"); } catch (e) { }
// A public device: the session ends two hours after the sign-in. The token is asked to end on the server too (the API cannot make
// one shorter than a day, so this call is what ends it early; it is lost if the tab was closed before).
device.watch(async () => {
	try { await send("DELETE", moncycle_config.api_url("/token"), {timeout: 5000}); } catch (e) { }
	moncycle_store.expire_session();
});
// the local copy is made once and lives across the screens; the first sync is at the start, and only for a session
if (has_session()) {
	moncycle_store.init();
	moncycle_store.sync().catch(() => { });
}

// The language of the interface: the account's once there is one (the local copy has it from the last visit, a sync can change it), else the
// browser's, else EN. English and French have a catalog: a language of the account with none (ES...) is read in the browser's. The screen on
// view is drawn again when the language changes after it was drawn (the first sign-in on a browser: the account arrives with the sync).
async function follow_language() {
	const wanted = resolve_language({account: (moncycle_store.account || {}).language, navigator_languages: navigator.languages}).toLowerCase();
	if (wanted === requested_language()) return;
	await set_language(wanted);
	await refresh();
}
await follow_language();
moncycle_store.on("changed", (change) => { if (change.account) follow_language(); });
await start();
