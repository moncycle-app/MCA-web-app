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

/* The days to check: a day changed on this device and elsewhere before it could be sent (the conflicts of js/model/store.js). Each day
** shows both versions side by side, the fields that differ marked; the user keeps one, for a day, a group or all of them. There can be
** hundreds: the days are grouped (by cycle, else by month), only the open group draws its days, a page at a time. The cycles to check
** (a title, a comment, a first day or a type changed here and elsewhere) come first, the same way, one card each. Text goes in with
** textContent only. */
import { moncycle_store } from "../../js/model/store.js";
import { t, t_list, t_map, clock } from "../../js/core/i18n.js";
import { by_id, el, field } from "../../js/core/dom.js";
import { api } from "../../js/core/api.js";
import { restart } from "../../js/core/router.js";
import * as dates from "../../js/model/dates.js";
import { date_compact, date_long, format_temperature, temperature_unit } from "../../js/model/format.js";
import { differing_fields, is_blank } from "../../js/model/day.js";
import { CYCLE_CONTENT, stored_cycle_text } from "../../js/model/cycles.js";
import { fc_score_from_api } from "../../js/model/fc_notation.js";

const PAGE = 10;   // the days a group draws at a time

// The rows of a day card: a label of the catalog and the fields of the API it shows.
const ROWS = [
	["stamp", ["stampColor", "stampBaby"]],
	["first_day", ["cycleFirstDay"]],
	["peak", ["isPeak"]],
	["not_observed", ["dayNotObserved"]],
	["paused", ["observationPaused"]],
	["union", ["sexUnion"]],
	["counter", ["counterStart"]],
	["temperature", ["temperature", "temperatureTime"]],
	["sensations", ["freeMucusSensation"]],
	["observations", ["freeMucusObservation"]],
	["other_labels", ["freeOther"]],
	["fc_note", ["codifiedBleedingObservation", "codifiedBleedingBrown", "codifiedMucusSensation", "codifiedMucusObservation", "codifiedNumberObservations", "codifiedPainObservations"]],
	["arrow", ["codifiedArrow"]],
	["comment", ["comment"]],
];
const LABEL_ROWS = ["sensations", "observations", "other_labels"];

// What a row of a day shows: a text, a list of chips, or null when the day holds nothing there.
function row_value(name, day) {
	switch (name) {
		case "stamp": {
			if (!day.stampColor && !day.stampBaby) return null;
			const colour = day.stampColor ? t_map("conflicts.stamp")[day.stampColor] || day.stampColor : "";
			return [colour, day.stampBaby ? t("conflicts.baby") : ""].filter((part) => part !== "").join(" ");
		}
		case "first_day": case "peak": case "not_observed": case "paused": case "union":
			return day[ROWS.find(([row]) => row === name)[1][0]] ? t("conflicts.yes") : null;
		case "counter": return day.counterStart > 0 ? String(day.counterStart) : null;
		case "temperature": {
			if (!(day.temperature > 0)) return null;
			const value = format_temperature(day.temperature) + " °" + temperature_unit();
			return day.temperatureTime ? t("conflicts.temperature_at", {value, time: day.temperatureTime.slice(0, 5)}) : value;
		}
		case "sensations": return day.freeMucusSensation && day.freeMucusSensation.length ? day.freeMucusSensation : null;
		case "observations": return day.freeMucusObservation && day.freeMucusObservation.length ? day.freeMucusObservation : null;
		case "other_labels": return day.freeOther && day.freeOther.length ? day.freeOther : null;
		case "fc_note": return fc_score_from_api(day) || null;
		case "arrow": return {Up: "↑", Down: "↓", Right: "→"}[day.codifiedArrow] || null;
		case "comment": return day.comment ? day.comment : null;
	}
	return null;
}

function value_cell(name, value, differs) {
	const cell = el("td", {class: differs ? "cf_value cf_diff" : "cf_value"});
	if (value === null) cell.append(el("span", {class: "cf_empty", text: t("conflicts.empty_value")}));
	else if (LABEL_ROWS.includes(name)) cell.append(el("span", {class: "cf_chips"}, ...value.map((label) => el("span", {class: "cf_chip", text: label}))));
	else cell.textContent = value;
	return cell;
}

// "written Tue 3 NOV at 14:05", in the account's date order
function written(moment) {
	const date = moment ? new Date(moment) : null;
	if (date === null || isNaN(date)) return t("conflicts.written_unknown");
	return t("conflicts.written", {date: date_compact(date, true), clock: clock(date)});
}

function side_heading(title, day, moment) {
	const heading = el("th", {scope: "col"}, el("span", {class: "cf_side", text: title}), el("span", {class: "cf_written", text: written(moment)}));
	if (is_blank(day)) heading.append(el("span", {class: "cf_cleared", text: t("conflicts.cleared")}));
	return heading;
}

// One day: both versions side by side, and the form of its choice.
function day_card(conflict) {
	const differ = differing_fields(conflict.local, conflict.server);
	const body = el("tbody");
	ROWS.forEach(([name, fields]) => {
		const mine = row_value(name, conflict.local), theirs = row_value(name, conflict.server);
		if (mine === null && theirs === null) return;
		const differs = fields.some((key) => differ.includes(key));
		body.append(el("tr", {class: differs ? "cf_row cf_row_diff" : "cf_row"},
			el("th", {scope: "row", class: "cf_field", text: t_map("conflicts.field")[name]}),
			value_cell(name, mine, differs), value_cell(name, theirs, differs)));
	});
	const table = el("table", {class: "cf_table"},
		el("thead", {}, el("tr", {}, el("td"),
			side_heading(t("conflicts.local"), conflict.local, conflict.local_written),
			side_heading(t("conflicts.server"), conflict.server, conflict.server_written))),
		body);
	const form = el("form", {class: "cf_choice"},
		el("input", {type: "hidden", name: "date", value: conflict.date}),
		el("button", {type: "submit", name: "choice", value: "mine", class: "primary", text: t("conflicts.keep_mine")}),
		el("button", {type: "submit", name: "choice", value: "server", text: t("conflicts.keep_server")}));
	return el("article", {class: "card cf_day", id: "cf-" + conflict.date},
		el("h3", {class: "cf_date", text: date_long(dates.parse(conflict.date))}), table, form);
}

// The group of a day: its cycle (the server's, else the copy's), else its month. Sorted by date, so are the groups.
function group_of(conflict) {
	const start = conflict.server.cycleStartDate || moncycle_store.cycle_of(conflict.date).cycleStartDate;
	if (start) return {key: "cycle:" + start, label: t("conflicts.group_cycle", {date: date_long(dates.parse(start))})};
	const day = dates.parse(conflict.date);
	return {key: "month:" + conflict.date.slice(0, 7), label: t("conflicts.group_month", {month: t_list("calendar.months")[day.getMonth()], year: String(day.getFullYear())})};
}
export function group_conflicts(list) {
	const groups = new Map();
	list.forEach((conflict) => {
		const group = group_of(conflict);
		if (!groups.has(group.key)) groups.set(group.key, {key: group.key, label: group.label, conflicts: []});
		groups.get(group.key).conflicts.push(conflict);
	});
	return [...groups.values()];
}

// A choice for many days (and, for the whole list, the cycles to check), behind one confirmation that says how many. Returns how many it
// settled (0: refused, or nothing to do).
export function bulk_choose(choice, chosen, ask = (question) => window.confirm(question), cycles = []) {
	const count = chosen.length + cycles.length;
	if (!count) return 0;
	const question = choice === "mine" ? t("conflicts.confirm_mine", {count: count}) : t("conflicts.confirm_server", {count: count});
	if (!ask(question)) return 0;
	const days = choice === "mine" ? moncycle_store.keep_mine(chosen) : moncycle_store.keep_server(chosen);
	return days + (cycles.length ? (choice === "mine" ? moncycle_store.keep_mine_cycles(cycles) : moncycle_store.keep_server_cycles(cycles)) : 0);
}

// --- the cycles to check ------------------------------------------------------------------------------------------------------------------
// The rows of a cycle card: a label of the catalog (conflicts.cycle_field.*) and the field of the API it shows.
const CYCLE_ROWS = [["start", "startDate"], ["title", "title"], ["comment", "comment"], ["method", "temperatureTracking"], ["notation", "method"]];

export function cycle_row_value(key, cycle) {
	if (cycle === null) return null;
	switch (key) {
		case "startDate": return date_long(dates.parse(cycle.startDate));
		case "title": case "comment": return stored_cycle_text(cycle[key]);
		case "temperatureTracking": return cycle.temperatureTracking ? t("settings.family_symptothermal") : t("settings.family_symptomatic");
		case "method": return cycle.method === "fertilityCare" ? t("settings.notation_fc") : t("settings.notation_symptomatic");
	}
	return null;
}
// The fields of two cycles that differ (null: deleted), the texts in their stored form.
export function differing_cycle_fields(mine, theirs) {
	if (mine === null || theirs === null) return CYCLE_CONTENT.slice();
	return CYCLE_CONTENT.filter((key) => (key === "title" || key === "comment" ? stored_cycle_text(mine[key]) !== stored_cycle_text(theirs[key]) : mine[key] !== theirs[key]));
}

function cycle_card(conflict) {
	const differ = differing_cycle_fields(conflict.local, conflict.server);
	const labels = t_map("conflicts.cycle_field");
	const body = el("tbody");
	CYCLE_ROWS.forEach(([name, key]) => {
		const differs = differ.includes(key);
		body.append(el("tr", {class: differs ? "cf_row cf_row_diff" : "cf_row"},
			el("th", {scope: "row", class: "cf_field", text: labels[name]}),
			value_cell(name, cycle_row_value(key, conflict.local), differs), value_cell(name, cycle_row_value(key, conflict.server), differs)));
	});
	const mine_heading = el("th", {scope: "col"}, el("span", {class: "cf_side", text: t("conflicts.local")}), el("span", {class: "cf_written", text: written(conflict.local && conflict.local.lastWriteClientUtc)}));
	if (conflict.local === null) mine_heading.append(el("span", {class: "cf_cleared", text: t("conflicts.cycle_deleted")}));
	const table = el("table", {class: "cf_table"},
		el("thead", {}, el("tr", {}, el("td"), mine_heading,
			el("th", {scope: "col"}, el("span", {class: "cf_side", text: t("conflicts.server")}), el("span", {class: "cf_written", text: written(conflict.server.lastWriteClientUtc || conflict.server.lastWriteDb)})))),
		body);
	const form = el("form", {class: "cf_cycle_choice"},
		el("input", {type: "hidden", name: "cycle", value: String(conflict.id)}),
		el("button", {type: "submit", name: "choice", value: "mine", class: "primary", text: t("conflicts.keep_mine")}),
		el("button", {type: "submit", name: "choice", value: "server", text: t("conflicts.keep_server")}));
	return el("article", {class: "card cf_day cf_cycle", id: "cf-cycle-" + conflict.id},
		el("h3", {class: "cf_date", text: t("conflicts.group_cycle", {date: date_long(dates.parse(conflict.server.startDate))})}), table, form);
}

function draw_cycles() {
	const list = moncycle_store.cycle_conflict_list();
	by_id("cf_cycles").hidden = list.length === 0;
	by_id("cf_cycle_list").replaceChildren(...list.map(cycle_card));
	return list.length;
}

let view = {open: null, shown: PAGE};   // the open group and how many of its days are drawn
let stop_listening = [];

function draw(root) {
	const list = moncycle_store.conflict_list();
	const groups = group_conflicts(list);
	const cycles = draw_cycles();
	by_id("cf_left").textContent = [list.length ? t("conflicts.left", {count: list.length}) : "", cycles ? t("conflicts.cycles_left", {count: cycles}) : ""].filter((text) => text).join(" · ");
	by_id("cf_all").hidden = list.length + cycles === 0;
	by_id("cf_none").hidden = list.length + cycles !== 0;
	// ("": the user closed every group)
	if (view.open && !groups.some((group) => group.key === view.open)) view = {open: null, shown: PAGE};
	if (view.open === null && groups.length) view.open = groups[0].key;
	const box = by_id("cf_groups");
	box.replaceChildren(...groups.map((group) => {
		const open = group.key === view.open;
		const details = el("details", {class: "cf_group", "data-group": group.key, open: open},
			el("summary", {}, el("span", {class: "cf_group_label", text: group.label}), " ",
				el("span", {class: "cf_group_count", text: t("conflicts.group_count", {count: group.conflicts.length})})));
		if (!open) return details;
		details.append(el("form", {class: "cf_bulk"},
			el("input", {type: "hidden", name: "scope", value: group.key}),
			el("button", {type: "submit", name: "choice", value: "mine", text: t("conflicts.group_mine")}),
			el("button", {type: "submit", name: "choice", value: "server", text: t("conflicts.group_server")})));
		group.conflicts.slice(0, view.shown).forEach((conflict) => details.append(day_card(conflict)));
		const rest = group.conflicts.length - view.shown;
		if (rest > 0) details.append(el("button", {type: "button", class: "cf_more", text: t("conflicts.more", {count: Math.min(rest, PAGE)})}));
		return details;
	}));
}

export const screen = {
	name: "conflicts",
	path: "/conflicts",
	auth: true,
	html: "screens/conflicts/conflicts.html",
	title: () => t("conflicts.document_title"),

	mount(root, ctx) {
		view = {open: null, shown: PAGE};
		// the header is the settings' one: the nickname (free text), and the sign-out, which ends the session on the server first
		by_id("name").textContent = (moncycle_store.account || {}).nickname || "";
		by_id("f_logout").addEventListener("submit", async (event) => {
			event.preventDefault();
			by_id("but_logout").disabled = true;
			try { await api("DELETE", "/token"); }
			catch (failure) {
				if (failure.status !== 401) {
					by_id("but_logout").disabled = false;
					alert(t("settings.logout_failed", {reason: moncycle_store.error_text(failure)}));
					return;
				}
			}
			moncycle_store.clear_storage();
			restart("/auth");
		}, {signal: ctx.signal});
		draw(root);
		stop_listening = [moncycle_store.on("conflicts", () => draw(root))];
		const groups = by_id("cf_groups");
		// one group open at a time: the others draw nothing
		groups.addEventListener("toggle", (event) => {
			const details = event.target;
			if (!details.matches || !details.matches("details.cf_group")) return;
			if (details.open && details.dataset.group !== view.open) {
				view = {open: details.dataset.group, shown: PAGE};
				draw(root);
			}
			else if (!details.open && details.dataset.group === view.open) {
				view = {open: "", shown: PAGE};
				draw(root);
			}
		}, {capture: true, signal: ctx.signal});
		groups.addEventListener("click", (event) => {
			if (!event.target.closest(".cf_more")) return;
			view.shown += PAGE;
			draw(root);
		}, {signal: ctx.signal});
		// every choice is a form: a day's (its date), a cycle's (its id), a group's or the whole list's (its scope)
		root.addEventListener("submit", (event) => {
			const form = event.target;
			if (!form.matches("form.cf_choice, form.cf_bulk, form.cf_cycle_choice")) return;
			event.preventDefault();
			const choice = event.submitter ? event.submitter.value : "";
			if (choice !== "mine" && choice !== "server") return;
			const cycle = field(form, "cycle");
			if (cycle !== undefined) {
				const id = /^[1-9][0-9]*$/.test(cycle) ? parseInt(cycle) : cycle;
				if (choice === "mine") moncycle_store.keep_mine_cycles([id]);
				else moncycle_store.keep_server_cycles([id]);
				return;
			}
			const date = field(form, "date");
			if (date !== undefined) {
				if (choice === "mine") moncycle_store.keep_mine([date]);
				else moncycle_store.keep_server([date]);
				return;
			}
			const scope = field(form, "scope");
			const list = moncycle_store.conflict_list();
			const chosen = (scope === "all" ? list : (group_conflicts(list).find((group) => group.key === scope) || {conflicts: []}).conflicts).map((conflict) => conflict.date);
			bulk_choose(choice, chosen, undefined, scope === "all" ? moncycle_store.cycle_conflict_list().map((conflict) => conflict.id) : []);
		}, {signal: ctx.signal});
	},

	unmount() {
		stop_listening.forEach((stop) => stop());
		stop_listening = [];
	},
};
