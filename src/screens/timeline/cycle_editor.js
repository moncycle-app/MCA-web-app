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

/* A cycle of the timeline: its title, its comment, its first day and its type (introduction, section 7 of the API: only the current cycle's
** type can change, a finished one keeps its own), and its deletion. Two forms of timeline.html (#ce_form, #ce_delete) carry the data, the
** cycle's id and the revision the change is based on in hidden fields; their submit queues the change in the store (js/model/store.js),
** which sends it with If-Match. Also the notice that says why a write of a cycle, or of its first day, was refused. Texts go in with
** textContent or .value only. */
import { moncycle_store } from "../../js/model/store.js";
import * as dates from "../../js/model/dates.js";
import { t } from "../../js/core/i18n.js";
import { date_long } from "../../js/model/format.js";
import { by_id, field } from "../../js/core/dom.js";
import { stored_cycle_text } from "../../js/model/cycles.js";

// the cycle as the editor opened on it: what the form changes is compared with it
let opened = null;

// The id of a hidden field: a number of the server, or a local id ("local-...") for a cycle made here and not yet made by the server.
function id_of(value) {
	return /^[1-9][0-9]*$/.test(value) ? parseInt(value) : value;
}

// The first day a cycle can move to: after the first day of the cycle before it, before the first day of the next one (today for the latest).
export function start_bounds(cycle) {
	const starts = moncycle_store.cycles.map((other) => other.startDate).filter((start) => start !== cycle.startDate).sort();
	const before = starts.filter((start) => start < cycle.startDate).pop();
	const after = starts.find((start) => start > cycle.startDate);
	const today = dates.str(dates.now());
	return {
		min: before ? dates.add_days(before, 1) : "",
		max: after ? dates.add_days(after, -1) : (cycle.startDate > today ? cycle.startDate : today),
	};
}

// What the editor offers for a cycle: {editable: it can be written (it has an id, or its make waits in the queue), type: its type can
// change (the current cycle only)}.
export function editor_rules(cycle) {
	const editable = moncycle_store.is_editable(cycle);
	return {editable: editable, type: editable && !moncycle_store.is_finished(cycle)};
}

// The fields of the form that differ from the cycle it opened on, as POST /cycle/{id} takes them ("" empties a text).
export function changed_fields(form, cycle, type_open) {
	const fields = {};
	const title = form.elements["title"].value, comment = form.elements["comment"].value;
	if (stored_cycle_text(title) !== stored_cycle_text(cycle.title)) fields.title = title;
	if (stored_cycle_text(comment) !== stored_cycle_text(cycle.comment)) fields.comment = comment;
	const start = form.elements["startDate"].value;
	if (start && start !== cycle.startDate) fields.startDate = start;
	if (type_open) {
		const method = field(form, "method");
		const temperature = field(form, "temperatureTracking");
		if (method && method !== cycle.method) fields.method = method;
		if (temperature !== undefined && (temperature === "1") !== cycle.temperatureTracking) fields.temperatureTracking = temperature === "1";
	}
	return fields;
}

function say(text) {
	by_id("ce_msg").textContent = text;
}

export function open_cycle_editor(id) {
	const cycle = moncycle_store.cycle_by_id(id);
	if (!cycle) return;
	opened = Object.assign({}, cycle);
	const rules = editor_rules(cycle);
	const form = by_id("ce_form");
	const remove = by_id("ce_delete");
	form.reset();
	say("");
	[form, remove].forEach((one) => {
		one.elements["id"].value = String(cycle.id);
		one.elements["base"].value = String(cycle.revision ?? 0);
		one.elements["lastWriteClientUtc"].value = "";
	});
	by_id("ce_dates").textContent = t("timeline.cycle_edit_dates", {date: date_long(dates.parse(cycle.startDate))});
	form.elements["title"].value = cycle.title ?? "";
	form.elements["title"].maxLength = moncycle_store.cycle_title_max_chars;
	form.elements["comment"].value = cycle.comment ?? "";
	form.elements["comment"].maxLength = moncycle_store.cycle_comment_max_chars;
	const bounds = start_bounds(cycle);
	form.elements["startDate"].value = cycle.startDate;
	form.elements["startDate"].min = bounds.min;
	form.elements["startDate"].max = bounds.max;
	form.querySelectorAll("[name=method]").forEach((radio) => { radio.checked = radio.value === cycle.method; });
	form.querySelectorAll("[name=temperatureTracking]").forEach((radio) => { radio.checked = radio.value === (cycle.temperatureTracking ? "1" : "0"); });
	// a finished cycle keeps its type: the choice is not offered, it is said why
	by_id("ce_type").disabled = !rules.type;
	by_id("ce_type").hidden = rules.editable && !rules.type;
	by_id("ce_frozen").hidden = !(rules.editable && !rules.type);
	by_id("ce_not_yet").hidden = rules.editable;
	form.querySelectorAll("input:not([type=hidden]), textarea").forEach((one) => { if (!one.closest("#ce_type")) one.disabled = !rules.editable; });
	remove.querySelector("button").disabled = !rules.editable;
	by_id("cycle_editor").showModal();
}

export function close_cycle_editor() {
	opened = null;
	if (by_id("cycle_editor").open) by_id("cycle_editor").close();
}

function submit_cycle(event) {
	event.preventDefault();
	const form = event.currentTarget;
	const id = id_of(form.elements["id"].value);
	const cycle = moncycle_store.cycle_by_id(id);
	if (!cycle || !opened) return close_cycle_editor();
	form.elements["lastWriteClientUtc"].value = dates.now_in_utc();
	const fields = changed_fields(form, opened, !by_id("ce_type").disabled);
	if (!Object.keys(fields).length) return close_cycle_editor();
	const done = moncycle_store.queue_cycle_update(id, fields, form.elements["lastWriteClientUtc"].value, parseInt(form.elements["base"].value));
	if (done.exists !== undefined) {
		close_cycle_editor();
		show_cycle_exists(fields.startDate, done.exists);
	}
	else if (!done.ok) say(t("timeline.cycle_not_saved_yet"));
	else close_cycle_editor();
}

function delete_cycle(event) {
	event.preventDefault();
	const form = event.currentTarget;
	const id = id_of(form.elements["id"].value);
	const cycle = moncycle_store.cycle_by_id(id);
	if (!cycle) return close_cycle_editor();
	const date = date_long(dates.parse(cycle.startDate));
	// its title and its comment go with it: the question says so when it has some
	const question = cycle.title || cycle.comment ? t("timeline.cycle_delete_confirm_texts", {date: date}) : t("timeline.cycle_delete_confirm", {date: date});
	if (!window.confirm(question)) return;
	form.elements["lastWriteClientUtc"].value = dates.now_in_utc();
	moncycle_store.queue_cycle_delete(id, form.elements["lastWriteClientUtc"].value, parseInt(form.elements["base"].value));
	close_cycle_editor();
}

/* --- the notice of a refusal ----------------------------------------------------------------------------------------------------------- */
let notice_cycle = null;   // the id of the cycle its "Open the cycle" button opens

export function show_cycle_notice(text, open_id = null) {
	notice_cycle = open_id;
	by_id("cycle_notice_text").textContent = text;
	by_id("cycle_notice_open").hidden = open_id === null || !moncycle_store.cycle_by_id(open_id);
	by_id("cycle_notice").hidden = false;
}

// A day that starts a cycle with a title or a comment cannot stop being its first day (nor be cleared): the cycle is deleted first.
export function show_cycle_has_content(cycle) {
	show_cycle_notice(t("timeline.cycle_has_content", {date: date_long(dates.parse(cycle.startDate))}), cycle.id);
}
// A date that starts another cycle already (409 cycle_exists, or seen in the copy): that cycle can be opened.
export function show_cycle_exists(date, id) {
	const there = moncycle_store.cycle_by_id(id);
	const start = date || (there ? there.startDate : null);
	show_cycle_notice(start ? t("timeline.cycle_exists", {date: date_long(dates.parse(start))}) : t("timeline.cycle_exists_unknown"), there ? there.id : null);
}

// The server refused a write of a cycle (the store dropped the change and read the cycles again): why, in the user's words.
export function cycle_failed(detail) {
	switch (detail.code) {
		case "cycle_exists": return show_cycle_exists(null, (detail.details || {}).id ?? null);
		case "cycle_finished": return show_cycle_notice(t("timeline.cycle_finished"), moncycle_store.cycle_by_id(detail.id) ? detail.id : null);
		case "not_found": return show_cycle_notice(t("timeline.cycle_not_found"));
		case "stale_write": return show_cycle_notice(t("timeline.cycle_stale"), moncycle_store.cycle_by_id(detail.id) ? detail.id : null);
		default: return show_cycle_notice(t("timeline.cycle_refused", {message: detail.message || t("common.error_unknown")}));
	}
}

export function setup_cycle_editor(signal) {
	by_id("ce_form").addEventListener("submit", submit_cycle, {signal});
	by_id("ce_delete").addEventListener("submit", delete_cycle, {signal});
	by_id("ce_cancel").addEventListener("click", close_cycle_editor, {signal});
	by_id("cycle_editor").addEventListener("close", () => { opened = null; }, {signal});
	by_id("cycle_notice_close").addEventListener("click", () => { by_id("cycle_notice").hidden = true; }, {signal});
	by_id("cycle_notice_open").addEventListener("click", () => {
		by_id("cycle_notice").hidden = true;
		if (notice_cycle !== null) open_cycle_editor(notice_cycle);
	}, {signal});
}
