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

/* What a person does to a cycle of the timeline, from its options (the "⋯" of its heading) and in place:
**   - its note: the comment of the cycle, under its heading, a text field that looks like text; a focus edits it, leaving it saves it
**     (Escape gives the text back as it was);
**   - its first day, moved between the first days of the cycles around it;
**   - its deletion: only the cycle goes, its days stay (in the cycle before, or in none);
**   - the days left to fill in of a finished cycle, marked "not observed" (its form is drawn with the figures, cycle_view.js).
** Each is a form of the page: the cycle's id and the revision the change is based on are hidden fields, its submit queues the change in the
** store (js/model/store.js), which sends it with If-Match. The type of a cycle is changed in the settings only (the current cycle's follows
** the account's). Also the notice that says why a write of a cycle, or of its first day, was refused. Texts go in with textContent or
** .value only. */
import { moncycle_store } from "../../js/model/store.js";
import * as dates from "../../js/model/dates.js";
import { t } from "../../js/core/i18n.js";
import { date_compact, date_long } from "../../js/model/format.js";
import { by_id, delegate, el } from "../../js/core/dom.js";
import { stored_cycle_text, start_bounds as cycle_start_bounds, within_start_bounds } from "../../js/model/cycles.js";
import { cycle_stats, day_runs } from "../../js/model/cycle_stats.js";
import { close_cycle_options, open_cycle_options, refresh_open_cycle_stats, method_at } from "./cycle_view.js";
import { rebuild } from "./timeline.js";
import { state } from "./state.js";

// The id of a hidden field: a number of the server, or a local id ("local-...") for a cycle made here and not yet made by the server.
function id_of(value) {
	return /^[1-9][0-9]*$/.test(value) ? parseInt(value) : value;
}

// The first day a cycle can move to (start_bounds of js/model/cycles.js): after the first day of the cycle before it, before the first day of
// the next one (today for the latest), both of these excluded. The first cycle can move as early as wanted: the days it takes in are days to fill in.
export function start_bounds(cycle) {
	return cycle_start_bounds(moncycle_store.cycles, cycle, dates.str(dates.now()));
}
// The bounds in the user's words: "between ... and ...", or "... at the latest" for the first cycle; `refused` when a date is out of them
function bounds_text(bounds, refused = false) {
	const max = date_long(dates.parse(bounds.max));
	if (!bounds.min) return t(refused ? "timeline.cycle_move_out_range_max" : "timeline.cycle_move_range_max", {max});
	return t(refused ? "timeline.cycle_move_out_range" : "timeline.cycle_move_range", {min: date_long(dates.parse(bounds.min)), max});
}
// The field of the first day and its hint follow the bounds of the cycle as the copy has it now (a sync may have moved the cycles around
// it since the options opened); a date out of them is refused by the form, typed or picked.
function set_move_bounds(form, cycle) {
	const bounds = start_bounds(cycle);
	const input = form.elements["startDate"];
	if (bounds.min) input.min = bounds.min;
	else input.removeAttribute("min");
	input.max = bounds.max;
	form.querySelector(".cycle_move_hint").textContent = bounds_text(bounds);
	check_move_date(input, bounds);
	return bounds;
}
function check_move_date(input, bounds) {
	const value = input.value;
	input.setCustomValidity(!value || within_start_bounds(bounds, value) ? "" : bounds_text(bounds, true));
}

// Is there a cycle before this one? (its days join it when it is deleted)
export function has_previous_cycle(cycle) {
	return moncycle_store.cycles.some((other) => other.startDate < cycle.startDate);
}
// What a deletion of the cycle does to its days and its note, in the user's words: its days join the cycle before, or no cycle when it is
// the first one; its note goes with it.
function cycle_deletion_text(cycle) {
	const before = has_previous_cycle(cycle);
	const days = t(before ? "timeline.cycle_delete_days_previous" : "timeline.cycle_delete_days_none");
	return stored_cycle_text(cycle.comment) !== null ? days + " " + t("timeline.cycle_delete_note") : days;
}
// The question asked before a cycle is deleted (from its options, or by unticking "new cycle" on its first day)
export function cycle_delete_question(cycle) {
	return t("timeline.cycle_delete_confirm", {date: date_long(dates.parse(cycle.startDate))}) + " " + cycle_deletion_text(cycle);
}

// the hidden fields of a form about a cycle: its id, the revision the change is based on, the moment of the change (set on submit)
function cycle_fields(cycle) {
	return [
		el("input", {type: "hidden", name: "id", value: String(cycle.id)}),
		el("input", {type: "hidden", name: "base", value: String(cycle.revision ?? 0)}),
		el("input", {type: "hidden", name: "lastWriteClientUtc", value: ""}),
	];
}

/* --- the actions of a cycle, in its options ------------------------------------------------------------------------------------------- */
// The box of the actions, filled when the options open (fill_cycle_actions), from the cycle as it is then. `view` is "timeline" or "recap":
// the note is under the heading in the full view, and in the options in the compact one.
export function cycle_actions_box(start, view) {
	return el("div", {class: "cycle_actions", "data-start": start, "data-view": view});
}

export function fill_cycle_actions(box) {
	const cycle = moncycle_store.cycle_starting(box.dataset.start);
	box.replaceChildren();
	if (!cycle) return;
	// a cycle made by the write of its day has no id until the sync gives it: nothing can be written to it yet
	const editable = moncycle_store.is_editable(cycle);
	// a toolbar: quiet text buttons, the deletion apart at its end
	const row = el("div", {class: "cycle_actions_row", role: "toolbar", "aria-label": t("timeline.cycle_actions_label")});
	row.append(el("button", {type: "button", class: "cycle_note_button", "data-start": cycle.startDate, disabled: !editable,
		text: t(stored_cycle_text(cycle.comment) !== null ? "timeline.cycle_note_edit" : "timeline.cycle_note_add")}));
	row.append(el("button", {type: "button", class: "cycle_move_button", "aria-expanded": "false", disabled: !editable, text: t("timeline.cycle_move")}));
	row.append(el("form", {class: "cycle_delete_form", action: "api/v3/cycle", method: "post"}, ...cycle_fields(cycle),
		el("button", {type: "submit", class: "red", disabled: !editable, text: t("timeline.cycle_delete")})));
	const hint_id = "cycle_move_hint_" + box.dataset.view + "_" + cycle.startDate;
	const date_input = el("input", {type: "date", name: "startDate", required: true, "aria-describedby": hint_id});
	date_input.value = cycle.startDate;
	const move_form = el("form", {class: "cycle_move_form", action: "api/v3/cycle", method: "post", hidden: true}, ...cycle_fields(cycle),
		el("label", {}, el("span", {text: t("timeline.cycle_move_label")}), date_input),
		el("input", {type: "submit", class: "primary", value: t("timeline.cycle_move_submit")}),
		el("p", {class: "cycle_move_hint label_info", id: hint_id}));
	set_move_bounds(move_form, cycle);
	// the compact view has no note under the heading: its note is shown here, in the options
	if (box.dataset.view === "recap") box.append(cycle_note_node(cycle.startDate));
	box.append(row, move_form);
	if (!editable) box.append(el("p", {class: "label_info", text: t("timeline.cycle_not_saved_yet")}));
}

function toggle_move_form(event, button) {
	const form = button.closest(".cycle_actions").querySelector(".cycle_move_form");
	form.hidden = !form.hidden;
	button.setAttribute("aria-expanded", String(!form.hidden));
	if (form.hidden) return;
	const cycle = moncycle_store.cycle_by_id(id_of(form.elements["id"].value));
	if (cycle) set_move_bounds(form, cycle);
	form.elements["startDate"].focus();
}

// a date typed or picked out of the bounds is said at once, on the field
function input_move_date(event, input) {
	const form = input.form;
	const cycle = moncycle_store.cycle_by_id(id_of(form.elements["id"].value));
	if (!cycle) return;
	check_move_date(input, start_bounds(cycle));
	if (!input.validity.valid) input.reportValidity();
}

function submit_move(event) {
	const form = event.target;
	if (!form.matches(".cycle_move_form")) return;
	event.preventDefault();
	const id = id_of(form.elements["id"].value);
	const cycle = moncycle_store.cycle_by_id(id);
	const start = form.elements["startDate"].value;
	if (!cycle || !start || start === cycle.startDate) {
		close_cycle_options();
		return;
	}
	// the bounds again, from the copy as it is now: the form stays open with the reason when the date is out of them
	const bounds = set_move_bounds(form, cycle);
	if (!within_start_bounds(bounds, start)) {
		form.elements["startDate"].reportValidity();
		return;
	}
	form.elements["lastWriteClientUtc"].value = dates.now_in_utc();
	close_cycle_options();
	const done = moncycle_store.queue_cycle_update(id, {startDate: start}, form.elements["lastWriteClientUtc"].value, parseInt(form.elements["base"].value));
	if (done.exists !== undefined) show_cycle_exists(start, done.exists);
	else if (done.out_of_bounds) show_cycle_notice(bounds_text(done.out_of_bounds, true));
	else if (!done.ok) show_cycle_notice(t("timeline.cycle_not_saved_yet"));
}

function submit_delete(event) {
	const form = event.target;
	if (!form.matches(".cycle_delete_form")) return;
	event.preventDefault();
	const id = id_of(form.elements["id"].value);
	const cycle = moncycle_store.cycle_by_id(id);
	if (!cycle || !window.confirm(cycle_delete_question(cycle))) return;
	form.elements["lastWriteClientUtc"].value = dates.now_in_utc();
	close_cycle_options();
	if (!moncycle_store.queue_cycle_delete(id, form.elements["lastWriteClientUtc"].value, parseInt(form.elements["base"].value))) show_cycle_notice(t("timeline.cycle_not_saved_yet"));
}

// The question asked before marking the days left to fill in "not observed": their dates, one line per run of days in a row (day numbers
// of the cycle starting on `from`), the first RUNS_ASKED runs, then how many days are left out.
const RUNS_ASKED = 8;
export function not_observed_question(from, numbers) {
	const on = (n) => date_compact(dates.parse(dates.add_days(from, n - 1)), false);
	const runs = day_runs(numbers);
	const lines = runs.slice(0, RUNS_ASKED).map((run) => run.first == run.last
		? t("timeline.cycle_fill_not_observed_day", {day: t("timeline.stats_day", {n: run.first}), date: on(run.first)})
		: t("timeline.cycle_fill_not_observed_run", {days: t("timeline.stats_day_range", {first: run.first, last: run.last}), start: on(run.first), end: on(run.last), count: run.last - run.first + 1}));
	const more = runs.slice(RUNS_ASKED).reduce((sum, run) => sum + run.last - run.first + 1, 0);
	if (more) lines.push(t("timeline.cycle_fill_not_observed_more", {count: more}));
	return t("timeline.cycle_fill_not_observed_confirm", {count: numbers.length, days: lines.join("\n")});
}

// The days left to fill in of a finished cycle, marked "not observed": the dates are read from the copy when the form is sent (`from`, `to`).
function submit_not_observed(event) {
	const form = event.target;
	if (!form.matches(".cycle_not_observed_form")) return;
	event.preventDefault();
	const from = form.elements["from"].value, to = form.elements["to"].value;
	const numbers = cycle_stats(moncycle_store.days, from, to, method_at(from)).to_fill;
	if (!numbers.length || !window.confirm(not_observed_question(from, numbers))) return;
	const left = numbers.map((n) => dates.add_days(from, n - 1));
	form.elements["lastWriteClientUtc"].value = dates.now_in_utc();
	moncycle_store.queue_not_observed(left, form.elements["lastWriteClientUtc"].value);
	refresh_open_cycle_stats();
}

/* --- the note of a cycle, under its heading -------------------------------------------------------------------------------------------- */
// The note of a cycle in the full view: a form with one text field that looks like the text it holds; hidden when there is none (the
// "Add a note" of the options shows it). In the compact view it is drawn in the options.
export function cycle_note_node(start) {
	const cycle = moncycle_store.cycle_starting(start);
	// (no spelling marks on the text at rest: the field checks it while it is edited)
	const area = el("textarea", {name: "comment", class: "cycle_comment", rows: "1", autocapitalize: "off", spellcheck: "false",
		"aria-label": t("timeline.cycle_note_label"), placeholder: t("timeline.cycle_note_placeholder")});
	const form = el("form", {class: "cycle_note", "data-start": start, action: "api/v3/cycle", method: "post"},
		el("input", {type: "hidden", name: "id", value: ""}),
		el("input", {type: "hidden", name: "base", value: ""}),
		el("input", {type: "hidden", name: "lastWriteClientUtc", value: ""}),
		area);
	show_note(form, cycle);
	return form;
}

// A note drawn again from the copy, unless it is being edited
function show_note(form, cycle) {
	if (form.classList.contains("editing")) return;
	const text = (cycle && cycle.comment) || "";
	const area = form.elements["comment"];
	area.value = text;
	area.maxLength = moncycle_store.cycle_comment_max_chars;
	area.readOnly = !moncycle_store.is_editable(cycle);
	area.rows = Math.max(1, text.split("\n").length);
	form.hidden = text === "";
}
export function refresh_cycle_notes() {
	document.querySelectorAll(".cycle_note[data-start]").forEach((node) => show_note(node, moncycle_store.cycle_starting(node.dataset.start)));
}
// Is a note being edited? The timeline is not drawn again meanwhile (the text would go with it).
export function note_editing() {
	return document.querySelector(".cycle_note.editing") !== null;
}

// "Add a note" / "Edit the note" of the options: the field of the full view, focused, the cursor at the end
function focus_note(event, button) {
	// in the compact view the note is in the options themselves, which stay open; in the full view it is under the heading
	const in_options = button.closest(".cycle_actions").querySelector(".cycle_note");
	const form = in_options || document.querySelector(`#c-${button.dataset.start} .cycle_note`);
	if (!form) return;
	if (!in_options) close_cycle_options();
	form.hidden = false;
	const area = form.elements["comment"];
	area.focus();
	area.setSelectionRange(area.value.length, area.value.length);
}

function fit(area) {
	area.style.height = "auto";
	area.style.height = area.scrollHeight + "px";
}

function note_focused(event) {
	const area = event.target;
	if (!area.matches(".cycle_note textarea") || area.readOnly) return;
	const form = area.form;
	const cycle = moncycle_store.cycle_starting(form.dataset.start);
	if (!cycle) return;
	// the change is based on the cycle as it is when the editing starts
	form.elements["id"].value = String(cycle.id);
	form.elements["base"].value = String(cycle.revision ?? 0);
	form.dataset.before = area.value;
	form.classList.add("editing");
	area.spellcheck = true;
	fit(area);
}

function note_left(event) {
	const area = event.target;
	if (!area.matches(".cycle_note textarea")) return;
	const form = area.form;
	if (!form.classList.contains("editing")) return;
	form.requestSubmit();
	form.classList.remove("editing");
	area.spellcheck = false;
	area.style.height = "";
	delete form.dataset.before;
	refresh_cycle_notes();
	// the cycles moved while the note was edited: draw them again from the copy
	if (state.page_needs_reload && state.menu_opened_date === null) rebuild();
}

function note_key(event) {
	const area = event.target;
	if (!area.matches(".cycle_note textarea") || event.key !== "Escape") return;
	// Escape gives the text back as it was, nothing is saved
	area.value = area.form.dataset.before ?? area.value;
	area.blur();
}

function submit_note(event) {
	const form = event.target;
	if (!form.matches(".cycle_note")) return;
	event.preventDefault();
	const id = id_of(form.elements["id"].value);
	const cycle = moncycle_store.cycle_by_id(id);
	const comment = form.elements["comment"].value;
	if (!cycle || form.elements["comment"].readOnly || stored_cycle_text(comment) === stored_cycle_text(cycle.comment)) return;
	form.elements["lastWriteClientUtc"].value = dates.now_in_utc();
	// (no base: the copy's revision)
	const base = form.elements["base"].value === "" ? undefined : parseInt(form.elements["base"].value);
	const done = moncycle_store.queue_cycle_update(id, {comment: comment}, form.elements["lastWriteClientUtc"].value, base);
	if (!done.ok) show_cycle_notice(t("timeline.cycle_not_saved_yet"));
}

// A note being edited when the page goes away (closed, another app) is saved: the queue lives in the copy, it is sent at the next visit
function save_note_now() {
	const area = document.activeElement;
	if (!area || !area.matches(".cycle_note textarea") || !area.form.classList.contains("editing")) return;
	area.form.requestSubmit();
	// the editing goes on: what follows is based on what was just saved (the copy's revision once it is answered)
	area.form.dataset.before = area.value;
	area.form.elements["base"].value = "";
}

/* --- the notice of a refusal ----------------------------------------------------------------------------------------------------------- */
let notice_cycle = null;   // the id of the cycle its "Open the cycle" button opens

function show_cycle_notice(text, open_id = null) {
	notice_cycle = open_id;
	by_id("cycle_notice_text").textContent = text;
	by_id("cycle_notice_open").hidden = open_id === null || !moncycle_store.cycle_by_id(open_id);
	by_id("cycle_notice").hidden = false;
}

// The server refused the write of a day that would have deleted the cycle it starts, which has a note (changed elsewhere meanwhile): the
// cycle is deleted from its options.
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

export function setup_cycle_actions(signal) {
	delegate(document, "click", ".cycle_move_button", toggle_move_form, {signal});
	delegate(document, "change", ".cycle_move_form input[name=startDate]", input_move_date, {signal});
	delegate(document, "click", ".cycle_note_button", focus_note, {signal});
	document.addEventListener("submit", submit_move, {signal});
	document.addEventListener("submit", submit_delete, {signal});
	document.addEventListener("submit", submit_not_observed, {signal});
	document.addEventListener("submit", submit_note, {signal});
	document.addEventListener("focusin", note_focused, {signal});
	document.addEventListener("focusout", note_left, {signal});
	document.addEventListener("keydown", note_key, {signal});
	document.addEventListener("input", (event) => { if (event.target.matches(".cycle_note textarea")) fit(event.target); }, {signal});
	window.addEventListener("pagehide", save_note_now, {signal});
	document.addEventListener("visibilitychange", () => { if (document.hidden) save_note_now(); }, {signal});
	by_id("cycle_notice_close").addEventListener("click", () => { by_id("cycle_notice").hidden = true; }, {signal});
	by_id("cycle_notice_open").addEventListener("click", (event) => {
		// (the tap would close the options it opens on its way up to the document)
		event.stopPropagation();
		by_id("cycle_notice").hidden = true;
		const cycle = notice_cycle !== null ? moncycle_store.cycle_by_id(notice_cycle) : null;
		if (cycle) open_cycle_options(cycle.startDate);
	}, {signal});
}
