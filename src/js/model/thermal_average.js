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

/* The "thermal average" reference line of the temperature chart: a mathematical, indicative reading aid. It has no meaning beyond the
** arithmetic below and interprets nothing about a cycle. Pure functions, no DOM, no storage: it is computed again at every draw and nothing of
** it is kept, queued or sent. The temperatures are Celsius (what the copy holds). The rule is the contract's ("The thermal average line" of
** the API's OpenAPI file): the PDF of an export and the other apps draw the same H from the same days. */
import { add_days } from "./dates.js";

export const OFFSET_CELSIUS = 0.3;   // a DELTA in Celsius, not a temperature: in Fahrenheit it is 0.3 x 9/5 = 0.54, never +32

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

// `days`: [{date: "YYYY-MM-DD", temperature}] of ONE cycle (a day with no number, or none, has no temperature). `peaks`: the peak date(s) of
// the cycle, a string, an array or nothing; the earliest one counts. The reference average m in Celsius, or null.
//  - no peak: the mean of the last 3 temperatures of the LAST run of consecutive days (null if that run has fewer than 3);
//  - a peak P: the mean of the days P-3, P-2, P-1, which must all have a temperature (P and what follows never count).
// Never fewer than 3 days, a gap or a day without temperature ends a run, nothing is borrowed from an older run. Days are counted on ISO
// dates (add_days works on the calendar, a change of hour moves nothing).
export function thermal_average(days, peaks = null) {
	const by_date = new Map();
	(days || []).forEach(function (day) {
		const value = day && day.temperature !== null && day.temperature !== "" ? Number(day.temperature) : NaN;
		if (day && day.date && Number.isFinite(value)) by_date.set(day.date, value);
	});
	const peak_dates = (Array.isArray(peaks) ? peaks : [peaks]).filter(Boolean).sort();
	const last_of_run = peak_dates.length ? add_days(peak_dates[0], -1) : [...by_date.keys()].sort().pop();
	if (last_of_run === undefined) return null;
	const found = [];
	for (let date = last_of_run; found.length < 3 && by_date.has(date); date = add_days(date, -1)) found.push(by_date.get(date));
	return found.length === 3 ? mean(found) : null;
}

// the offset as a delta of the unit: 0.30 in Celsius, 0.54 in Fahrenheit (no +32: it is a difference, not a temperature)
export function offset_in(unit = "C") {
	return unit === "F" ? OFFSET_CELSIUS * 9 / 5 : OFFSET_CELSIUS;
}

// The decimals a temperature of the unit is shown with: 2 in Celsius, 1 in Fahrenheit.
export const SHOWN_DECIMALS = {C: 2, F: 1};

// `value` rounded to `decimals`, a half going up as it does on paper: 98.15 gives 98.2. `Math.round(x * 10) / 10` alone gives 98.1 there (the
// mean 36.45 is the float 36.4499999..., and H in Fahrenheit 98.1499999...): the product is first cut to 12 significant digits, which takes
// the float's noise away and nothing else. The thermal line only: the other temperatures keep to_unit's rounding.
export function round_shown(value, decimals) {
	const scale = 10 ** decimals;
	return Math.round(Number((value * scale).toPrecision(12))) / scale;
}

// H, the height of the line in the number of the unit, rounded as the temperatures of the unit are shown: m + 0.3 in Celsius; in Fahrenheit that
// H itself converted (so 0.54 above the mean, never "+ 32" on the delta). null when m is. Only H is drawn or written, never m.
export function thermal_line(average, unit = "C") {
	if (average === null || average === undefined) return null;
	const celsius = average + OFFSET_CELSIUS;
	return unit === "F" ? round_shown(celsius * 9 / 5 + 32, SHOWN_DECIMALS.F) : round_shown(celsius, SHOWN_DECIMALS.C);
}

// Where the rounded H goes on the chart, which plots Celsius: H itself in Celsius, else the Celsius of the rounded Fahrenheit H (not rounded
// again, so that the line is drawn exactly at the value its label gives).
export function thermal_position(average, unit = "C") {
	const line = thermal_line(average, unit);
	if (line === null) return null;
	return unit === "F" ? (line - 32) * 5 / 9 : line;
}

// The suggested top of the axis (Celsius) for a line at `line` over temperatures whose highest is `top`: the line plus one offset of headroom for
// its label when the line is above `top`, else undefined (the axis keeps its own range).
export function thermal_axis_max(line, top) {
	return line > top ? line + OFFSET_CELSIUS : undefined;
}
