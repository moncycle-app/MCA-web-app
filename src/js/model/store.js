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

import { restart } from "../core/router.js";
import { moncycle_config } from "../core/config.js";
import { moncycle_compat } from "../core/compat.js";
import { show_notice } from "../core/compat_notice.js";
import { t } from "../core/i18n.js";
import { send } from "../core/api.js";
import { device } from "../core/device.js";
import { blank_day, is_blank, day_from_body, day_meta, codified_fields, same_day } from "./day.js";
import { clean_label } from "./text.js";
import { fc_note_from_packed } from "./fc_notation.js";
import { day_number, cycle_of, set_member, place_days, account_setting, SETTING_DEFAULTS, starts_of, cycle_at, type_at, same_cycle, cycle_patch, stored_cycle_text, cycle_finished, CYCLE_CONTENT, start_bounds, within_start_bounds } from "./cycles.js";
import { now as date_now, str as date_str } from "./dates.js";


/* ===========================================================================
** THE LOCAL COPY OF THE ACCOUNT
**
** What a page draws comes from localStorage, and localStorage follows the server:
**
**  - it holds what the API says, in the API's own JSON (the Day, Description and Account objects of
**    api/moncycle_app_open_api.yaml), one key per thing: data_day_YYYY-MM-DD, data_descriptions,
**    data_account (GET /api/v3/account, with the lists of cycles and pauses that GET /api/v3/timeline_sync
**    brings, and the news address that GET /api/v3/server_info gives: the page draws from this one object);
**  - a change of a day is applied to the copy first, then sent. Until the server has taken it, it
**    waits in a queue (data_pending, in localStorage too, so closing the page loses nothing) and the
**    page is told whenever it could not be sent. A description made here waits the same way
**    (data_pending_descriptions) and is shown with the others meanwhile;
**  - every day of the copy keeps its `revision` (data_revisions for a cleared day, which the copy does not keep): a change
**    remembers the revision it was based on and is sent with `If-Match`. A day someone else changed meanwhile is answered
**    412: the change goes from the queue to the list of conflicts (data_conflicts), which the user settles day by day
**    (keep_mine, keep_server); the copy shows the user's version until then;
**  - the cycles are objects of their own (data_cycles: `cycles` of GET /api/v3/timeline_sync, whole, newest first, with the changes of this
**    device). A change of a cycle (POST /api/v3/cycle, POST and DELETE /api/v3/cycle/{id}) is applied to the copy and queued like a day
**    (data_pending_cycles, sent before the days, with If-Match); a cycle someone else changed meanwhile is a conflict too
**    (data_cycle_conflicts). The account's list of first days (allCyclesFirstDay) is the startDate of these cycles;
**  - GET /api/v3/timeline_sync brings what was changed elsewhere, and the cursor it gives is kept
**    (data_last_sync); GET /api/v3/account is read before it (its ETag is kept, data_account_etag: an account
**    that did not change costs a 304);
**  - on a public device (js/core/device.js) the copy is in memory only: nothing is written in the browser;
**  - when the session ends, all of localStorage goes. When the app is updated (`moncycle_store.schema` or the
**    appVersion of GET /api/v3/server_info changes), the copy goes and is downloaded again; the unsent changes stay.
**
** This file holds no text for the user and draws nothing: a page listens to the events (see on()).
** ======================================================================== */
export const moncycle_store = {

	// Bump it when what is kept in localStorage changes shape: the copy of the versions before is dropped.
	schema : 12,
	// The public demo accounts: ACCOUNT_DEMO_IDS of constants.php, change both. Whoever is on one is no one who has an
	// account yet: the sign-up and the sign-in pages do not send them back to the app.
	demo_user_ids : [2, 3],
	is_demo : function (user_id) { return moncycle_store.demo_user_ids.includes(parseInt(user_id)); },
	keys : {version : "data_version", last_sync : "data_last_sync", account : "data_account", account_etag : "data_account_etag", descriptions : "data_descriptions", pending : "data_pending", pending_descriptions : "data_pending_descriptions", stale : "data_stale", conflicts : "data_conflicts", revisions : "data_revisions", cycles : "data_cycles", pending_cycles : "data_pending_cycles", cycle_conflicts : "data_cycle_conflicts", day : "data_day_"},
	// what the versions before this one kept in localStorage, and nobody reads any more
	legacy_keys : ["description", "constante", "day_timeline", "timeline_asc", "actu_lu", "actu_hidden_until"],

	// the copy, in memory (the same as in localStorage)
	days : {},          // date -> Day: only the days that hold something, a cleared day is not kept
	descriptions : [],  // [Description]
	account : null,     // Account (GET /api/v3/account) + allCyclesFirstDay, allObservationPausedDates (GET /api/v3/timeline_sync) + newsUrl (GET /api/v3/server_info)
	account_etag : null,    // the ETag GET /api/v3/account gave for the account kept
	news_url : null,    // newsUrl of GET /api/v3/server_info
	last_sync : null,   // the syncTimestamp of the last merged answer
	pending : {},       // date -> {op: "put", body: the POST /api/v3/day/{date} body} | {op: "delete", lastWriteClientUtc}, and `base`: the
	                    // revision the change was based on, sent as If-Match (none in an entry queued by a version of the app before revisions)
	conflicts : {},     // date -> {date, local: the change as it was queued (no base), server: the Day of the 412 (details.current)}
	revisions : {},     // date -> revision of a day the server keeps empty (a cleared day is not in `days`)
	pending_descriptions : [],  // [{name, type: "observation" | "sensation", lastWriteClientUtc}]: made here, not yet created by the server
	stale : [],         // dates of days whose copy is wrong (a write of them was refused): to download again
	cycles : [],        // [Cycle] newest first: the server's, with the changes of this device (one made here has a local id until the server makes it)
	pending_cycles : [],    // [CycleChange] the writes of cycles not yet sent, in the order made, one per cycle (see types.js)
	cycle_conflicts : {},   // id -> {id, local: the cycle of this device (null: deleted here), server: the Cycle of the 412 (details.current)}

	// short-lived state
	touched : {},       // date -> true: written here since the running sync started (its answer is older)
	created : [],       // [Description] the server created since the running sync started (its answer is older)
	cycles_touched : {},    // id -> true: a cycle written here since the running sync started (its answer is older)
	local_serial : 0,   // for the local ids of the cycles made here
	edit_base : {},     // date -> the revision of the day when the day form opened on it (a sync can change the copy under the form)
	reloading : null,   // the promise of the running reload_stale
	syncing : null,     // the promise of the running sync
	flushing : null,    // the promise of the running flush
	checked_version : false,
	compat : null,      // the promise of the check of the API's generation against the range of this web app (once per page load)
	blocked : null,     // {webapp, api, range} when the API is out of that range: nothing is sent, the copy is not touched
	webapp : null,      // the promise of version.json, the web app's own
	webapp_version : null,  // what it said (null until read, or when unreadable)
	expired : false,
	storage_failed : false,
	retry_timer : null,
	retry_count : 0,
	last_pull : 0,      // when the last sync ended well (Date.now())
	error : null,       // {kind: "network" | "server" | "rejected", message, date?} of the last failure; null when none
	listeners : {},

	// the sync is not run again for a page that comes back into view within this delay (ms)
	wake_min_interval : 20000,
	// a page that stays in view syncs by itself every poll_interval_focused (ms) with the focus, else poll_interval, spread by +-poll_jitter (a fraction) so
	// that many clients do not call the server together; the pull is cheap (`timeline_sync?since=`, 304 on the account)
	poll_interval : 60000,           // the page is in view but another window has the focus
	poll_interval_focused : 15000,   // the window has the focus: the user is looking at it
	poll_jitter : 0.2,
	poll_timer : null,
	request_timeout : 30000,
	retry_delays : [5000, 15000, 60000, 300000],
	// how many writes of days are sent at once
	flush_concurrency : 3,
	// the content a Day holds, as opposed to where it stands in its cycle and when it was written
	day_meta : day_meta,
	codified_fields : codified_fields,

	/* -----------------------------------------------------------------------
	** EVENTS
	**   status  {syncing, pending, conflicts, error}   the state to show: syncing, waiting changes, days to check, the last failure
	**   changed {days, descriptions, account, cycles, source}   the copy was changed ("sync": by an answer of the
	**           server, "server": by the answer to one of our writes, "local": by a write of the user); `cycles`: the list of cycles changed
	**   sent    {date}                      the server has taken the write of that day
	**   failed  {date, message, issues, code, cycle}   the server refused a write of a day for good: the change is dropped (`cycle`: the
	**           cycle of a 409 cycle_has_content, a day that starts a cycle with a comment)
	**   cycle_failed {id, code, message, details}   the server refused a write of a cycle for good: the change is dropped, the cycles read again
	**   conflicts {count, dates, cycles}    the days and cycles to check changed (dates, cycles: the ones that changed)
	** ====================================================================== */
	// returns the function that stops listening
	on : function (name, fn) {
		(moncycle_store.listeners[name] = moncycle_store.listeners[name] || []).push(fn);
		return function () {
			const list = moncycle_store.listeners[name] || [];
			const at = list.indexOf(fn);
			if (at >= 0) list.splice(at, 1);
		};
	},
	emit : function (name, detail) {
		(moncycle_store.listeners[name] || []).forEach(function (fn) {
			try { fn(detail); }
			catch (e) { console.error(e); }
		});
	},
	emit_status : function () {
		moncycle_store.emit("status", {syncing : !!(moncycle_store.syncing || moncycle_store.flushing), pending : moncycle_store.pending_count(), conflicts : moncycle_store.conflict_count(), error : moncycle_store.error});
	},
	pending_count : function () {
		return Object.keys(moncycle_store.pending).length + moncycle_store.pending_descriptions.length + moncycle_store.pending_cycles.length;
	},
	// the days and the cycles to check
	conflict_count : function () {
		return Object.keys(moncycle_store.conflicts).length + Object.keys(moncycle_store.cycle_conflicts).length;
	},
	emit_conflicts : function (dates, cycles) {
		moncycle_store.emit("conflicts", {count : moncycle_store.conflict_count(), dates : dates || [], cycles : cycles || []});
		moncycle_store.emit_status();
	},

	/* -----------------------------------------------------------------------
	** LOCALSTORAGE
	** ====================================================================== */
	read : function (key) {
		try {
			let raw = device.storage.getItem(key);
			return raw === null ? null : JSON.parse(raw);
		}
		catch (e) { return null; }
	},
	// A write that fails (storage full, or refused) is not fatal: the page goes on with the copy in
	// memory, and the cursor is dropped so the next visit downloads everything again.
	write : function (key, value) {
		if (moncycle_store.expired) return;
		try { device.storage.setItem(key, JSON.stringify(value)); }
		catch (e) {
			console.error(e);
			moncycle_store.storage_failed = true;
			try { device.storage.removeItem(moncycle_store.keys.last_sync); } catch (e2) { }
		}
	},
	erase : function (key) {
		if (moncycle_store.expired) return;
		try { device.storage.removeItem(key); } catch (e) { }
	},
	// every key of the copy (not the other things localStorage holds: the user id, the view chosen...)
	data_keys : function () {
		let found = [];
		for (let i = 0; i < device.storage.length; i++) {
			let key = device.storage.key(i);
			if (key.startsWith("data_")) found.push(key);
		}
		return found;
	},
	// Forgets the copy. The queues of unsent changes and the conflicts stay when asked: an update of the app is no
	// reason to lose what the user did offline.
	wipe_data : function (keep_pending) {
		let queue = keep_pending ? moncycle_store.read(moncycle_store.keys.pending) : null;
		let queue_descriptions = keep_pending ? moncycle_store.read(moncycle_store.keys.pending_descriptions) : null;
		let conflicts = keep_pending ? moncycle_store.read(moncycle_store.keys.conflicts) : null;
		let queue_cycles = keep_pending ? moncycle_store.read(moncycle_store.keys.pending_cycles) : null;
		let cycle_conflicts = keep_pending ? moncycle_store.read(moncycle_store.keys.cycle_conflicts) : null;
		moncycle_store.data_keys().forEach(function (key) { device.storage.removeItem(key); });
		moncycle_store.days = {};
		moncycle_store.descriptions = [];
		moncycle_store.account = null;
		moncycle_store.account_etag = null;
		moncycle_store.news_url = null;
		moncycle_store.last_sync = null;
		moncycle_store.pending = queue || {};
		moncycle_store.pending_descriptions = queue_descriptions || [];
		moncycle_store.conflicts = conflicts || {};
		moncycle_store.revisions = {};
		moncycle_store.stale = [];
		moncycle_store.cycles = [];
		moncycle_store.pending_cycles = queue_cycles || [];
		moncycle_store.cycle_conflicts = cycle_conflicts || {};
		if (queue) moncycle_store.write(moncycle_store.keys.pending, queue);
		if (queue_cycles) moncycle_store.write(moncycle_store.keys.pending_cycles, queue_cycles);
		if (cycle_conflicts) moncycle_store.write(moncycle_store.keys.cycle_conflicts, cycle_conflicts);
		if (queue_descriptions) moncycle_store.write(moncycle_store.keys.pending_descriptions, queue_descriptions);
		if (conflicts) moncycle_store.write(moncycle_store.keys.conflicts, conflicts);
	},
	// After a wipe that kept them: the days of the queue and of the conflicts are the user's latest, the copy shows them (a sync does
	// not bring them back: it leaves alone a day that waits).
	show_unsent : function () {
		// the cycles made here and not yet created by the server (the others come back with the next sync, with the changes of the queue)
		moncycle_store.set_cycles(moncycle_store.pending_cycles.filter(function (entry) { return entry.op == "create"; }).map(moncycle_store.cycle_of_create));
		Object.keys(moncycle_store.pending).forEach(function (date) {
			moncycle_store.set_day(moncycle_store.local_day(moncycle_store.pending[date], date, moncycle_store.pending[date].base));
		});
		Object.keys(moncycle_store.conflicts).forEach(function (date) {
			let conflict = moncycle_store.conflicts[date];
			moncycle_store.set_day(moncycle_store.local_day(conflict.local, date, conflict.server.revision));
		});
	},
	// Everything the browser holds for the account goes: the copy, the queue of unsent changes, the user id, the
	// view chosen. The one place that empties localStorage: the pages that sign in, sign out or delete the account
	// call it too, they do not clear it themselves.
	clear_storage : function () {
		device.clear();
	},
	// Empties what this browser holds, except the sign-in marker (`auth`: the pages need it to know a session exists; the session
	// token itself is an HttpOnly cookie, out of reach of the script, or on another origin the token kept by config.js) and the unsent changes. The next sync downloads everything again.
	reset_local : function () {
		moncycle_store.wipe_data(true);
		moncycle_store.show_unsent();
		try {
			device.storage_keys().forEach(function (key) {
				if (key !== "auth" && key !== moncycle_config.token_key && !key.startsWith("data_")) device.storage.removeItem(key);
			});
		} catch (e) { }
		// the version stamp was erased: check_version writes it again
		moncycle_store.checked_version = false;
	},
	// The session is over: the copy is personal data, so nothing of it stays in the browser.
	expire_session : function () {
		if (moncycle_store.expired) return;
		moncycle_store.expired = true;
		clearTimeout(moncycle_store.retry_timer);
		moncycle_store.clear_storage();
		restart("/auth");
	},
	// 401 "unauthorized" is a session that is over. Another 401 is an answer of an endpoint to a
	// wrong password or code (POST /api/v3/account with a password, POST /api/v3/account/deletion): the session is fine.
	is_unauthorized : function (jqXHR) {
		if (jqXHR.status != 401) return false;
		let code = ((jqXHR.responseJSON || {}).error || {}).code;
		return code === undefined || code === "unauthorized";
	},

	/* -----------------------------------------------------------------------
	** START: read the copy
	** ====================================================================== */
	init : function () {
		moncycle_store.legacy_keys.forEach(function (key) { device.storage.removeItem(key); });

		let stamp = device.storage.getItem(moncycle_store.keys.version);
		if (stamp === null || stamp.split("/")[0] != String(moncycle_store.schema)) {
			// What the user did offline can still be sent: the queue of schema 8 only differs by the FertilityCare note, the one of
			// schema 9 by the revision its entries were based on (none: they are sent without If-Match, as that version did), the one of
			// schema 10 not at all (schema 11 adds the cycles), the one of schema 11 by the title of a cycle, which the API no longer has.
			let before = stamp === null ? null : stamp.split("/")[0];
			moncycle_store.wipe_data(before === "8" || before === "9" || before === "10" || before === "11");
			if (before === "8") moncycle_store.split_queued_notes();
			if (before === "11") moncycle_store.drop_cycle_titles();
			stamp = null;
		}

		moncycle_store.days = {};
		moncycle_store.data_keys().forEach(function (key) {
			if (!key.startsWith(moncycle_store.keys.day)) return;
			let day = moncycle_store.read(key);
			if (day && day.date) moncycle_store.days[day.date] = day;
		});
		moncycle_store.descriptions = moncycle_store.read(moncycle_store.keys.descriptions) || [];
		moncycle_store.account = moncycle_store.read(moncycle_store.keys.account);
		moncycle_store.account_etag = moncycle_store.read(moncycle_store.keys.account_etag);
		moncycle_store.news_url = moncycle_store.account ? moncycle_store.account.newsUrl || null : null;
		moncycle_store.last_sync = moncycle_store.read(moncycle_store.keys.last_sync);
		moncycle_store.pending = moncycle_store.read(moncycle_store.keys.pending) || {};
		moncycle_store.pending_descriptions = moncycle_store.read(moncycle_store.keys.pending_descriptions) || [];
		moncycle_store.conflicts = moncycle_store.read(moncycle_store.keys.conflicts) || {};
		moncycle_store.revisions = moncycle_store.read(moncycle_store.keys.revisions) || {};
		moncycle_store.stale = moncycle_store.read(moncycle_store.keys.stale) || [];
		moncycle_store.cycles = moncycle_store.read(moncycle_store.keys.cycles) || [];
		moncycle_store.pending_cycles = moncycle_store.read(moncycle_store.keys.pending_cycles) || [];
		moncycle_store.cycle_conflicts = moncycle_store.read(moncycle_store.keys.cycle_conflicts) || {};
		// a copy without a cursor, or without the account, is not one to trust
		if (!moncycle_store.account || !moncycle_store.last_sync) {
			moncycle_store.wipe_data(true);
			moncycle_store.show_unsent();
			if (stamp !== null) device.storage.setItem(moncycle_store.keys.version, stamp);
		}

		moncycle_store.plan_poll();
		window.addEventListener("online", function () { moncycle_store.wake(true); });
		window.addEventListener("focus", function () { moncycle_store.wake(false); moncycle_store.plan_poll(); });
		window.addEventListener("blur", function () { moncycle_store.plan_poll(); });
		document.addEventListener("visibilitychange", function () { if (!document.hidden) moncycle_store.wake(false); });
		// unsent changes are kept in localStorage and sent at the next visit, but a session that ends before
		// then drops them with the rest: leaving with some waiting asks first
		window.addEventListener("beforeunload", function (event) {
			if (moncycle_store.pending_count() == 0) return;
			event.preventDefault();
			event.returnValue = "";
		});
	},

	// The changes of cycles of schema 11 without the title of a cycle (gone from the API, which refuses an unknown field), in the queue and
	// in the cycles to check.
	drop_cycle_titles : function () {
		let untitled = function (cycle) {
			if (cycle && typeof cycle === "object") delete cycle.title;
			return cycle;
		};
		moncycle_store.pending_cycles.forEach(function (entry) {
			untitled(entry);
			untitled(entry.fields);
		});
		// a change of the title alone changes nothing any more
		moncycle_store.pending_cycles = moncycle_store.pending_cycles.filter(function (entry) {
			return entry.op != "update" || Object.keys(entry.fields || {}).length > 0;
		});
		moncycle_store.write(moncycle_store.keys.pending_cycles, moncycle_store.pending_cycles);
		Object.values(moncycle_store.cycle_conflicts).forEach(function (conflict) {
			untitled(conflict.local);
			untitled(conflict.server);
		});
		moncycle_store.write(moncycle_store.keys.cycle_conflicts, moncycle_store.cycle_conflicts);
	},

	// The days of the queue in the shape of the API: a day written by schema 8 has its FertilityCare note packed.
	split_queued_notes : function () {
		Object.values(moncycle_store.pending).forEach(function (entry) {
			if (entry.op == "put") Object.assign(entry.body, fc_note_from_packed(entry.body));
		});
		moncycle_store.write(moncycle_store.keys.pending, moncycle_store.pending);
	},

	// A page that comes back into view: sync, unless it just did.
	wake : function (force) {
		if (moncycle_store.expired) return;
		if (!force && moncycle_store.pending_count() == 0 && Date.now() - moncycle_store.last_pull < moncycle_store.wake_min_interval) return;
		moncycle_store.sync().catch(function () { });
	},

	// The periodic pull, for a page that stays in view (other clients - iOS, Android, another tab - write meanwhile).
	// Not while hidden (the return to view syncs), offline, or in the back-off after a failure (plan_retry owns it).
	plan_poll : function () {
		clearTimeout(moncycle_store.poll_timer);
		if (moncycle_store.expired) return;
		let spread = 1 + (Math.random() * 2 - 1) * moncycle_store.poll_jitter;
		let interval = document.hasFocus() ? moncycle_store.poll_interval_focused : moncycle_store.poll_interval;
		moncycle_store.poll_timer = setTimeout(function () {
			let resting = document.hidden || navigator.onLine === false || moncycle_store.error || moncycle_store.retry_count > 0;
			// forced: the 20 s throttle of wake() is for returns to the page, and would skip every other tick of a 15 s poll
			if (!resting) moncycle_store.wake(true);
			moncycle_store.plan_poll();
		}, interval * spread);
	},

	/* -----------------------------------------------------------------------
	** THE API
	** ====================================================================== */
	// A 401 `unauthorized` from any call of the store ends the session.
	request : function (method, url, body, headers) {
		return moncycle_store.request_answer(method, url, body, headers).then(function (answer) { return answer.json; });
	},
	// the same, resolved with the whole answer: {status, json, headers} (the ETag of a write of a day)
	request_answer : function (method, url, body, headers) {
		return send(method, url, {body : body, headers : headers, timeout : moncycle_store.request_timeout}).catch(function (failure) {
			if (moncycle_store.is_unauthorized(failure)) moncycle_store.expire_session();
			throw failure;
		});
	},
	// A failure that a later try can mend: no answer, a server in trouble, or an answer that is not the
	// API's. Only a refusal of the request itself (4xx) is final. Sending a day twice is harmless.
	is_transient : function (jqXHR) {
		return !(jqXHR.status >= 400 && jqXHR.status < 500 && jqXHR.status != 408 && jqXHR.status != 429);
	},
	error_of : function (jqXHR) {
		let error = (jqXHR.responseJSON || {}).error || {};
		return {
			kind : jqXHR.status === 0 ? "network" : (moncycle_store.is_transient(jqXHR) ? "server" : "rejected"),
			code : error.code || null,
			message : error.message || jqXHR.statusText || "",
			issues : (error.details || {}).issues || [],
			details : error.details || {},
		};
	},
	// A validation_failed lists what is wrong, field by field: {field, code, message}. The words are the server's (English).
	issues_of : function (jqXHR) {
		return (((jqXHR.responseJSON || {}).error || {}).details || {}).issues || [];
	},
	// What to tell the user of a failure when the page has no words of its own: every problem of a validation_failed, else the error's message.
	error_text : function (jqXHR) {
		let issues = moncycle_store.issues_of(jqXHR);
		let error = (jqXHR.responseJSON || {}).error || {};
		if (error.code === "validation_failed" && issues.length) return issues.map(function (issue) { return issue.message; }).join(" ");
		return error.message || t("common.error_unknown");
	},
	// The text, in the language of the interface, that a page keeps for a failure of the API. A validation_failed is described by its first issue: the first of
	// map["field:code"], map["code"], map["field"] that exists (the code of the issue is specific: invalid_email,
	// password_too_short...), then map[error code]; undefined when the page has no words for it.
	error_pick : function (jqXHR, map) {
		let error = (jqXHR.responseJSON || {}).error || {};
		let issue = error.code === "validation_failed" ? (moncycle_store.issues_of(jqXHR)[0] || {}) : {};
		let keys = issue.code ? [issue.field + ":" + issue.code, issue.code, issue.field] : [];
		keys.push(error.code);
		for (let i = 0; i < keys.length; i++) if (keys[i] !== undefined && map[keys[i]] !== undefined) return map[keys[i]];
		return undefined;
	},
	// The code a failure is known by: the code of the first issue of a validation_failed, else the error's own code.
	error_code : function (jqXHR) {
		let error = (jqXHR.responseJSON || {}).error || {};
		let issue = error.code === "validation_failed" ? (moncycle_store.issues_of(jqXHR)[0] || {}) : {};
		return issue.code || error.code;
	},

	// Saves a file the API makes (GET /api/v3/export/{format}) under the name the server gives it. Resolves once the browser has the file.
	// Rejects with {status, code, message, issues}: the API's error in its envelope (status 0: no answer). A 401 ends the session.
	download : async function (url) {
		let response;
		try { response = await moncycle_config.fetch(url); }
		catch (e) { throw {status : 0, code : null, message : "", issues : []}; }
		if (!response.ok) {
			let error = {};
			try { error = (await response.json()).error || {}; } catch (e) { }
			if (response.status == 401 && (!error.code || error.code == "unauthorized")) moncycle_store.expire_session();
			throw {status : response.status, code : error.code || null, message : error.message || "", issues : (error.details || {}).issues || []};
		}
		let name = ((response.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/) || [])[1] || "moncycle_app";
		let link = document.createElement("a");
		link.href = URL.createObjectURL(await response.blob());
		link.download = name;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(function () { URL.revokeObjectURL(link.href); }, 10000);
	},

	/* -----------------------------------------------------------------------
	** A DAY IN THE COPY
	** ====================================================================== */
	// the empty day the API answers for a date that holds nothing
	blank_day : blank_day,
	is_blank : is_blank,
	// the day of a date, an empty one when it holds nothing; with its place in its cycle
	get_day : function (date) {
		return moncycle_store.days[date] || Object.assign(moncycle_store.blank_day(date), moncycle_store.cycle_of(date), {revision : moncycle_store.revision_of(date)});
	},
	// The revision of a day as the copy knows it: 0 for a date the server has no row of (as far as the copy can tell).
	revision_of : function (date) {
		let day = moncycle_store.days[date];
		let revision = day ? day.revision : moncycle_store.revisions[date];
		return Number.isInteger(revision) && revision >= 0 ? revision : 0;
	},
	// A day goes in the copy, in memory and in localStorage; an empty one is the same as none, but for its revision: a cleared day
	// keeps its row on the server, and the next write of it names that revision.
	set_day : function (day) {
		let revision = Number.isInteger(day.revision) && day.revision > 0 ? day.revision : 0;
		let kept = moncycle_store.revisions[day.date];
		if (moncycle_store.is_blank(day)) {
			delete moncycle_store.days[day.date];
			moncycle_store.erase(moncycle_store.keys.day + day.date);
			if (revision) moncycle_store.revisions[day.date] = revision;
			else delete moncycle_store.revisions[day.date];
		}
		else {
			moncycle_store.days[day.date] = day;
			moncycle_store.write(moncycle_store.keys.day + day.date, day);
			delete moncycle_store.revisions[day.date];
		}
		if (kept !== moncycle_store.revisions[day.date]) moncycle_store.write(moncycle_store.keys.revisions, moncycle_store.revisions);
	},
	// The revision of a day of the copy changed (the answer of a write of it), its content stays.
	set_revision : function (date, revision) {
		if (!Number.isInteger(revision)) return;
		if (moncycle_store.days[date]) moncycle_store.set_day(Object.assign({}, moncycle_store.days[date], {revision : revision}));
		else moncycle_store.set_day(Object.assign(moncycle_store.blank_day(date), {revision : revision}));
		if (moncycle_store.edit_base[date] !== undefined) moncycle_store.edit_base[date] = revision;
	},
	// The Day a change of the queue or of a conflict would make (`revision`: the version it is written over).
	local_day : function (change, date, revision) {
		let day = change.op == "delete" ? moncycle_store.blank_day(date) : moncycle_store.day_from_body(Object.assign({}, change.body, {date : date}));
		if (change.op == "delete") day.lastWriteClientUtc = change.lastWriteClientUtc || null;
		day.revision = Number.isInteger(revision) ? revision : 0;
		return day;
	},

	// the number of days from a cycle's first day to a date, plus one
	day_number : day_number,
	// where a date stands in the cycles of the copy
	cycle_of : function (date) {
		return cycle_of(starts_of(moncycle_store.cycles), date);
	},
	set_member : set_member,

	/* -----------------------------------------------------------------------
	** THE CYCLES IN THE COPY
	** ====================================================================== */
	// the cycle of an id (a number of the server, or a local id), null when the copy has none
	cycle_by_id : function (id) {
		return moncycle_store.cycles.find(function (cycle) { return String(cycle.id) === String(id); }) || null;
	},
	// the cycle that starts on a date, null when none
	cycle_starting : function (date) {
		return moncycle_store.cycles.find(function (cycle) { return cycle.startDate === date; }) || null;
	},
	// the cycle a date is in, null before the first
	cycle_at : function (date) {
		return cycle_at(moncycle_store.cycles, date);
	},
	// the type a date is shown in (introduction, section 7): its cycle's, else the account's
	type_at : function (date) {
		return type_at(moncycle_store.cycles, moncycle_store.account, date);
	},
	// Is the cycle finished, as the copy holds the cycles and the pauses (the twin of the server's `finished`): its type is then frozen.
	is_finished : function (cycle) {
		return !!cycle && cycle_finished(moncycle_store.cycles, (moncycle_store.account || {}).allObservationPausedDates, cycle);
	},
	// A cycle made here has a local id until the server makes it (its answer gives the id).
	is_local_id : function (id) {
		return typeof id === "string";
	},
	local_id : function () {
		moncycle_store.local_serial += 1;
		return "local-" + Date.now().toString(36) + "-" + moncycle_store.local_serial;
	},
	// A cycle made here: the account's type (a new cycle takes it), no comment.
	new_cycle : function (start, last_write_client_utc) {
		let account = moncycle_store.account || {};
		return {id : moncycle_store.local_id(), startDate : start, comment : null, method : account.method === "fertilityCare" ? "fertilityCare" : "cervicalMucus",
			temperatureTracking : !!account.temperatureTracking, finished : false, revision : 0, lastWriteClientUtc : last_write_client_utc || null, lastWriteDb : null};
	},
	// The cycle a create of the queue stands for.
	cycle_of_create : function (entry) {
		return {id : entry.id, startDate : entry.startDate, comment : stored_cycle_text(entry.comment), method : entry.method,
			temperatureTracking : !!entry.temperatureTracking, finished : false, revision : 0, lastWriteClientUtc : entry.lastWriteClientUtc || null, lastWriteDb : null};
	},
	// The list of cycles goes in the copy, newest first; the account's list of first days is theirs.
	set_cycles : function (list) {
		moncycle_store.cycles = list.slice().sort(function (a, b) { return a.startDate < b.startDate ? 1 : (a.startDate > b.startDate ? -1 : 0); });
		moncycle_store.write(moncycle_store.keys.cycles, moncycle_store.cycles);
		if (moncycle_store.account) {
			moncycle_store.account.allCyclesFirstDay = starts_of(moncycle_store.cycles);
			moncycle_store.write(moncycle_store.keys.account, moncycle_store.account);
		}
	},
	lists_stamp : function () {
		return JSON.stringify([moncycle_store.cycles, (moncycle_store.account || {}).allObservationPausedDates]);
	},
	// The account lists the first days and the pauses, and every day shows its place in its cycle:
	// after a day changed, make both agree with it. Returns the dates of the days that changed (the day
	// itself first) and whether the account's lists (or the cycles) did.
	follow_day : function (date) {
		if (!moncycle_store.account) return {days : [date], account : false};
		let lists = moncycle_store.lists_stamp();
		moncycle_store.days_to_cycles([date]);
		let moved = moncycle_store.recompute_cycles().filter(function (other) { return other != date; });
		return {days : [date].concat(moved), account : lists !== moncycle_store.lists_stamp()};
	},
	// The days of these dates, as the copy holds them, make or unmake the cycle of their date (`cycleFirstDay`: the server does the same when
	// it takes their write), and list their pause. A cycle made so has a local id and no write of its own: the write of its day makes it, and
	// the next sync brings it with its id. A cycle unmade so goes with its unsent changes: the write of its day deletes it.
	days_to_cycles : function (dates) {
		if (!moncycle_store.account) return;
		let list = moncycle_store.cycles.slice();
		dates.forEach(function (date) {
			let day = moncycle_store.days[date];
			let there = list.find(function (cycle) { return cycle.startDate === date; });
			if (day && day.cycleFirstDay && !there) list.push(moncycle_store.new_cycle(date, day.lastWriteClientUtc));
			else if (!(day && day.cycleFirstDay) && there) {
				list = list.filter(function (cycle) { return cycle !== there; });
				// (a release stays: it empties the comment that would make the server refuse the write of the day)
				if ((moncycle_store.cycle_change(there.id) || {}).op != "release") moncycle_store.drop_cycle_change(there.id);
			}
			moncycle_store.set_member(moncycle_store.account.allObservationPausedDates, date, !!(day && day.observationPaused));
		});
		moncycle_store.set_cycles(list);
	},
	// The other way: a write of a cycle (made, moved, deleted) marks or unmarks its first day in the days of the copy, of the queue and of
	// the conflicts, so that a day sent later carries `cycleFirstDay` as the cycles are and does not undo the write of the cycle. Returns
	// the dates of the days that changed (their places in the cycles included).
	cycles_to_days : function (dates) {
		let changed = [];
		dates.forEach(function (date) {
			let first = !!moncycle_store.cycle_starting(date);
			let day = moncycle_store.days[date];
			if (!!(day && day.cycleFirstDay) !== first) {
				let base = day || Object.assign(moncycle_store.blank_day(date), {revision : moncycle_store.revision_of(date)});
				moncycle_store.set_day(Object.assign({}, base, {cycleFirstDay : first}));
				changed.push(date);
			}
			// (a clear waiting on a day that now starts a cycle: the day is cleared, the cycle stays)
			[moncycle_store.pending[date], (moncycle_store.conflicts[date] || {}).local].forEach(function (entry) {
				if (!entry) return;
				if (entry.op == "delete" && first) {
					entry.op = "put";
					entry.body = {date : date, cycleFirstDay : true, lastWriteClientUtc : entry.lastWriteClientUtc || null};
					delete entry.lastWriteClientUtc;
				}
				else if (entry.op == "put") entry.body.cycleFirstDay = first;
			});
		});
		moncycle_store.write(moncycle_store.keys.pending, moncycle_store.pending);
		moncycle_store.write(moncycle_store.keys.conflicts, moncycle_store.conflicts);
		moncycle_store.recompute_cycles().forEach(function (date) { if (!changed.includes(date)) changed.push(date); });
		return changed;
	},
	recompute_cycles : function () {
		const moved = place_days(starts_of(moncycle_store.cycles), moncycle_store.days);
		moved.forEach(function (date) { moncycle_store.write(moncycle_store.keys.day + date, moncycle_store.days[date]); });
		return moved;
	},

	// The day the server will hold once it has taken a POST /api/v3/day/{date} body, as far as the page can tell.
	// The server's own answer replaces it as soon as there is one.
	day_from_body : day_from_body,

	/* -----------------------------------------------------------------------
	** WRITING: the copy first, then the server
	** ====================================================================== */
	// The day form opened on a date: what the user changes from now on is based on the day as it is shown, whatever a sync brings meanwhile.
	begin_edit : function (date) {
		moncycle_store.edit_base = {};
		moncycle_store.edit_base[date] = moncycle_store.revision_of(date);
	},
	end_edit : function () {
		moncycle_store.edit_base = {};
	},
	// The revision a new change of a day is based on: the one of the change already waiting (a day written twice before it is sent keeps
	// its first base; an entry of an older version of the app has none, and so has the new one), else the one of the open day form, else the copy's.
	base_of : function (date) {
		let waiting = moncycle_store.pending[date];
		if (waiting) return waiting.base;
		if (moncycle_store.edit_base[date] !== undefined) return moncycle_store.edit_base[date];
		return moncycle_store.revision_of(date);
	},

	// A POST /api/v3/day/{date} body (the full state of the day). Returns the dates whose day changed in the copy.
	queue_day : function (body) {
		let date = body.date;
		let day = moncycle_store.day_from_body(body, moncycle_store.days[date]);
		day.revision = moncycle_store.revision_of(date);
		moncycle_store.set_day(day);
		return moncycle_store.queued(date, {op : "put", body : body});
	},
	// DELETE /api/v3/day/{date}: the day is cleared, with its descriptions
	queue_delete : function (date, last_write_client_utc) {
		moncycle_store.set_day(Object.assign(moncycle_store.blank_day(date), {revision : moncycle_store.revision_of(date)}));
		return moncycle_store.queued(date, {op : "delete", lastWriteClientUtc : last_write_client_utc || null});
	},
	// A change of a day the user has to check (a conflict) is not sent: it becomes the version of this device in the conflict.
	queued : function (date, entry) {
		moncycle_store.touched[date] = true;
		let conflict = moncycle_store.conflicts[date];
		if (conflict) {
			conflict.local = entry;
			moncycle_store.write(moncycle_store.keys.conflicts, moncycle_store.conflicts);
		}
		else {
			let base = moncycle_store.base_of(date);
			if (base !== undefined) entry.base = base;
			moncycle_store.pending[date] = entry;
			moncycle_store.write(moncycle_store.keys.pending, moncycle_store.pending);
		}
		let followed = moncycle_store.follow_day(date);
		moncycle_store.emit("changed", {days : followed.days, descriptions : false, account : followed.account, cycles : followed.account, source : "local"});
		if (conflict) moncycle_store.emit_conflicts([date]);
		// a day that made or unmade a cycle: the sync after the send brings the cycle as the server made it (its id)
		else if (followed.account) moncycle_store.send_then_sync();
		else moncycle_store.flush().catch(function () { });
		return followed.days;
	},
	// The descriptions of the account as the page shows them: the server's, and the ones made here that the
	// server has not created yet (no id: the name is what a day carries a description by).
	all_descriptions : function () {
		let known = {};
		moncycle_store.descriptions.forEach(function (description) { known[description.name] = true; });
		let unsent = moncycle_store.pending_descriptions.filter(function (entry) { return !known[entry.name]; }).map(function (entry) {
			return {id : null, name : entry.name, type : entry.type, useCount : 0};
		});
		return moncycle_store.descriptions.concat(unsent);
	},
	// A new description (type: "observation" or "sensation"; the page has checked the name is not taken). It is
	// shown at once and sent when the server can be reached: a day that carries it by name creates it too, so
	// whichever arrives first, the other finds it there.
	queue_description : function (name, type, last_write_client_utc) {
		// a new label is a sensation or an observation: the API refuses to make one of type "undefined"
		if (type !== "observation" && type !== "sensation") throw new Error("queue_description: type " + type);
		moncycle_store.pending_descriptions.push({name : clean_label(name), type : type, lastWriteClientUtc : last_write_client_utc || null});
		moncycle_store.write(moncycle_store.keys.pending_descriptions, moncycle_store.pending_descriptions);
		moncycle_store.emit("changed", {days : [], descriptions : true, account : false, source : "local"});
		moncycle_store.flush().catch(function () { });
	},

	/* -----------------------------------------------------------------------
	** WRITING A CYCLE: the copy first, then the server (like a day)
	**
	** A cycle made, changed or deleted here is changed in the copy at once and queued (data_pending_cycles), one change per cycle in the
	** order made: a create (POST /api/v3/cycle, no If-Match: the cycle has no revision yet; its answer's id replaces the local one), an update
	** (POST /api/v3/cycle/{id}, the fields changed) or a delete (DELETE /api/v3/cycle/{id}), both with If-Match = the revision the change was
	** based on. A make, a move or a delete marks its first day(s) in the days of the copy and of the queue (cycles_to_days). Nothing here
	** checks what only the server knows: its refusals come back as `cycle_failed`.
	** ====================================================================== */
	// the change of the queue of a cycle, undefined when none
	cycle_change : function (id) {
		return moncycle_store.pending_cycles.find(function (entry) { return String(entry.id) === String(id); });
	},
	// The change of a cycle goes in the queue in place of the one it replaces (which keeps its place), or at its end.
	put_cycle_change : function (entry) {
		let at = moncycle_store.pending_cycles.findIndex(function (other) { return String(other.id) === String(entry.id); });
		if (at >= 0) moncycle_store.pending_cycles[at] = entry;
		else moncycle_store.pending_cycles.push(entry);
		moncycle_store.write(moncycle_store.keys.pending_cycles, moncycle_store.pending_cycles);
	},
	drop_cycle_change : function (id) {
		let kept = moncycle_store.pending_cycles.filter(function (entry) { return String(entry.id) !== String(id); });
		if (kept.length === moncycle_store.pending_cycles.length) return;
		moncycle_store.pending_cycles = kept;
		moncycle_store.write(moncycle_store.keys.pending_cycles, moncycle_store.pending_cycles);
	},
	// Can the user change this cycle here? Not one made by the write of its day that the server has not given back yet (it has no id to
	// write to): the next sync brings it.
	is_editable : function (cycle) {
		return !!cycle && (!moncycle_store.is_local_id(cycle.id) || !!moncycle_store.cycle_change(cycle.id));
	},
	// the cycle the copy shows, changed by `fields` (the texts in their stored form)
	cycle_with : function (cycle, fields) {
		let changed = Object.assign({}, cycle);
		CYCLE_CONTENT.forEach(function (key) {
			if (fields[key] === undefined || fields[key] === null) return;
			changed[key] = key === "comment" ? stored_cycle_text(fields[key]) : fields[key];
		});
		return changed;
	},
	cycles_changed : function (dates, source) {
		moncycle_store.emit("changed", {days : dates || [], descriptions : false, account : true, cycles : true, source : source});
	},
	// Sends what waits, then reads what changed (a cycle made, moved or deleted re-stamps days: they come with the sync).
	send_then_sync : function () {
		moncycle_store.flush().catch(function () { }).then(function () { return moncycle_store.sync(); }).catch(function () { });
	},

	// A new cycle on a date (POST /api/v3/cycle): the account's type. Returns {id} of the cycle made, or {exists: id} of the cycle that
	// starts on that date already (nothing is written).
	queue_cycle_create : function (start, last_write_client_utc) {
		let there = moncycle_store.cycle_starting(start);
		if (there) return {exists : there.id};
		let cycle = moncycle_store.new_cycle(start, last_write_client_utc);
		moncycle_store.set_cycles(moncycle_store.cycles.concat([cycle]));
		moncycle_store.cycles_touched[cycle.id] = true;
		moncycle_store.put_cycle_change({id : cycle.id, op : "create", startDate : start, comment : "", method : cycle.method, temperatureTracking : cycle.temperatureTracking, lastWriteClientUtc : cycle.lastWriteClientUtc});
		moncycle_store.cycles_changed(moncycle_store.cycles_to_days([start]), "local");
		moncycle_store.send_then_sync();
		return {id : cycle.id};
	},
	// A change of a cycle (POST /api/v3/cycle/{id}, partial): `fields` holds what changed (startDate, comment: "" empties it, method,
	// temperatureTracking). `base` is the revision the change is based on (the one the cycle had when its form opened; the copy's when not
	// given): a change written over another keeps the first one's. Returns {ok}, {exists: id} when the new first day starts another cycle,
	// {out_of_bounds: {min, max}} when it is not between the first days of the cycles around it (start_bounds), or {} when the cycle cannot
	// be changed here.
	queue_cycle_update : function (id, fields, last_write_client_utc, base) {
		let cycle = moncycle_store.cycle_by_id(id);
		if (!moncycle_store.is_editable(cycle)) return {};
		if (fields.startDate && fields.startDate !== cycle.startDate) {
			let there = moncycle_store.cycle_starting(fields.startDate);
			if (there) return {exists : there.id};
			let bounds = start_bounds(moncycle_store.cycles, cycle, date_str(date_now()));
			if (!within_start_bounds(bounds, fields.startDate)) return {out_of_bounds : bounds};
		}
		let changed = moncycle_store.cycle_with(cycle, fields);
		changed.lastWriteClientUtc = last_write_client_utc || null;
		let conflict = moncycle_store.cycle_conflicts[cycle.id];
		let entry = moncycle_store.cycle_change(cycle.id);
		if (conflict) {
			// a cycle to check: the change is this device's version, not sent until the user chooses
			conflict.local = changed;
			moncycle_store.write(moncycle_store.keys.cycle_conflicts, moncycle_store.cycle_conflicts);
		}
		else if (entry && entry.op == "create") {
			let create = Object.assign({}, entry, {lastWriteClientUtc : changed.lastWriteClientUtc});
			CYCLE_CONTENT.forEach(function (key) { if (fields[key] !== undefined && fields[key] !== null) create[key] = fields[key]; });
			moncycle_store.put_cycle_change(create);
		}
		else if (entry && entry.op == "delete") return {};
		else {
			let earlier = entry ? entry.fields : {};
			let first = entry ? entry.base : (Number.isInteger(base) ? base : cycle.revision);
			moncycle_store.put_cycle_change({id : cycle.id, op : "update", base : first, fields : Object.assign({}, earlier, fields), lastWriteClientUtc : changed.lastWriteClientUtc});
		}
		moncycle_store.cycles_touched[cycle.id] = true;
		moncycle_store.set_cycles(moncycle_store.cycles.map(function (other) { return other === cycle ? changed : other; }));
		let dates = changed.startDate !== cycle.startDate ? moncycle_store.cycles_to_days([cycle.startDate, changed.startDate]) : [];
		moncycle_store.cycles_changed(dates, "local");
		if (conflict) moncycle_store.emit_conflicts([], [cycle.id]);
		else moncycle_store.send_then_sync();
		return {ok : true};
	},
	// A cycle deleted (DELETE /api/v3/cycle/{id}), whatever it holds: its first day stays, in the cycle before. One the server has not
	// made yet is only taken out of the queue.
	queue_cycle_delete : function (id, last_write_client_utc, base) {
		let cycle = moncycle_store.cycle_by_id(id);
		if (!moncycle_store.is_editable(cycle)) return false;
		let entry = moncycle_store.cycle_change(cycle.id);
		let conflict = moncycle_store.cycle_conflicts[cycle.id];
		if (conflict) {
			conflict.local = null;
			moncycle_store.write(moncycle_store.keys.cycle_conflicts, moncycle_store.cycle_conflicts);
		}
		else if (entry && entry.op == "create") moncycle_store.drop_cycle_change(cycle.id);
		else {
			let first = entry ? entry.base : (Number.isInteger(base) ? base : cycle.revision);
			moncycle_store.put_cycle_change({id : cycle.id, op : "delete", base : first, lastWriteClientUtc : last_write_client_utc || null});
		}
		moncycle_store.cycles_touched[cycle.id] = true;
		moncycle_store.set_cycles(moncycle_store.cycles.filter(function (other) { return other !== cycle; }));
		moncycle_store.cycles_changed(moncycle_store.cycles_to_days([cycle.startDate]), "local");
		if (conflict) moncycle_store.emit_conflicts([], [cycle.id]);
		else moncycle_store.send_then_sync();
		return true;
	},

	// A day that stops starting its cycle (its box unticked, or the day cleared) deletes that cycle, the user having been asked: the server
	// does it with the write of the day, unless the cycle has a comment (409 cycle_has_content). The comment is then emptied first, a change
	// of its own (`release`: POST /api/v3/cycle/{id} {comment: ""}), which moves no revision of a day, so that the write of the day, sent
	// after it, is still based on what the server holds. Call it before queueing the day. Returns whether a release was queued.
	release_cycle : function (date, last_write_client_utc) {
		let cycle = moncycle_store.cycle_starting(date);
		if (!cycle || stored_cycle_text(cycle.comment) === null || moncycle_store.is_local_id(cycle.id) || moncycle_store.cycle_conflicts[cycle.id]) return false;
		let entry = moncycle_store.cycle_change(cycle.id);
		if (entry && entry.op == "delete") return false;
		let base = entry ? entry.base : cycle.revision;
		moncycle_store.put_cycle_change({id : cycle.id, op : "release", base : base, startDate : cycle.startDate, lastWriteClientUtc : last_write_client_utc || null});
		moncycle_store.cycles_touched[cycle.id] = true;
		return true;
	},
	// The dates whose write waits for the release of their cycle (release_cycle): sent once the comment is emptied.
	released_dates : function () {
		return moncycle_store.pending_cycles.filter(function (entry) { return entry.op == "release"; }).map(function (entry) { return entry.startDate; });
	},
	// The days of `list` (dates) marked "not observed", each kept as it is otherwise (the first day of a cycle still starts it): the days
	// left to fill in of a finished cycle, at the user's request. Each is a write of a day like any other.
	queue_not_observed : function (list, last_write_client_utc) {
		list.forEach(function (date) {
			let day = Object.assign({}, moncycle_store.days[date] || moncycle_store.blank_day(date), {dayNotObserved : true, cycleFirstDay : !!moncycle_store.cycle_starting(date)});
			moncycle_store.queue_day(moncycle_store.body_of_day(day, last_write_client_utc));
		});
	},

	// The request of a change of a cycle. A text is sent as typed (the server cleans it, its answer is the stored form).
	send_cycle : function (entry) {
		let headers = Number.isInteger(entry.base) && entry.base > 0 ? {"If-Match" : '"' + entry.base + '"'} : {};
		if (entry.op == "create") {
			let body = {startDate : entry.startDate, lastWriteClientUtc : entry.lastWriteClientUtc || undefined};
			if (stored_cycle_text(entry.comment) !== null) body.comment = entry.comment;
			return moncycle_store.request_answer("POST", moncycle_config.api_url("/cycle"), body);
		}
		let url = moncycle_config.api_url("/cycle/" + encodeURIComponent(entry.id));
		if (entry.op == "release") return moncycle_store.request_answer("POST", url, {comment : "", lastWriteClientUtc : entry.lastWriteClientUtc || undefined}, headers);
		if (entry.op == "delete") {
			return moncycle_store.request_answer("DELETE", url + (entry.lastWriteClientUtc ? "?lastWriteClientUtc=" + encodeURIComponent(entry.lastWriteClientUtc) : ""), undefined, headers);
		}
		let body = {};
		CYCLE_CONTENT.forEach(function (key) { if (entry.fields[key] !== undefined && entry.fields[key] !== null) body[key] = entry.fields[key]; });
		if (entry.lastWriteClientUtc) body.lastWriteClientUtc = entry.lastWriteClientUtc;
		return moncycle_store.request_answer("POST", url, body, headers);
	},
	// The revision of a cycle a write left: the `revision` of the cycle answered, else its ETag; null when none.
	cycle_revision_answered : function (answer) {
		let data = answer && answer.json && answer.json.data;
		if (data && Number.isInteger(data.revision)) return data.revision;
		let match = /^"([1-9][0-9]*)"$/.exec((answer && answer.headers && answer.headers.get ? answer.headers.get("ETag") : null) || "");
		return match ? parseInt(match[1]) : null;
	},
	// The server took a change of a cycle: the copy gets the cycle as stored (its texts cleaned, its revision; a create its id). A change
	// made meanwhile (the queue holds a newer one for that cycle) is based on what this write left.
	cycle_sent : function (entry, answer) {
		moncycle_store.retry_count = 0;
		moncycle_store.error = null;
		let data = answer && answer.json && answer.json.data && typeof answer.json.data === "object" ? answer.json.data : null;
		let revision = moncycle_store.cycle_revision_answered(answer);
		let at = moncycle_store.pending_cycles.indexOf(entry);
		let newer = at < 0 ? moncycle_store.cycle_change(entry.id) : undefined;
		if (at >= 0) moncycle_store.pending_cycles.splice(at, 1);
		let dates = [];
		if (entry.op == "create" && data) {
			let shown = moncycle_store.cycle_by_id(entry.id);
			moncycle_store.cycles_touched[data.id] = true;
			if (newer) {
				// changed (or deleted) here while the create was on its way: that change now goes to the cycle the server made
				moncycle_store.drop_cycle_change(entry.id);
				if (newer.op == "delete") moncycle_store.put_cycle_change({id : data.id, op : "delete", base : revision, lastWriteClientUtc : newer.lastWriteClientUtc});
				else {
					let patch = cycle_patch(moncycle_store.cycle_of_create(newer), data);
					if (Object.keys(patch).length) moncycle_store.put_cycle_change({id : data.id, op : "update", base : revision, fields : patch, lastWriteClientUtc : newer.lastWriteClientUtc});
				}
				if (shown) moncycle_store.set_cycles(moncycle_store.cycles.map(function (other) { return other === shown ? Object.assign({}, shown, {id : data.id, revision : revision}) : other; }));
			}
			else if (!shown) {
				// deleted here while the create was on its way
				moncycle_store.put_cycle_change({id : data.id, op : "delete", base : revision, lastWriteClientUtc : entry.lastWriteClientUtc});
			}
			else {
				moncycle_store.set_cycles(moncycle_store.cycles.map(function (other) { return other === shown ? data : other; }));
				// the type of a new cycle is the account's: one chosen here goes in a change of its own
				let type = {};
				if (entry.method !== data.method) type.method = entry.method;
				if (!!entry.temperatureTracking !== data.temperatureTracking) type.temperatureTracking = !!entry.temperatureTracking;
				if (Object.keys(type).length) {
					moncycle_store.put_cycle_change({id : data.id, op : "update", base : revision, fields : type, lastWriteClientUtc : entry.lastWriteClientUtc});
					moncycle_store.set_cycles(moncycle_store.cycles.map(function (other) { return other.id === data.id ? Object.assign({}, data, type) : other; }));
				}
			}
		}
		else if (entry.op == "update") {
			moncycle_store.cycles_touched[entry.id] = true;
			if (newer && (newer.op == "update" || newer.op == "delete") && revision !== null) newer.base = revision;
			else if (!newer && data) {
				let shown = moncycle_store.cycle_by_id(entry.id);
				// (a cycle gone from the copy meanwhile, unmade by the write of its first day, is not brought back)
				if (shown && shown.startDate !== data.startDate) dates = [shown.startDate, data.startDate];
				if (shown) moncycle_store.set_cycles(moncycle_store.cycles.filter(function (other) { return other !== shown; }).concat([data]));
			}
		}
		else moncycle_store.cycles_touched[entry.id] = true;
		moncycle_store.write(moncycle_store.keys.pending_cycles, moncycle_store.pending_cycles);
		moncycle_store.cycles_changed(dates.length ? moncycle_store.cycles_to_days(dates) : [], "server");
		moncycle_store.emit_status();
	},
	// The cycle as the server holds it now, from a 412 revision_mismatch; null for any other failure.
	cycle_mismatch_of : function (jqXHR) {
		return moncycle_store.mismatch_of(jqXHR);
	},
	// A change of a cycle answered 412: nothing was written. When the cycle of this device holds what the server's holds, there is nothing to
	// choose: the copy takes the server's. Else the cycle is to check: this device's version stays in the copy until the user chooses.
	cycle_mismatch : function (entry, current) {
		let latest = moncycle_store.cycle_change(entry.id) || entry;
		moncycle_store.drop_cycle_change(entry.id);
		let mine = latest.op == "delete" || latest.op == "release" ? null : moncycle_store.cycle_by_id(entry.id);
		if (mine && same_cycle(mine, current)) {
			moncycle_store.take_server_cycle(current, entry.id);
			moncycle_store.emit_status();
			return;
		}
		moncycle_store.cycle_conflicts[current.id] = {id : current.id, local : mine ? Object.assign({}, mine) : null, server : current};
		moncycle_store.write(moncycle_store.keys.cycle_conflicts, moncycle_store.cycle_conflicts);
		moncycle_store.emit_conflicts([], [current.id]);
	},
	// The server's version of a cycle goes in the copy (in place of the one of that id), its first day marked in the days.
	take_server_cycle : function (cycle, id) {
		let before = moncycle_store.cycle_by_id(id === undefined ? cycle.id : id);
		moncycle_store.set_cycles(moncycle_store.cycles.filter(function (other) { return other !== before && other.startDate !== cycle.startDate; }).concat([cycle]));
		moncycle_store.cycles_changed(moncycle_store.cycles_to_days(before ? [before.startDate, cycle.startDate] : [cycle.startDate]), "server");
	},
	// The cycles to check: [{id, local: the cycle of this device (null: deleted here), server: the server's}], the oldest first.
	cycle_conflict_list : function () {
		return Object.values(moncycle_store.cycle_conflicts).sort(function (a, b) { return a.server.startDate < b.server.startDate ? -1 : 1; });
	},
	// "Keep my version" of these cycles: what differs from the server's version the user saw is sent again, over it (If-Match: its revision);
	// a version of this device that holds what the server's holds asks nothing. Another 412 puts the cycle back to check.
	keep_mine_cycles : function (ids) {
		let done = [];
		ids.forEach(function (id) {
			let conflict = moncycle_store.cycle_conflicts[id];
			if (!conflict) return;
			delete moncycle_store.cycle_conflicts[id];
			done.push(conflict.id);
			if (conflict.local === null) {
				moncycle_store.put_cycle_change({id : conflict.id, op : "delete", base : conflict.server.revision, lastWriteClientUtc : null});
				return;
			}
			let patch = cycle_patch(conflict.local, conflict.server);
			if (!Object.keys(patch).length) moncycle_store.take_server_cycle(conflict.server);
			else moncycle_store.put_cycle_change({id : conflict.id, op : "update", base : conflict.server.revision, fields : patch, lastWriteClientUtc : conflict.local.lastWriteClientUtc || null});
		});
		if (!done.length) return 0;
		moncycle_store.write(moncycle_store.keys.cycle_conflicts, moncycle_store.cycle_conflicts);
		moncycle_store.emit_conflicts([], done);
		moncycle_store.send_then_sync();
		return done.length;
	},
	// "Keep the server's version" of these cycles: the change of this device is dropped, the copy takes the server's cycle.
	keep_server_cycles : function (ids) {
		let done = [];
		ids.forEach(function (id) {
			let conflict = moncycle_store.cycle_conflicts[id];
			if (!conflict) return;
			delete moncycle_store.cycle_conflicts[id];
			moncycle_store.write(moncycle_store.keys.cycle_conflicts, moncycle_store.cycle_conflicts);
			moncycle_store.take_server_cycle(conflict.server);
			done.push(conflict.id);
		});
		if (!done.length) return 0;
		moncycle_store.emit_conflicts([], done);
		return done.length;
	},
	// The server refused a change of a cycle for good: the change is dropped and the cycles are read again (the server holds something else
	// than the copy). `cycle_exists` (a date that starts another cycle: details.id), `cycle_finished` (the type of a finished cycle),
	// `not_found` (deleted elsewhere), `stale_write` (written later elsewhere, a change sent without If-Match), a validation_failed.
	cycle_rejected : async function (entry, jqXHR) {
		let error = moncycle_store.error_of(jqXHR);
		let latest = moncycle_store.cycle_change(entry.id);
		if (latest === entry) moncycle_store.drop_cycle_change(entry.id);
		let shown = moncycle_store.cycle_by_id(entry.id);
		// a cycle made here that the server refused to make is no more
		if (entry.op == "create" && shown) moncycle_store.set_cycles(moncycle_store.cycles.filter(function (other) { return other !== shown; }));
		// what the server holds is what counts now: the copy does not hold back this device's version of it any more
		if (!moncycle_store.cycle_change(entry.id)) delete moncycle_store.cycles_touched[entry.id];
		await moncycle_store.reload_cycles().catch(function () { });
		let message = error.issues.length ? error.issues.map(function (issue) { return issue.message; }).join(" ") : error.message;
		moncycle_store.emit("cycle_failed", {id : entry.id, op : entry.op, code : error.code, message : message, details : error.details});
		moncycle_store.emit_status();
	},
	// GET /api/v3/cycle: the list of the server, merged like the one of a sync.
	reload_cycles : async function () {
		let answer = await moncycle_store.request("GET", moncycle_config.api_url("/cycle"));
		if (!Array.isArray(answer && answer.data)) return;
		let changed = moncycle_store.merge_cycles(answer.data);
		if (changed.cycles) moncycle_store.cycles_changed(changed.days, "server");
	},
	// GET /api/v3/cycle/{id}: one cycle read again (POST /account changed the type of the current cycle: meta.currentCycleUpdated).
	// A cycle changed here and not sent, or to check, keeps this device's version.
	reload_cycle : async function (id) {
		let answer;
		try { answer = await moncycle_store.request("GET", moncycle_config.api_url("/cycle/" + encodeURIComponent(id))); }
		catch (failure) {
			if (failure && failure.status == 404) return moncycle_store.reload_cycles();
			throw failure;
		}
		let cycle = answer && answer.data;
		if (!cycle || moncycle_store.cycle_change(cycle.id) || moncycle_store.cycle_conflicts[cycle.id]) return;
		let before = moncycle_store.cycle_by_id(cycle.id);
		if (JSON.stringify(before) === JSON.stringify(cycle)) return;
		moncycle_store.take_server_cycle(cycle);
	},
	// The list of cycles of the server (whole: a cycle not in it does not exist any more) goes in the copy, but for what this device
	// changed: a cycle changed here and not sent, sent since the request left, or to check, stays as this device has it (a deleted one
	// stays out); one made here and not yet made by the server stays; and the days written here since make or unmake theirs.
	// Returns {cycles: whether the list changed, days: the days whose first day or place changed}.
	merge_cycles : function (received) {
		let before = JSON.stringify(moncycle_store.cycles);
		let mine = {};
		moncycle_store.cycles.forEach(function (cycle) { mine[String(cycle.id)] = cycle; });
		let held = function (id) {
			return moncycle_store.cycle_change(id) !== undefined || moncycle_store.cycles_touched[id] || moncycle_store.cycle_conflicts[id] !== undefined;
		};
		// this device's version of a cycle it holds back (null: deleted here)
		let version = function (cycle) {
			let conflict = moncycle_store.cycle_conflicts[cycle.id];
			if (conflict) return conflict.local;
			let entry = moncycle_store.cycle_change(cycle.id);
			if (entry && (entry.op == "delete" || entry.op == "release")) return null;
			if (mine[String(cycle.id)]) return mine[String(cycle.id)];
			if (entry && entry.op == "update") return moncycle_store.cycle_with(cycle, entry.fields);
			// (sent since the request left and gone from the copy: deleted here)
			return moncycle_store.cycles_touched[cycle.id] ? null : cycle;
		};
		let list = [];
		received.forEach(function (cycle) {
			let kept = held(cycle.id) ? version(cycle) : cycle;
			if (kept) list.push(Object.assign({}, kept));
		});
		// made here: by a create of the queue, or just answered (the request left before), or by the write of a day not yet given back
		let unsent_days = Object.keys(moncycle_store.pending).concat(Object.keys(moncycle_store.touched), Object.keys(moncycle_store.conflicts));
		moncycle_store.cycles.forEach(function (cycle) {
			if (list.some(function (other) { return String(other.id) === String(cycle.id); })) return;
			let entry = moncycle_store.cycle_change(cycle.id);
			let made_here = (entry && entry.op == "create") || (moncycle_store.cycles_touched[cycle.id] && !received.some(function (other) { return other.id === cycle.id; }));
			let by_a_day = moncycle_store.is_local_id(cycle.id) && !entry && unsent_days.includes(cycle.startDate);
			if (made_here || by_a_day) list.push(cycle);
		});
		// one cycle a date: the server's, unless this device holds its own back
		let by_start = {};
		list.forEach(function (cycle) {
			let other = by_start[cycle.startDate];
			if (!other || (moncycle_store.is_local_id(other.id) && !moncycle_store.cycle_change(other.id))) by_start[cycle.startDate] = cycle;
		});
		let old_starts = starts_of(moncycle_store.cycles);
		moncycle_store.set_cycles(Object.values(by_start));
		// the days written here since: their first day makes or unmakes their cycle, as the server will
		moncycle_store.days_to_cycles(unsent_days.filter(function (date, i) { return unsent_days.indexOf(date) === i; }));
		// the days of the copy follow the cycles: their first day (the sync brings the days the server re-stamped) and their places
		let moved = starts_of(moncycle_store.cycles).filter(function (date) { return !old_starts.includes(date); }).concat(old_starts.filter(function (date) { return !moncycle_store.cycle_starting(date); }));
		let days = moncycle_store.cycles_to_days(moved.filter(function (date) { return !unsent_days.includes(date); }));
		return {cycles : before !== JSON.stringify(moncycle_store.cycles), days : days};
	},

	/* -----------------------------------------------------------------------
	** A DESCRIPTION COPIED INTO THE COMMENTS OF ITS DAYS
	** ====================================================================== */
	// the list of a Day that carries a description, by the type the API gives it
	description_field : {sensation : "freeMucusSensation", observation : "freeMucusObservation", "undefined" : "freeOther"},
	// the longest comment the day form takes (index.html, maxlength of #from_com); the server's own limit
	// (limits.dayCommentMaxChars of server_info, read by check_version; 512 until it is known)
	comment_max_chars : 512,
	// the longest comment of a cycle (limits.cycleCommentMaxChars of server_info; this until it is known)
	cycle_comment_max_chars : 1024,

	// The POST /api/v3/day/{date} body that makes the server hold a day of the copy as it is, so that a write can change one
	// field of it: a day is posted whole. Where it stands in its cycle is left out, the server works it out.
	body_of_day : function (day, last_write_client_utc) {
		let body = {};
		Object.keys(day).forEach(function (key) {
			if (!moncycle_store.day_meta.includes(key)) body[key] = Array.isArray(day[key]) ? day[key].slice() : day[key];
		});
		body.date = day.date;
		body.lastWriteClientUtc = last_write_client_utc;
		return body;
	},
	// what goes between a comment and a description copied after it
	comment_joiner : " | ",

	// What copying a description ({name, type: "observation" | "sensation" | "undefined"}) into the comment of every
	// day that carries it would do, as {change: [{date, comment}], kept: [dates], too_long: [dates]}. The name goes
	// at the end of the comment, after the joiner when there is a comment. A day that already has it as an item of
	// its comment (a line, or between joiners) is kept as it is (so the action can be run again), and so is one whose
	// comment would pass the limit. Nothing is written.
	plan_description_to_comments : function (description) {
		let field = moncycle_store.description_field[description.type];
		let joiner = moncycle_store.comment_joiner;
		let plan = {change : [], kept : [], too_long : []};
		Object.keys(moncycle_store.days).sort().forEach(function (date) {
			let day = moncycle_store.days[date];
			if (!(day[field] || []).includes(description.name)) return;
			let comment = day.comment || "";
			let items = joiner + comment.split("\n").map(function (line) { return line.trim(); }).join(joiner) + joiner;
			if (items.includes(joiner + description.name + joiner)) plan.kept.push(date);
			else {
				let joined = comment === "" ? description.name : comment + joiner + description.name;
				if ([...joined].length > moncycle_store.comment_max_chars) plan.too_long.push(date);
				else plan.change.push({date : date, comment : joined});
			}
		});
		return plan;
	},
	// The `change` of a plan, written: each day goes in the copy at once and in the queue, like any write of a day.
	queue_comments : function (change, last_write_client_utc) {
		change.forEach(function (one) {
			let day = Object.assign({}, moncycle_store.days[one.date], {comment : one.comment});
			moncycle_store.queue_day(moncycle_store.body_of_day(day, last_write_client_utc));
		});
	},

	// Merging a description into another: every day that carries `source` carries `target` instead (in the list of the target's type),
	// the other keywords of the day untouched. Nothing is written. `change` is {date, fields: {listName: [names]}}.
	plan_description_merge : function (source, target) {
		let from_field = moncycle_store.description_field[source.type];
		let to_field = moncycle_store.description_field[target.type];
		let change = [];
		Object.keys(moncycle_store.days).sort().forEach(function (date) {
			let day = moncycle_store.days[date];
			if (!(day[from_field] || []).includes(source.name)) return;
			let fields = {};
			fields[from_field] = day[from_field].filter(function (name) { return name !== source.name; });
			let to_list = fields[to_field] || (day[to_field] || []).slice();
			if (!to_list.includes(target.name)) to_list.push(target.name);
			fields[to_field] = to_list;
			change.push({date : date, fields : fields});
		});
		return change;
	},
	// The `change` of a merge plan, written like any write of a day.
	queue_merge : function (change, last_write_client_utc) {
		change.forEach(function (one) {
			let day = Object.assign({}, moncycle_store.days[one.date], one.fields);
			moncycle_store.queue_day(moncycle_store.body_of_day(day, last_write_client_utc));
		});
	},

	// Sends the queue: the descriptions first, one at a time (a day sent after them finds them there), then the changes of cycles, one at a
	// time in the order made (a day sent after them carries its first day as they left it), then the days, a few at a
	// time. Resolves when nothing is left to send. Rejects when something is left that a later try can mend, and a retry is planned:
	// no answer at all stops the pass (the network is down), but a server that fails on one day (an error page, a 5xx) does not hold
	// back the others. A day answered 412 leaves the queue for the conflicts: the others go on.
	flush : function () {
		if (moncycle_store.expired) return Promise.reject();
		if (!moncycle_store.flushing) {
			moncycle_store.flushing = moncycle_store.flush_queue().finally(function () {
				moncycle_store.flushing = null;
				moncycle_store.emit_status();
			});
			moncycle_store.emit_status();
		}
		return moncycle_store.flushing;
	},
	flush_queue : async function () {
		if (!(await moncycle_store.check_compat())) return;
		let failed = {};   // what the server could not take in this pass: a date, or "description:" and a name
		let failure = null;
		let stop = false;  // no answer: the network is down, nothing more is tried in this pass
		// a failure a later try can mend (else the error is null: the caller handles it)
		const failed_once = function (key, jqXHR) {
			let error = moncycle_store.error_of(jqXHR);
			moncycle_store.error = error;
			failure = jqXHR;
			failed[key] = true;
			if (error.kind == "network") stop = true;
		};

		while (!stop) {
			let description = moncycle_store.pending_descriptions.find(function (queued) { return !(("description:" + queued.name) in failed); });
			if (description === undefined) break;
			try { moncycle_store.description_sent(description, await moncycle_store.send_description(description)); }
			catch (jqXHR) {
				if (moncycle_store.expired || moncycle_store.is_unauthorized(jqXHR)) throw jqXHR;
				let error = moncycle_store.error_of(jqXHR);
				if (error.kind == "rejected") {
					await moncycle_store.description_rejected(description, error);
					await moncycle_store.reload_stale().catch(function () { });
				}
				else failed_once("description:" + description.name, jqXHR);
			}
		}

		while (!stop) {
			let change = moncycle_store.pending_cycles.find(function (queued) { return !(("cycle:" + queued.id) in failed); });
			if (change === undefined) break;
			try { moncycle_store.cycle_sent(change, await moncycle_store.send_cycle(change)); }
			catch (jqXHR) {
				if (moncycle_store.expired || moncycle_store.is_unauthorized(jqXHR)) throw jqXHR;
				let error = moncycle_store.error_of(jqXHR);
				let current = moncycle_store.cycle_mismatch_of(jqXHR);
				// (a 412 without the cycle: it is read; the change is never dropped for want of it)
				if (!current && jqXHR.status == 412) current = await moncycle_store.request("GET", moncycle_config.api_url("/cycle/" + encodeURIComponent(change.id))).then(function (ret) { return ret && ret.data; }, function () { return null; });
				if (current) moncycle_store.cycle_mismatch(change, current);
				else if (jqXHR.status == 412) failed_once("cycle:" + change.id, jqXHR);
				else if (error.kind == "rejected") await moncycle_store.cycle_rejected(change, jqXHR);
				else failed_once("cycle:" + change.id, jqXHR);
			}
		}

		let sending = {};  // the dates on their way: one write of a day at a time
		let fatal = null;  // the end of the session
		// (a day whose cycle's release did not go waits for it: sent before it, it would be refused and dropped)
		let held_back = moncycle_store.released_dates();
		const next = function () {
			return Object.keys(moncycle_store.pending).find(function (date) { return !(date in failed) && !(date in sending) && !held_back.includes(date); });
		};
		const worker = async function () {
			while (!stop && !fatal) {
				let date = next();
				if (date === undefined) return;
				let entry = moncycle_store.pending[date];
				sending[date] = true;
				try { moncycle_store.sent(date, entry, await moncycle_store.send(date, entry)); }
				catch (jqXHR) {
					if (moncycle_store.expired || moncycle_store.is_unauthorized(jqXHR)) { fatal = jqXHR; return; }
					let error = moncycle_store.error_of(jqXHR);
					let current = moncycle_store.mismatch_of(jqXHR);
					// (a 412 without the day: it is read; the change is never dropped for want of it)
					if (!current && jqXHR.status == 412) current = await moncycle_store.request("GET", moncycle_config.api_url("/day/" + encodeURIComponent(date))).then(function (ret) { return ret && ret.data; }, function () { return null; });
					if (current) moncycle_store.mismatch(date, entry, current);
					else if (jqXHR.status == 412) failed_once(date, jqXHR);
					else if (error.kind == "rejected") {
						moncycle_store.rejected(date, entry, error);
						await moncycle_store.reload_stale().catch(function () { });
					}
					else failed_once(date, jqXHR);
				}
				finally { delete sending[date]; }
			}
		};
		let workers = [];
		for (let i = 0; i < moncycle_store.flush_concurrency; i++) workers.push(worker());
		await Promise.all(workers);
		if (fatal) throw fatal;
		if (failure) {
			// (a day sent after the failure cleared the error: something is still waiting, so it is shown again)
			moncycle_store.error = moncycle_store.error_of(failure);
			moncycle_store.plan_retry();
			throw failure;
		}
	},
	// A write of a day names the revision its change was based on (If-Match: "7"; "0": a day the copy believes has no row). An entry queued
	// by a version of the app before revisions has none, and is sent as that version sent it.
	send : function (date, entry) {
		let url = moncycle_config.api_url("/day/" + encodeURIComponent(date));
		let headers = Number.isInteger(entry.base) && entry.base >= 0 ? {"If-Match" : '"' + entry.base + '"'} : {};
		if (entry.op == "delete") {
			return moncycle_store.request_answer("DELETE", url + (entry.lastWriteClientUtc ? "?lastWriteClientUtc=" + encodeURIComponent(entry.lastWriteClientUtc) : ""), undefined, headers);
		}
		return moncycle_store.request_answer("POST", url, entry.body, headers);
	},
	send_description : function (entry) {
		return moncycle_store.request("POST", moncycle_config.api_url("/description"), {name : entry.name, type : entry.type, lastWriteClientUtc : entry.lastWriteClientUtc});
	},
	// The revision a write left: the `revision` of the day answered, else the ETag ("7"); null when the answer gives none.
	revision_answered : function (answer) {
		let data = answer && answer.json && answer.json.data;
		if (data && Number.isInteger(data.revision)) return data.revision;
		let tag = answer && answer.headers && answer.headers.get ? answer.headers.get("ETag") : null;
		let match = /^"(0|[1-9][0-9]*)"$/.exec(tag || "");
		return match ? parseInt(match[1]) : null;
	},
	// The server took a write: the copy gets the day as the server stored it (its texts cleaned, its labels in lower case, its new
	// revision). Unless the user wrote that day again meanwhile: then the queue holds a newer entry, the copy is newer than this answer,
	// and the newer change is based on what this write left.
	sent : function (date, entry, answer) {
		moncycle_store.retry_count = 0;
		moncycle_store.error = null;
		let revision = moncycle_store.revision_answered(answer);
		let data = answer && answer.json && answer.json.data;
		let newer = moncycle_store.pending[date];
		if (newer !== entry) {
			if (newer && revision !== null && Number.isInteger(newer.base)) {
				newer.base = revision;
				moncycle_store.write(moncycle_store.keys.pending, moncycle_store.pending);
			}
			moncycle_store.set_revision(date, revision);
			return;
		}
		delete moncycle_store.pending[date];
		moncycle_store.write(moncycle_store.keys.pending, moncycle_store.pending);
		moncycle_store.touched[date] = true;
		let before = JSON.stringify(moncycle_store.days[date]);
		if (entry.op == "put" && data) moncycle_store.set_day(data);
		else if (entry.op == "delete" && revision !== null) moncycle_store.set_day(Object.assign(moncycle_store.blank_day(date), {revision : revision}));
		else if (!moncycle_store.stale.includes(date)) {
			// no day and no revision in the answer: the copy does not know which version the server holds
			moncycle_store.stale.push(date);
			moncycle_store.write(moncycle_store.keys.stale, moncycle_store.stale);
		}
		if (moncycle_store.edit_base[date] !== undefined && revision !== null) moncycle_store.edit_base[date] = revision;
		if (before !== JSON.stringify(moncycle_store.days[date])) moncycle_store.emit("changed", {days : [date], descriptions : false, account : false, source : "server"});
		moncycle_store.emit("sent", {date : date});
		moncycle_store.emit_status();
	},

	/* -----------------------------------------------------------------------
	** CONFLICTS: a day someone else changed since this change was based on it
	** ====================================================================== */
	// The day as the server holds it now, from a 412 revision_mismatch; null for any other failure.
	mismatch_of : function (jqXHR) {
		let error = (jqXHR && jqXHR.responseJSON || {}).error || {};
		if (jqXHR.status != 412 || error.code !== "revision_mismatch") return null;
		let current = (error.details || {}).current;
		return current && typeof current === "object" ? current : null;
	},
	// A write answered 412: nothing was written. The latest change of the day (the user may have written it again meanwhile, on the same
	// base) leaves the queue. When it holds what the server holds, there is nothing to choose: the copy takes the server's day. Else the day
	// is to check: the user's version stays in the copy, both are kept in the conflicts until the user chooses.
	mismatch : function (date, entry, current) {
		let latest = moncycle_store.pending[date] || entry;
		delete moncycle_store.pending[date];
		moncycle_store.write(moncycle_store.keys.pending, moncycle_store.pending);
		let server = Object.assign({}, current, {date : date});
		let change = Object.assign({}, latest);
		delete change.base;
		if (same_day(moncycle_store.local_day(change, date, server.revision), server)) {
			moncycle_store.take_server_days([server]);
			moncycle_store.emit("sent", {date : date});
			moncycle_store.emit_status();
			return;
		}
		moncycle_store.conflicts[date] = {date : date, local : change, server : server};
		moncycle_store.write(moncycle_store.keys.conflicts, moncycle_store.conflicts);
		moncycle_store.emit_conflicts([date]);
	},
	// The days of the server go in the copy, with what follows from them (the lists of the account, the places in the cycles).
	take_server_days : function (days) {
		if (!days.length) return;
		let changed = [];
		days.forEach(function (day) {
			let before = JSON.stringify(moncycle_store.days[day.date]);
			moncycle_store.set_day(day);
			if (moncycle_store.edit_base[day.date] !== undefined) moncycle_store.edit_base[day.date] = moncycle_store.revision_of(day.date);
			if (before !== JSON.stringify(moncycle_store.days[day.date])) changed.push(day.date);
		});
		let account = false;
		if (moncycle_store.account) {
			let lists = moncycle_store.lists_stamp();
			moncycle_store.days_to_cycles(days.map(function (day) { return day.date; }));
			account = lists !== moncycle_store.lists_stamp();
			moncycle_store.recompute_cycles().forEach(function (date) { if (!changed.includes(date)) changed.push(date); });
		}
		if (changed.length || account) moncycle_store.emit("changed", {days : changed, descriptions : false, account : account, cycles : account, source : "server"});
	},
	// The conflicts, oldest date first: [{date, local: the Day of this device, server: the Day of the server, local_written, server_written}].
	conflict_list : function () {
		return Object.keys(moncycle_store.conflicts).sort().map(function (date) {
			let conflict = moncycle_store.conflicts[date];
			let local = moncycle_store.local_day(conflict.local, date, conflict.server.revision);
			return {
				date : date,
				local : local,
				server : conflict.server,
				local_written : local.lastWriteClientUtc || null,
				server_written : conflict.server.lastWriteClientUtc || conflict.server.lastWriteDb || null,
			};
		});
	},
	// "Keep my version" for these dates: each change goes back in the queue, written over the server's version the user saw (If-Match: its
	// revision). Another 412 puts the day back in the conflicts with the newer version: it is never sent again by itself.
	keep_mine : function (dates) {
		let done = [];
		dates.forEach(function (date) {
			let conflict = moncycle_store.conflicts[date];
			if (!conflict) return;
			let revision = Number.isInteger(conflict.server.revision) ? conflict.server.revision : 0;
			moncycle_store.pending[date] = Object.assign({}, conflict.local, {base : revision});
			delete moncycle_store.conflicts[date];
			moncycle_store.set_revision(date, revision);
			done.push(date);
		});
		if (!done.length) return 0;
		moncycle_store.write(moncycle_store.keys.pending, moncycle_store.pending);
		moncycle_store.write(moncycle_store.keys.conflicts, moncycle_store.conflicts);
		moncycle_store.emit_conflicts(done);
		moncycle_store.flush().catch(function () { });
		return done.length;
	},
	// "Keep the server's version" for these dates: the change of this device is dropped, the copy takes the server's day.
	keep_server : function (dates) {
		let days = [];
		dates.forEach(function (date) {
			let conflict = moncycle_store.conflicts[date];
			if (!conflict) return;
			delete moncycle_store.conflicts[date];
			days.push(Object.assign({}, conflict.server, {date : date}));
		});
		if (!days.length) return 0;
		moncycle_store.write(moncycle_store.keys.conflicts, moncycle_store.conflicts);
		moncycle_store.take_server_days(days);
		moncycle_store.emit_conflicts(days.map(function (day) { return day.date; }));
		return days.length;
	},
	// The server created a description made here: it is in its list from now on, not in the queue.
	description_sent : function (entry, answer) {
		moncycle_store.retry_count = 0;
		moncycle_store.error = null;
		moncycle_store.unqueue_description(entry);
		if (answer && answer.data && !moncycle_store.descriptions.some(function (known) { return known.name === answer.data.name; })) {
			let description = {id : answer.data.id, name : answer.data.name, type : answer.data.type, useCount : 0};
			moncycle_store.descriptions.push(description);
			moncycle_store.created.push(description);
			moncycle_store.write(moncycle_store.keys.descriptions, moncycle_store.descriptions);
		}
		moncycle_store.emit("changed", {days : [], descriptions : true, account : false, source : "server"});
		moncycle_store.emit_status();
	},
	unqueue_description : function (entry) {
		let at = moncycle_store.pending_descriptions.indexOf(entry);
		if (at >= 0) moncycle_store.pending_descriptions.splice(at, 1);
		moncycle_store.write(moncycle_store.keys.pending_descriptions, moncycle_store.pending_descriptions);
	},
	// The server refused a description made here. A name that is taken is not a failure: the server has it (another
	// device made it, or a day carried it by name), its list is read again. Anything else is dropped, and said.
	description_rejected : async function (entry, error) {
		moncycle_store.unqueue_description(entry);
		if (error.code == "duplicate_name") {
			await moncycle_store.reload_descriptions().catch(function () { });
			moncycle_store.emit("changed", {days : [], descriptions : true, account : false, source : "server"});
			moncycle_store.emit_status();
			return;
		}
		moncycle_store.error = {kind : "rejected", code : error.code, message : error.message, date : null};
		moncycle_store.emit("changed", {days : [], descriptions : true, account : false, source : "server"});
		moncycle_store.emit("failed", {date : null, message : error.message, issues : []});
		moncycle_store.emit_status();
	},
	reload_descriptions : async function () {
		let answer = await moncycle_store.request("GET", moncycle_config.api_url("/description"));
		moncycle_store.descriptions = answer.data || [];
		moncycle_store.write(moncycle_store.keys.descriptions, moncycle_store.descriptions);
	},
	// The server refused a write for good (the day it was given cannot be stored): the change is dropped,
	// the page is told why, and the day is downloaded again: the server holds something else than the copy.
	// 409 cycle_has_content: the write would have deleted the cycle that starts on the day, which has a comment (details.cycle):
	// the cycle is back in the copy, and the page says why (the user deletes the cycle first); it is no failure of the sync.
	rejected : function (date, entry, error) {
		if (moncycle_store.pending[date] === entry) {
			delete moncycle_store.pending[date];
			moncycle_store.write(moncycle_store.keys.pending, moncycle_store.pending);
			if (!moncycle_store.stale.includes(date)) moncycle_store.stale.push(date);
			moncycle_store.write(moncycle_store.keys.stale, moncycle_store.stale);
		}
		let message = error.issues.length ? error.issues.map(function (issue) { return issue.message; }).join(" ") : error.message;
		let cycle = error.code === "cycle_has_content" && error.details && error.details.cycle && typeof error.details.cycle === "object" ? error.details.cycle : null;
		if (cycle) moncycle_store.take_server_cycle(cycle);
		else moncycle_store.error = {kind : "rejected", code : error.code, message : message, date : date};
		moncycle_store.emit("failed", {date : date, message : message, issues : error.issues, code : error.code, cycle : cycle});
		moncycle_store.emit_status();
	},
	// Downloads again the days whose copy is wrong (GET /api/v3/day/{date}); one written here again meanwhile is newer, and one to check
	// keeps the user's version. One run at a time (the writes of days go a few at a time): a date added meanwhile is in its loop.
	reload_stale : function () {
		if (!moncycle_store.reloading) {
			moncycle_store.reloading = moncycle_store.reload_stale_run().finally(function () { moncycle_store.reloading = null; });
		}
		return moncycle_store.reloading;
	},
	reload_stale_run : async function () {
		while (moncycle_store.stale.length) {
			let date = moncycle_store.stale[0];
			if (!moncycle_store.pending[date] && !moncycle_store.conflicts[date]) {
				let answer = await moncycle_store.request("GET", moncycle_config.api_url("/day/" + encodeURIComponent(date)));
				let before = JSON.stringify(moncycle_store.days[date]);
				moncycle_store.set_day(answer.data || moncycle_store.blank_day(date));
				let followed = moncycle_store.follow_day(date);
				if (before !== JSON.stringify(moncycle_store.days[date]) || followed.account) {
					moncycle_store.emit("changed", {days : followed.days, descriptions : false, account : followed.account, cycles : followed.account, source : "server"});
				}
			}
			moncycle_store.stale.shift();
			moncycle_store.write(moncycle_store.keys.stale, moncycle_store.stale);
		}
	},
	// The user has read the failure shown: it is not shown any more (the next failure is).
	dismiss_error : function () {
		moncycle_store.error = null;
		moncycle_store.emit_status();
	},
	plan_retry : function () {
		clearTimeout(moncycle_store.retry_timer);
		let delays = moncycle_store.retry_delays;
		let delay = delays[Math.min(moncycle_store.retry_count++, delays.length - 1)];
		moncycle_store.retry_timer = setTimeout(function () { moncycle_store.wake(true); }, delay);
	},

	/* -----------------------------------------------------------------------
	** SYNC
	** ====================================================================== */
	// Sends what waits, then fetches what changed. Resolves with what the answer changed in the copy.
	// A sync already running is the one returned.
	sync : function () {
		if (moncycle_store.expired) return Promise.reject();
		if (!moncycle_store.syncing) {
			moncycle_store.syncing = moncycle_store.check_compat()
				.then(function (compatible) {
					if (!compatible) return {days : [], descriptions : false, account : false};
					return moncycle_store.flush()
						.then(moncycle_store.reload_stale)
						.then(moncycle_store.check_version)
						.then(moncycle_store.pull_account)
						.then(moncycle_store.pull);
				})
				.catch(function (jqXHR) {
					if (jqXHR && jqXHR.status !== undefined && !moncycle_store.is_unauthorized(jqXHR)) moncycle_store.error = moncycle_store.error_of(jqXHR);
					throw jqXHR;
				})
				.finally(function () {
					moncycle_store.syncing = null;
					moncycle_store.emit_status();
				});
			moncycle_store.emit_status();
		}
		return moncycle_store.syncing;
	},

	// The copy was downloaded by an app that is not this one any more? Then it goes, and the page
	// is loaded again, so that the new code reads a new copy. The first time there is nothing to compare.
	check_version : function () {
		if (moncycle_store.checked_version) return Promise.resolve();
		return moncycle_store.request("GET", moncycle_config.api_url("/server_info")).then(function (ret) {
			moncycle_store.checked_version = true;
			let info = ret.data || {};
			moncycle_store.set_news_url(info.newsUrl || null);
			let comment_max = info.limits && info.limits.dayCommentMaxChars;
			if (Number.isInteger(comment_max) && comment_max > 0) moncycle_store.comment_max_chars = comment_max;
			let limits = info.limits || {};
			if (Number.isInteger(limits.cycleCommentMaxChars) && limits.cycleCommentMaxChars > 0) moncycle_store.cycle_comment_max_chars = limits.cycleCommentMaxChars;
			let stamp = [moncycle_store.schema, info.appVersion, (moncycle_store.webapp_version || {}).version].join("/");
			let known = device.storage.getItem(moncycle_store.keys.version);
			if (known === stamp) return;
			if (known !== null) {
				moncycle_store.wipe_data(true);
				moncycle_store.show_unsent();
			}
			try { device.storage.setItem(moncycle_store.keys.version, stamp); } catch (e) { }
			if (known === null) return;
			window.location.reload();
			return new Promise(function () { });
		}, function (jqXHR) {
			// no answer: the version is checked at the next sync
			if (moncycle_store.is_unauthorized(jqXHR)) throw jqXHR;
		});
	},
	// version.json, the web app's own file (never the API's): read once per page load; null when it cannot be read.
	load_webapp : function () {
		if (!moncycle_store.webapp) {
			moncycle_store.webapp = fetch("version.json", {cache : "no-store", credentials : "omit"})
				.then(function (response) { return response.ok ? response.json() : null; })
				.catch(function () { return null; })
				.then(function (webapp) { moncycle_store.webapp_version = webapp; return webapp; });
		}
		return moncycle_store.webapp;
	},
	// Is the API in the range of generations this web app declares (version.json, `api`)? Resolves true or false, never rejects. A
	// generation that cannot be read, or an API that does not answer, is no reason to block: true, and the next sync asks again.
	// Out of the range: nothing is sent, the queue and the copy are left as they are, and the page is told ("incompatible").
	check_compat : function () {
		if (moncycle_store.blocked) return Promise.resolve(false);
		if (!moncycle_store.compat) {
			moncycle_store.compat = Promise.all([
				moncycle_store.load_webapp(),
				moncycle_store.request("GET", moncycle_config.api_url("/server_info")).catch(function () { return null; }),
			]).then(function (answers) {
				let webapp = answers[0];
				let api = answers[1] && answers[1].data ? answers[1].data.appVersion : null;
				if (!webapp || api === null || api === undefined) {
					moncycle_store.compat = null;
					return true;
				}
				let verdict = moncycle_compat.check(webapp.api, String(api));
				if (verdict === "unknown") console.warn("The generation of the API (" + api + ") or the range of this web app cannot be read: carrying on.");
				if (verdict !== "incompatible") return true;
				moncycle_store.blocked = {webapp : webapp.version, api : String(api), range : webapp.api};
				moncycle_store.emit("incompatible", moncycle_store.blocked);
				return false;
			});
		}
		return moncycle_store.compat;
	},
	// Where the news come from (server_info): kept in the account of the copy, which the page draws from.
	set_news_url : function (url) {
		moncycle_store.news_url = url;
		if (moncycle_store.account && moncycle_store.account.newsUrl !== url) {
			moncycle_store.account.newsUrl = url;
			moncycle_store.write(moncycle_store.keys.account, moncycle_store.account);
		}
	},

	// The value of an optional setting of the account (settings[name].value: the default when it is not set)
	setting : function (name) {
		return account_setting(moncycle_store.account, name);
	},
	// A setting changed here, before the server has answered: `value` null puts it back to its default. Returns the setting as it was, for
	// `restore_setting` when the server refuses.
	set_setting : function (name, value) {
		if (!moncycle_store.account) return undefined;
		const settings = moncycle_store.account.settings = moncycle_store.account.settings || {};
		const before = settings[name];
		const standard = before && before.default !== undefined ? before.default : SETTING_DEFAULTS[name];
		settings[name] = value === null ? {value : standard, isSet : false, default : standard} : {value : value, isSet : true, default : standard};
		moncycle_store.write(moncycle_store.keys.account, moncycle_store.account);
		moncycle_store.emit("changed", {days : [], descriptions : false, account : true, source : "local"});
		return before;
	},
	restore_setting : function (name, before) {
		if (!moncycle_store.account || !moncycle_store.account.settings) return;
		if (before === undefined) delete moncycle_store.account.settings[name]; else moncycle_store.account.settings[name] = before;
		moncycle_store.write(moncycle_store.keys.account, moncycle_store.account);
		moncycle_store.emit("changed", {days : [], descriptions : false, account : true, source : "local"});
	},
	// The account as a POST /account answered it (the whole account): it replaces the copy's, which keeps its lists and the news address.
	// The ETag is dropped, the next read of the account is a full one. (A change of the type moves the current cycle's too: the page reads
	// it again, reload_cycle, from meta.currentCycleUpdated.)
	account_saved : function (data) {
		if (!moncycle_store.account || !data) return;
		const old = moncycle_store.account;
		moncycle_store.account = Object.assign({}, data, {
			allCyclesFirstDay : starts_of(moncycle_store.cycles),
			allObservationPausedDates : old.allObservationPausedDates || [],
			newsUrl : old.newsUrl,
		});
		moncycle_store.account_etag = null;
		moncycle_store.erase(moncycle_store.keys.account_etag);
		moncycle_store.write(moncycle_store.keys.account, moncycle_store.account);
		moncycle_store.emit("changed", {days : [], descriptions : false, account : true, source : "local"});
	},

	// The account (GET /api/v3/account) before the timeline: the settings, and the ETag that makes the next time a 304 when nothing changed.
	// The copy keeps the lists the timeline brings (merge) and the address of the news.
	pull_account : function () {
		let known = moncycle_store.account && moncycle_store.account_etag;
		return send("GET", moncycle_config.api_url("/account"), {
			headers : known ? {"If-None-Match" : moncycle_store.account_etag} : {},
			timeout : moncycle_store.request_timeout,
		}).then(function (answer) {
			let ret = answer.json;
			if (answer.status == 304 || !ret || !ret.data) return false;
			let before = JSON.stringify(moncycle_store.account);
			let old = moncycle_store.account || {};
			moncycle_store.account = Object.assign({}, ret.data, {
				allCyclesFirstDay : starts_of(moncycle_store.cycles),
				allObservationPausedDates : old.allObservationPausedDates || [],
				newsUrl : moncycle_store.news_url,
			});
			moncycle_store.account_etag = answer.headers.get("ETag");
			moncycle_store.write(moncycle_store.keys.account, moncycle_store.account);
			moncycle_store.write(moncycle_store.keys.account_etag, moncycle_store.account_etag);
			let changed = before !== JSON.stringify(moncycle_store.account);
			if (changed) moncycle_store.emit("changed", {days : [], descriptions : false, account : true, source : "sync"});
			return changed;
		}, function (failure) {
			if (moncycle_store.is_unauthorized(failure)) moncycle_store.expire_session();
			throw failure;
		});
	},
	// The timeline since the cursor kept (none: from the start), in one answer.
	pull : async function () {
		moncycle_store.touched = {};
		moncycle_store.created = [];
		moncycle_store.cycles_touched = {};
		// the first sync has no cursor: the server then reads from the start
		let query = moncycle_store.last_sync ? "?since=" + encodeURIComponent(moncycle_store.last_sync) : "";
		let ret = await moncycle_store.request("GET", moncycle_config.api_url("/timeline_sync") + query);
		let changes = moncycle_store.merge(ret.data);
		moncycle_store.error = null;
		moncycle_store.last_pull = Date.now();
		moncycle_store.last_sync = ret.data.syncTimestamp;
		if (!moncycle_store.storage_failed) moncycle_store.write(moncycle_store.keys.last_sync, moncycle_store.last_sync);
		if (changes.days.length || changes.descriptions || changes.account || changes.cycles) moncycle_store.emit("changed", Object.assign(changes, {source : "sync"}));
		return changes;
	},

	// Puts an answer of GET /api/v3/timeline_sync in the copy, by replacing: an answer merged twice, or a day received
	// again, changes nothing. A day written here since the request left, or still waiting to be sent, is
	// kept as it is: it is newer than the answer, and about to reach the server.
	// A day to check is not touched either: the answer is the server's side of the conflict, which the user will see (it does not settle it).
	merge : function (data) {
		let changes = {days : [], descriptions : false, account : false, cycles : false};
		let checked = [];

		(data.days || []).forEach(function (day) {
			let conflict = moncycle_store.conflicts[day.date];
			if (conflict) {
				if ((day.revision ?? 0) >= (conflict.server.revision ?? 0) && JSON.stringify(day) !== JSON.stringify(conflict.server)) {
					conflict.server = day;
					checked.push(day.date);
				}
				return;
			}
			if (moncycle_store.pending[day.date] || moncycle_store.touched[day.date]) return;
			let before = JSON.stringify(moncycle_store.days[day.date]);
			moncycle_store.set_day(day);
			if (before !== JSON.stringify(moncycle_store.days[day.date])) changes.days.push(day.date);
		});

		if (data.descriptions) {
			// the answer does not know the descriptions the server created since the request left
			let received = data.descriptions.concat(moncycle_store.created.filter(function (made) {
				return !data.descriptions.some(function (known) { return known.name === made.name; });
			}));
			if (JSON.stringify(received) !== JSON.stringify(moncycle_store.descriptions)) {
				moncycle_store.descriptions = received;
				moncycle_store.write(moncycle_store.keys.descriptions, received);
				changes.descriptions = true;
			}
		}

		// the cycles come whole, like the descriptions (their first days are allCyclesFirstDay); the pauses too. The answer does not know
		// the days and the cycles written here since: the lists agree with them (merge_cycles).
		if (Array.isArray(data.cycles) && moncycle_store.account) {
			let before = JSON.stringify(moncycle_store.account);
			moncycle_store.account.allObservationPausedDates = (data.allObservationPausedDates || []).slice();
			let merged = moncycle_store.merge_cycles(data.cycles);
			merged.days.forEach(function (date) { if (!changes.days.includes(date)) changes.days.push(date); });
			changes.cycles = merged.cycles;
			if (merged.cycles || before !== JSON.stringify(moncycle_store.account)) changes.account = true;
			moncycle_store.write(moncycle_store.keys.account, moncycle_store.account);
		}

		// and the days of the answer, which do not know about those, are put back in their cycle
		if (moncycle_store.account && (moncycle_store.pending_count() || moncycle_store.conflict_count() || Object.keys(moncycle_store.touched).length)) {
			moncycle_store.recompute_cycles().forEach(function (date) {
				if (!changes.days.includes(date)) changes.days.push(date);
			});
		}

		if (checked.length) {
			moncycle_store.write(moncycle_store.keys.conflicts, moncycle_store.conflicts);
			moncycle_store.emit_conflicts(checked);
		}
		return changes;
	},
};

moncycle_store.on("incompatible", show_notice);
