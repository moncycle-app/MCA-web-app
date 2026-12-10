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

import { restart } from "../../js/core/router.js";
import { moncycle_config } from "../../js/core/config.js";
import { send } from "../../js/core/api.js";
import { say } from "../../js/core/dom.js";
import { moncycle_store } from "../../js/model/store.js";
import * as dates from "../../js/model/dates.js";
import { date_compact } from "../../js/model/format.js";
import { t, t_map, clock } from "../../js/core/i18n.js";

// The API takes and gives JSON: this is the one place a request is made. `body` is sent as JSON when there is one. Resolves with the parsed
// answer. A session that is over (401 `unauthorized`), whichever request it was, goes back to the sign-in page. (A 401 with another code is
// a wrong password or code on a form: the session goes on.)
export function settings_api(method, url, body) {
	return send(method, url, {body: body}).then(function (answer) {
		return answer.json;
	}, function (failure) {
		if (((failure.responseJSON || {}).error || {}).code == "unauthorized") settings_leave_if_signed_out(failure);
		throw failure;
	});
}

// A session that is over (401) goes back to the sign-in page. Only for what the page loads by itself: a 401 `invalid_password` on a form
// is a wrong password, not the end of the session.
function settings_leave_if_signed_out(failure) {
	if (failure.status == 401) {
		moncycle_store.clear_storage();
		restart("/auth");
	}
}

// What went wrong, in the language of the interface, for any failed request: the page's own words for the error (`own_map`, keyed like moncycle_store.error_pick),
// then the common ones, then no answer at all, then a server that did not speak the API's JSON, and at last the server's own message (English)
// with every problem of a validation_failed. Never empty, and without a final full stop: the caller adds its own punctuation.
export function settings_error(failure, own_map = {}) {
	const known = moncycle_store.error_pick(failure, own_map) || moncycle_store.error_pick(failure, t_map("settings.common_errors"));
	if (known) return known.replace(/\.$/, "");
	if (failure.status === 0) return t("settings.error_network");
	if (!(failure.responseJSON || {}).error) return t("settings.error_server", {status: failure.status});
	return moncycle_store.error_text(failure).replace(/\.$/, "");
}

// The same for what a refusal of POST /api/v3/account says.
export function settings_account_error(failure) {
	return settings_error(failure, t_map("settings.account_errors"));
}

// The line of a form.
export function settings_form_say(form, kind, message) {
	say([...form.querySelectorAll(".form_msg")].pop(), kind, message);
}

// Something changed on the server that the local copy (js/store.js) shows: the copy is brought up to date once the changes stop coming
// (a name typed letter by letter is one change per letter).
let settings_sync_timer = null;
export function settings_sync_later() {
	clearTimeout(settings_sync_timer);
	settings_sync_timer = setTimeout(function () { moncycle_store.sync().catch(function () { }); }, 1500);
}

// 2026-09-20 in the user's own time zone (toISOString would be UTC: the day before, late in the evening)
export function settings_today() {
	return dates.str(new Date());
}

// a date of the API (2026-09-20) as the compact date of the account
export function settings_local_date(ymd) {
	return date_compact(dates.parse(ymd), false);
}

// a moment of the API (RFC 3339) in the user's own time zone: the compact date, then the time
export function settings_local_time(iso) {
	if (!iso) return "";
	const moment = new Date(iso);
	return isNaN(moment) ? "" : date_compact(moment, false) + " " + clock(moment);
}

// A form that changes the account with the password asked again (an address, the password): POST /api/v3/account, its answer under the
// button. `build_payload(form)` reads the form when it is submitted; `on_done(ret)` says what went well; the server's refusal is said
// here. `check(form)` (optional) answers a text when the form must not be sent at all.
export function settings_confirmed_change(form, build_payload, on_done, check) {
	form.addEventListener("submit", function (event) {
		event.preventDefault();
		const button = form.querySelector("button[type=submit]");
		settings_form_say(form, "", "");
		const problem = check ? check(form) : "";
		if (problem) return settings_form_say(form, "error", problem);
		button.disabled = true;
		settings_api("POST", moncycle_config.api_url("/account"), build_payload(form)).then(function (ret) {
			on_done(ret);
		}, function (failure) {
			console.error(failure);
			settings_form_say(form, "error", settings_account_error(failure));
		}).finally(function () {
			button.disabled = false;
		});
	});
}

// The account of the screen, read once and kept up to date by what the panels save. One object, so that every module sees the same.
// `signal` is the screen's: what is listened to outside the screen's own markup ends with it.
export const settings_state = {account: {}, limits: {}, signal: undefined};
