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

import { moncycle_store } from "../../js/model/store.js";
import { device } from "../../js/core/device.js";
import { moncycle_news } from "../../js/services/news.js";
import * as dates from "../../js/model/dates.js";
import { t, t_map } from "../../js/core/i18n.js";
import { by_id, delegate, display, el, show } from "../../js/core/dom.js";
import { blank_day, day_from_api } from "../../js/model/day.js";
import { cycle_line_length, cycle_of, cycle_span, structure_of } from "../../js/model/cycles.js";
import { description_from_api } from "../../js/model/descriptions.js";
import { bind_desc_add_forms, bulk_show_hide, bulk_submit_menu, close_menu, fc_note2form, go_blank_or_empty, open_menu, refresh_day, submit_menu, delete_day } from "./day_form.js";
import { cycle2graph, graph_preparation_data, graph_update } from "./chart_view.js";
import { cycle2recap, day_timeline2recap } from "./recap_view.js";
import { close_cycle_options, cycle2timeline, day_timeline2timeline, new_cycle_form, hide_method_parts, draw_peak_marks, draw_time_shifts, method_at } from "./cycle_view.js";
import { cycle_failed, note_editing, refresh_cycle_notes, setup_cycle_actions, show_cycle_has_content } from "./cycle_actions.js";
import { state, reset_state } from "./state.js";

// the sentence of a refused or failed export (the API's own words are English)
function export_failed_text(failure) {
	const code = failure.issues.length ? failure.issues[0].code : failure.code;
	const reasons = t_map("timeline.export_reason");
	return t("timeline.export_failed", {reason: reasons[code] || (failure.status === 0 ? reasons.network : reasons.refused)});
}

// The page is drawn from the local copy (js/store.js) at once, when there is one, and the sync
// that follows brings what changed elsewhere. A change of the user is applied to the copy first,
// then sent: the page shows an error when the server could not take it.
// What lives as long as the screen: the store's listeners (each gives back its way to stop). The handlers on the window and the document
// end with the screen's signal.
let stop_listening = [];

function start_timeline(ctx) {
	reset_state();
	console.log(t("timeline.console_banner"));
	state.date_loaded = dates.str(dates.now());
	stop_listening = [
		moncycle_store.on("status", show_sync_status),
		moncycle_store.on("changed", store_changed),
		moncycle_store.on("sent", day_sent),
		moncycle_store.on("failed", day_failed),
		moncycle_store.on("conflicts", show_conflicts),
		moncycle_store.on("cycle_failed", cycle_failed),
	];
	const signal = ctx.signal;
	delegate(document, "click", ".cycle_options a", download_export, {signal});
	setup_cycle_actions(signal);
	// the options of a cycle close on a tap anywhere but on its title and options, and on Escape
	document.addEventListener("click", function (event) {
		if (state.cycle_title_opened !== null && !event.target.closest(".cycle_head")) close_cycle_options();
	}, {signal});
	// the day form closes on a tap outside its box (a wide window): on the bare page, as the blurred rest lets taps through; pressed inside
	// and released outside (a text selection) is not one
	const bare_page = (event) => state.menu_opened_date !== null && [document.documentElement, document.body, by_id("app")].includes(event.target);
	let pressed_outside = false;
	document.addEventListener("pointerdown", (event) => { pressed_outside = bare_page(event); }, {signal});
	document.addEventListener("click", (event) => { if (pressed_outside && bare_page(event)) close_menu(); }, {signal});
	document.addEventListener("keydown", function (event) {
		if (event.key === "Escape" && state.cycle_title_opened !== null) close_cycle_options();
	}, {signal});
	by_id("load_cycle").addEventListener("click", load_cycle);
	by_id("day_form_close").addEventListener("click", close_menu);
	by_id("day_form_submit").addEventListener("click", submit_menu);
	by_id("day_form_next").addEventListener("click", open_menu);
	by_id("day_form_prev").addEventListener("click", open_menu);
	by_id("bulk_but_submit").addEventListener("click", bulk_submit_menu);
	by_id("day_form_bulk_but").addEventListener("click", bulk_show_hide);
	document.querySelectorAll("#day_form #form_data input:not(.desc_add_input), #day_form textarea").forEach(function (field) {
		field.addEventListener("change", submit_menu);
	});
	by_id("form_fc").addEventListener("keyup", fc_note2form);
	by_id("day_form_delete").addEventListener("click", delete_day);
	// the FertilityCare note sticks just under the day form's header, whose height changes (a wrapped line, the bulk form)
	const header_size = new ResizeObserver(() => by_id("day_form").style.setProperty("--jf-head", by_id("day_form_header").offsetHeight + "px"));
	header_size.observe(by_id("day_form_header"));
	signal.addEventListener("abort", () => header_size.disconnect());
	delegate(by_id("sync_status"), "click", "#sync_retry", function () { moncycle_store.sync().catch(function () { }); });
	delegate(by_id("sync_status"), "click", "#sync_dismiss", moncycle_store.dismiss_error);
	bind_desc_add_forms();
	by_id("but_mini_maxi").addEventListener("click", mini_maxi_switch);
	by_id("go_baby").addEventListener("click", go_blank_or_empty);
	if (device.storage.getItem("mini_maxi") == "mini") state.mini_maxi = "maxi";
	else state.mini_maxi = "mini";
	mini_maxi_switch();
	by_id("form_time_temp_taken").addEventListener("focus", function (event) {
		if (event.currentTarget.value.trim().length==0) {
			let d  = new Date();
			let h = d.getHours();
			let m = d.getMinutes();
			event.currentTarget.value = (h<10 ? "0"+h : h) + ":" + (m<10 ? "0"+m : m);
			submit_menu();
		}
	});
	window.addEventListener("scroll", function () {
		if (state.timeline_asc && window.scrollY + window.innerHeight + 50 >= page_height()) {
			load_cycle();
		}
	}, {signal});
	window.addEventListener("focus", function () {
		if (dates.str(dates.now()) != state.date_loaded) location.reload();
	}, {signal});
	// another tab wrote its copy: nothing to do. It logged out, or logged in as someone else: leave.
	window.addEventListener("storage", function (event) {
		if (event.key !== null && event.key != "auth") return;
		if (device.keep.getItem("auth") != state.account.userId) location.reload();
	}, {signal});
	if (moncycle_store.account) show_account();
	show_conflicts();
}

// The days and cycles to check: a link to their screen while there is one, and the day form says when the open day is one of them (its changes
// wait for the user's choice there, they are not sent).
export function show_conflicts() {
	const count = moncycle_store.conflict_count();
	const days = Object.keys(moncycle_store.conflicts).length, cycles = count - days;
	const signal = by_id("conflicts_signal");
	by_id("conflicts_text").textContent = [days ? t("timeline.conflicts_text", {count: days}) : "", cycles ? t("timeline.conflicts_cycles_text", {count: cycles}) : ""].filter((text) => text).join(" ");
	show(signal, count > 0);
	const open_conflict = state.menu_opened_date !== null && !!moncycle_store.conflicts[state.menu_opened_date];
	display(by_id("day_form_conflict"), open_conflict);
	if (open_conflict) {
		display(by_id("day_form_saving"), false);
		display(by_id("day_form_unsent"), false);
	}
}

function stop_timeline() {
	stop_listening.forEach((stop) => stop());
	stop_listening = [];
	clearTimeout(state.last_write_timer);
	document.documentElement.classList.remove("no_day_color");
	Object.values(state.graphs).forEach((graph) => graph.destroy && graph.destroy());
}

export const screen = {
	name: "timeline",
	path: "/",
	auth: true,
	html: "screens/timeline/timeline.html",
	title: () => t("timeline.document_title"),
	mount(root, ctx) { start_timeline(ctx); },
	unmount() { stop_timeline(); },
};

// what decides how the cycles are laid out: when it changes in the copy, they have to be drawn again
// The copy holds the account: draw the page header and the cycles from it.
function show_account() {
	show_header();
	state.structure = structure_of(moncycle_store.account, moncycle_store.cycles);
	state.cycle_columns = cycle_line_length(state.account.allCyclesFirstDay, state.account.allObservationPausedDates);
	document.documentElement.style.setProperty("--cycle-cols", state.cycle_columns);
	if (state.cycle_cursor == 0) fill_page();
}

function show_header() {
	state.account = {...moncycle_store.account};
	state.timeline_asc = moncycle_store.setting("timelineAscending");
	document.documentElement.classList.toggle("no_day_color", !moncycle_store.setting("dayBackgroundColor"));
	state.description = moncycle_store.all_descriptions().map(description_from_api);
	document.title = t("timeline.page_title", {name: state.account.nickname});
	// the name is free text
	by_id("name").textContent = state.account.nickname;
	load_news();
	document.querySelectorAll(".main_button").forEach(function (button) { button.hidden = false; });
	display(by_id("load_cycle"), !state.timeline_asc);
}

// Draws every cycle again from the copy (the cycles changed, or the way they are laid out).
export function rebuild() {
	state.page_needs_reload = false;
	Object.values(state.graphs).forEach(function (graph) { graph.destroy(); });
	state.graphs = {};
	state.graph_data = {};
	state.graph_days = {};
	state.peaks = [];
	state.counter_starts = {};
	state.day_timeline = {};
	state.cycle_cursor = 0;
	state.new_cycle_form_active = false;
	state.cycle_title_opened = null;
	by_id("timeline").replaceChildren();
	by_id("recap").replaceChildren();
	by_id("load_cycle").disabled = false;
	show_account();
}

// What happened to the copy: the days that changed are drawn again, and the cycles when their
// structure moved (at once, or when the day form is closed, or the note of a cycle left, if one is being edited); the notes of the cycles follow
// the copy without drawing the cycles again.
export function store_changed(change) {
	if (change.descriptions) state.description = moncycle_store.all_descriptions().map(description_from_api);
	if (!moncycle_store.account) return;
	if (state.structure === null) {
		show_account();
		return;
	}
	if (change.account || change.cycles || change.source == "sync") {
		state.page_needs_reload = structure_of(moncycle_store.account, moncycle_store.cycles) !== state.structure;
		if (state.page_needs_reload && state.menu_opened_date === null && !note_editing()) {
			rebuild();
			return;
		}
		refresh_cycle_notes();
		// the cycles stay as drawn: only the header (the nickname) can have changed
		if (!state.page_needs_reload) show_header();
	}
	change.days.forEach(refresh_day);
}

// The write of a day was taken by the server.
export function day_sent(detail) {
	if (state.menu_opened_date === null || moncycle_store.pending[state.menu_opened_date]) return;
	// the bulk form saves the days before the open one: nothing of the open day is waiting once the queue is empty
	if (detail.date != state.menu_opened_date && Object.keys(moncycle_store.pending).length > 0) return;
	display(by_id("day_form_saving"), false);
	display(by_id("day_form_unsent"), false);
	display(by_id("day_form_saved"), true);
}

export function day_failed(detail) {
	// the write would have deleted a cycle that has a note (written elsewhere meanwhile): the user deletes the cycle from its options
	if (detail.code === "cycle_has_content" && detail.cycle) show_cycle_has_content(detail.cycle);
	if (detail.date != state.menu_opened_date && Object.keys(moncycle_store.pending).length > 0) return;
	display(by_id("day_form_saving"), false);
	display(by_id("day_form_unsent"), false);
}

// The bar at the bottom of the page, and the indicator of the day form. Silent unless something needs the user.
export function show_sync_status(status) {
	let text = "";
	let css = "sync_error";
	if (status.error && status.error.kind == "rejected") text = t("timeline.sync_rejected", {message: status.error.message});
	else if (status.pending > 0 && status.error) text = t("timeline.sync_not_sent", {count: status.pending});
	else if (status.error) {
		text = status.error.kind == "network" ? t("timeline.sync_offline") : t("timeline.sync_server_error");
		css = "sync_warning";
	}
	const bar = by_id("sync_status");
	bar.replaceChildren();
	bar.className = "sync_status " + css;
	display(bar, text != "");
	if (text != "") {
		bar.append(el("span", {text: text}), " ");
		if (status.error && status.error.kind == "rejected") bar.append(el("button", {type: "button", id: "sync_dismiss", text: t("timeline.sync_dismiss")}));
		else bar.append(el("button", {type: "button", id: "sync_retry", text: t("timeline.sync_retry")}));
	}
	let unsent = status.pending > 0 && status.error && status.error.kind != "rejected";
	if (unsent) display(by_id("day_form_saving"), false);
	display(by_id("day_form_unsent"), !!(unsent && state.menu_opened_date !== null && moncycle_store.pending[state.menu_opened_date]));
	show_conflicts();
}

// the height of the whole page, as the browser lays it out
function page_height() {
	const page = document.documentElement;
	return Math.max(document.body.scrollHeight, page.scrollHeight, document.body.offsetHeight, page.offsetHeight, page.clientHeight);
}

function mini_maxi_switch() {
	if (state.mini_maxi=="maxi"){
		display(by_id("timeline"), false);
		display(by_id("recap"), true);
		by_id("but_mini_maxi").textContent = t("timeline.but_view_maxi");
		state.mini_maxi="mini";
		device.storage.setItem("mini_maxi", "mini");
	}
	else {
		display(by_id("timeline"), true);
		display(by_id("recap"), false);
		by_id("but_mini_maxi").textContent = t("timeline.but_view_mini");
		state.mini_maxi="maxi";
		device.storage.setItem("mini_maxi", "maxi");
	}
	if (state.cycle_cursor == 0) fill_page();
	if (state.timeline_asc && page_height()<=document.documentElement.clientHeight) fill_page();
}

function fill_page() {
	if (!state.account || !state.account.allCyclesFirstDay) return;
	if (state.timeline_asc) {
		while (document.documentElement.clientHeight == page_height() && state.cycle_cursor < state.account.allCyclesFirstDay.length) {
			load_cycle();
		}
		load_cycle();
		if (document.documentElement.clientHeight == page_height()) new_cycle_form();
	}
	else load_cycle();
}

function load_news() {
	let url = moncycle_store.account ? moncycle_store.account.newsUrl : null;
	if (!url || state.news_requested) return;
	state.news_requested = true;
	moncycle_news.load(url).then(function (item) {
		if (item) show_news(item);
	});
}

function show_news(item) {
	if (device.storage.getItem("actu_hidden") === item.url) return;
	by_id("news_title").textContent = item.title;
	by_id("news_text").textContent = item.description;
	by_id("news_read").onclick = function () {
		window.open(item.url, "_blank", "noopener,noreferrer");
	};
	by_id("news_close").onclick = function () {
		device.storage.setItem("actu_hidden", item.url);
		display(by_id("news"), false);
	};
	display(by_id("news"), true);
}

export function load_cycle() {
	if (state.cycle_cursor >= state.account.allCyclesFirstDay.length) {
		new_cycle_form();
		return;
	}
	let c = state.cycle_cursor;
	state.cycle_cursor += 1;
	const span = cycle_span(state.account.allCyclesFirstDay, state.account.allObservationPausedDates, c);
	let cycle_start = span.start;
	let end_date = span.end_date;
	let date_cycle = span.start_date;
	let paused_form = span.new_cycle_form;
	if (paused_form && state.timeline_asc) new_cycle_form(false);
	let day_count = span.days;
	if (state.timeline_asc) {
		by_id("timeline").append(cycle2timeline(cycle_start, day_count, end_date));
		by_id("recap").append(cycle2recap(cycle_start, day_count, end_date));
	}
	else {
		by_id("timeline").prepend(cycle2timeline(cycle_start, day_count, end_date));
		by_id("recap").prepend(cycle2recap(cycle_start, day_count, end_date));
	}
	let dates_data_holder = {};
	for (let offset = 0; offset < day_count; offset++) {
		let date_obs = new Date(date_cycle);
		date_obs.setDate(date_obs.getDate()+offset);
		let date_obs_str = dates.str(date_obs);
		let data = view_day(date_obs_str, cycle_start, offset+1);
		dates_data_holder[date_obs_str] = data;
		state.day_timeline[date_obs_str] = data;
		const timeline_days = document.querySelector(`#c-${cycle_start} .cycle_days`);
		if (state.timeline_asc) timeline_days.prepend(day_timeline2timeline(data));
		else timeline_days.append(day_timeline2timeline(data));
		document.querySelector(`#rc-${cycle_start} .cycle_days`).append(day_timeline2recap(data));
		track_day(date_obs_str, data);
	}
	hide_method_parts();
	draw_peak_marks();
	draw_time_shifts();
	graph_preparation_data(dates_data_holder);
	// the curve of a cycle that records temperature (its own type)
	if (method_at(cycle_start).temperature) cycle2graph(cycle_start);
	if (paused_form && !state.timeline_asc) new_cycle_form(false);
}

// A day of the local copy, in the flat shape the drawing functions read. A date that holds nothing is
// an empty day; $cycle and $pos say where it stands when the caller knows.
export function view_day(date, cycle, pos) {
	let day = moncycle_store.days[date];
	if (!day) {
		day = blank_day(date);
		Object.assign(day, cycle ? {cycleStartDate : cycle, cycleDay : pos} : cycle_of((moncycle_store.account || {}).allCyclesFirstDay, date));
	}
	return day_from_api(day, state.description);
}

// the peak days and the counters the "+1 +2 +3" marks of the other days come from
export function track_day(date, data) {
	const known = state.peaks.indexOf(date);
	if (data.is_peak && known<0) state.peaks.push(date);
	else if (!data.is_peak && known>=0) state.peaks.splice(known, 1);
	if (data.counter_start) state.counter_starts[date] = data.counter_start;
	else if (date in state.counter_starts) delete state.counter_starts[date];
}

// A click on an export of a cycle: the file is fetched and saved, a failure is told (the API answers it in JSON, in English).
export function download_export(event, link) {
	event.preventDefault();
	moncycle_store.download(link.getAttribute("href")).catch(function (failure) {
		alert(export_failed_text(failure));
	});
}
