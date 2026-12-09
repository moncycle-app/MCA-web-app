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

/* Cycles: where a date stands among the first days of the cycles, how long a cycle is, which days follow a peak. The account lists the
** first days ("starts", newest first) and the dates the observation was paused. Dates are "YYYY-MM-DD". */
import * as dates from "./dates.js";
import { clean_text } from "./text.js";

// the number of days from a cycle's first day to a date, plus one
export function day_number(cycle, date) {
	return dates.days_between(cycle, date) + 1;
}
// where a date stands: the closest first day at or before it
export function cycle_of(starts, date) {
	let cycle = null;
	(starts || []).forEach(start => {
		if (start <= date && (cycle === null || start > cycle)) cycle = start;
	});
	return {cycleStartDate: cycle, cycleDay: cycle ? day_number(cycle, date) : null};
}
// A list of dates, newest first, with a date in it or out of it.
export function set_member(list, date, member) {
	const at = list.indexOf(date);
	if (member && at < 0) {
		list.push(date);
		list.sort().reverse();
	}
	else if (!member && at >= 0) list.splice(at, 1);
}
// Gives every day (date -> Day, changed in place) its cycle and its place in it. Returns the dates of the days that moved.
export function place_days(starts, days) {
	const sorted = starts.slice().sort();
	const moved = [];
	let next = 0;
	let cycle = null;
	Object.keys(days).sort().forEach(date => {
		while (next < sorted.length && sorted[next] <= date) cycle = sorted[next++];
		const day = days[date];
		const place = cycle ? day_number(cycle, date) : null;
		if (day.cycleStartDate === cycle && day.cycleDay === place) return;
		day.cycleStartDate = cycle;
		day.cycleDay = place;
		moved.push(date);
	});
	return moved;
}

// The "nfp_method" 1-4 integer conflates the method with whether the temperature is tracked; the API has two fields.
export function nfp_method_from_api(method, temperature_tracking) {
	const table = {"cervicalMucus": [2, 1], "fertilityCare": [3, 4]};
	const pair = table[method] || table["cervicalMucus"];
	return temperature_tracking ? pair[1] : pair[0];
}
// The optional settings of the account (`settings` of GET /account: {value, isSet, default}) and their defaults, for a copy made before one existed.
// `customSettings` is for third-party apps and is never read here.
export const SETTING_DEFAULTS = {timelineAscending : true, autoMailExport : false, dayBackgroundColor : true, thermalAverage : false, dateOrder : "DAY_FIRST", temperatureUnit : "C", notificationEmails : ""};
export function account_setting(account, name) {
	const one = account && account.settings && account.settings[name];
	return one && one.value !== undefined ? one.value : SETTING_DEFAULTS[name];
}
// GET /api/v3/account (with the lists of the timeline sync) -> the flat shape the timeline reads
export function constante_from_api(d) {
	const nfp_method = nfp_method_from_api(d.method, d.temperatureTracking);
	return {
		no_user_account : d.userId,
		nickname : d.nickname,
		nfp_method : nfp_method,
		nfp_method_name : {1:"mucus_temp", 2:"mucus", 3:"fc", 4:"fc_temp"}[nfp_method],
		all_cycles_1st_day : d.allCyclesFirstDay,
		all_observation_paused_dates : d.allObservationPausedDates,
		timeline_asc : account_setting(d, "timelineAscending"),
		day_background_color : account_setting(d, "dayBackgroundColor"),
	};
}
// what the cycles drawn were made from (the layout, the date and temperature formats written in them, the thermal average line of the charts,
// each cycle's type): when the account or the cycles say otherwise, they are drawn again. The note of a cycle is not part of it: it is
// updated in place (refresh_cycle_notes of the timeline), so that saving it does not draw the whole timeline again.
export function structure_of(account, cycles) {
	const own = (cycles || []).map((cycle) => [cycle.startDate, cycle.method, cycle.temperatureTracking]);
	return JSON.stringify([account.allCyclesFirstDay, account.allObservationPausedDates, account_setting(account, "timelineAscending"), account_setting(account, "dateOrder"), account_setting(account, "temperatureUnit"), account_setting(account, "thermalAverage"), account.method, account.temperatureTracking, own]);
}

/* A cycle is an object of its own (`Cycle` of the API: id, startDate, comment, method, temperatureTracking, finished, revision). It runs
** from its startDate to the day before the next cycle's. Each cycle keeps its own type (introduction, section 7): its days are shown in it,
** whatever the account's is now; the account's type is the one of a new cycle, and of the days before the first cycle. */

// The first days of a list of cycles, newest first, each once.
export function starts_of(cycles) {
	return [...new Set((cycles || []).map((cycle) => cycle.startDate))].sort().reverse();
}
// The dates the first day of `cycle` can move to, both included: after the first day of the cycle before it, before the first day of the
// next one (the first days around it cannot be chosen); `today` for the latest (its own first day when it is later). The first cycle has no
// lower bound (min ""): the days it takes in are days to fill in.
export function start_bounds(cycles, cycle, today) {
	const starts = (cycles || []).map((other) => other.startDate).filter((start) => start !== cycle.startDate).sort();
	const before = starts.filter((start) => start < cycle.startDate).pop();
	const after = starts.find((start) => start > cycle.startDate);
	return {
		min: before ? dates.add_days(before, 1) : "",
		max: after ? dates.add_days(after, -1) : (cycle.startDate > today ? cycle.startDate : today),
	};
}
// Is `date` (YYYY-MM-DD) within the bounds of start_bounds?
export function within_start_bounds(bounds, date) {
	return /^\d{4}-\d{2}-\d{2}$/.test(date || "") && (!bounds.min || date >= bounds.min) && date <= bounds.max;
}
// The cycle a date is in: the closest one that starts at or before it; null before the first.
export function cycle_at(cycles, date) {
	let found = null;
	(cycles || []).forEach((cycle) => {
		if (cycle.startDate <= date && (found === null || cycle.startDate > found.startDate)) found = cycle;
	});
	return found;
}
// The type a date is shown in: its cycle's, else the account's. {method: "cervicalMucus" | "fertilityCare", temperatureTracking}
export function type_at(cycles, account, date) {
	const source = cycle_at(cycles, date) || account || {};
	return {method: source.method === "fertilityCare" ? "fertilityCare" : "cervicalMucus", temperatureTracking: !!source.temperatureTracking};
}
// The type as the timeline's markup names it (the classes pas_mucus, pas_fc_temp...): "mucus", "mucus_temp", "fc", "fc_temp".
export function type_name(type) {
	return {1: "mucus_temp", 2: "mucus", 3: "fc", 4: "fc_temp"}[nfp_method_from_api(type.method, type.temperatureTracking)];
}
// Is a cycle finished (its type frozen)? The twin of the server's `finished`, for the copy of this device: a later cycle exists, or one of its
// days is paused (`pauses`: the dates flagged observationPaused).
export function cycle_finished(cycles, pauses, cycle) {
	// (with no later cycle, a pause after its first day is one of its days)
	return (cycles || []).some((other) => other.startDate > cycle.startDate) || (pauses || []).some((date) => date >= cycle.startDate);
}
// A text of a cycle as the server stores it: cleaned ("Texts you send"), null when empty.
export function stored_cycle_text(text) {
	const clean = clean_text(text ?? "");
	return clean === "" ? null : clean;
}
// What a cycle holds, as opposed to its identity, its version and when it was written: the fields a user changes.
export const CYCLE_CONTENT = ["startDate", "comment", "method", "temperatureTracking"];
// Do two cycles hold the same thing once stored? `id`, `revision`, `lastWriteDb`, `lastWriteClientUtc` and `finished` are set aside, the texts
// compared in their stored form (the one case a conflict of a cycle needs no one to choose).
export function same_cycle(a, b) {
	if (!a || !b) return false;
	return CYCLE_CONTENT.every((key) => key === "comment" ? stored_cycle_text(a[key]) === stored_cycle_text(b[key]) : a[key] === b[key]);
}
// The fields of `mine` that differ from `theirs`, as a POST /cycle/{id} body would carry them ("" empties a text).
export function cycle_patch(mine, theirs) {
	const patch = {};
	CYCLE_CONTENT.forEach((key) => {
		if (key === "comment") {
			if (stored_cycle_text(mine[key]) !== stored_cycle_text(theirs[key])) patch[key] = mine[key] ?? "";
		}
		else if (mine[key] !== theirs[key]) patch[key] = mine[key];
	});
	return patch;
}

// The lengths of the complete cycles, latest first: [{start, days}]. The latest cycle (still open) has none, and neither has a cycle that
// ended with a pause of the observations.
export function cycle_lengths(starts, pauses) {
	starts = starts || [];
	pauses = pauses || [];
	const lengths = [];
	// the starts come latest first: starts[c-1] is the day after the end of cycle c
	for (let c = 1; c < starts.length; c++) {
		if (pauses.some(d => d >= starts[c] && d < starts[c-1])) continue;
		lengths.push({start: starts[c], days: dates.days_between(starts[c], starts[c-1])});
	}
	return lengths;
}

// Days per line of the recap: wide enough for 80% of the recent complete cycles (and the median + 5), in steps of 5 so that the
// layout does not move with every new cycle. A cycle longer than that wraps; the bounds keep the days readable on a phone.
export function cycle_line_length(starts, pauses) {
	const DEFAULT = 35, MIN = 30, MAX = 45, STEP = 5, MARGIN = 5, RECENT = 12, MIN_CYCLES = 3, QUANTILE = 0.8;
	const lengths = cycle_lengths(starts, pauses).slice(0, RECENT).map(c => c.days);
	if (lengths.length < MIN_CYCLES) return DEFAULT;
	lengths.sort((x, y) => x - y);
	const p80 = lengths[Math.ceil(QUANTILE * lengths.length) - 1];
	const median = (lengths[Math.floor((lengths.length - 1) / 2)] + lengths[Math.ceil((lengths.length - 1) / 2)]) / 2;
	const wanted = Math.ceil(Math.max(p80, median + MARGIN) / STEP) * STEP;
	return Math.min(MAX, Math.max(MIN, wanted));
}

// The span of the cycle starts[index]: its first day, its last day (the day before the next cycle, today for the latest, or the first
// pause inside it), its number of days, and whether the latest cycle is closed by a pause (a form for a new cycle is offered).
export function cycle_span(starts, pauses, index) {
	let end = dates.now();
	const ends_today = index == 0;
	if (!ends_today) {
		end = new Date(dates.parse(starts[index - 1]) - dates.DAY_MS);
		end.setHours(9);
	}
	const start = dates.parse(starts[index]);
	start.setHours(9);
	let paused = false;
	pauses.forEach(date => {
		const pause = dates.parse(date);
		pause.setHours(9);
		if (pause >= start && pause <= end) {
			end = pause;
			if (ends_today) paused = true;
		}
	});
	return {start: starts[index], start_date: start, end_date: end, days: Math.round((end - start) / dates.DAY_MS + 1), new_cycle_form: paused};
}

// The days that carry a mark after a peak day: +1, +2, +3 and the last day of the cycle (`last`: how many days follow in the cycle).
export function peak_follow_days(peak, last) {
	return [1, 2, 3, last].map(n => {
		const date = dates.parse(peak);
		date.setDate(date.getDate() + n);
		return {date: dates.str(date), n: n};
	});
}
// The days of a counter started on a date, numbered from 1.
export function counter_days(start, count) {
	const days = [];
	for (let i = 0; i < count; i++) {
		const date = dates.parse(start);
		date.setDate(date.getDate() + i);
		days.push({date: dates.str(date), n: i + 1});
	}
	return days;
}
