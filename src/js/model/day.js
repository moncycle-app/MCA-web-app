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

/* A day in the shapes the app uses. The backend speaks a structured JSON API (every answer is {"data": ...}, a Day has NFP-inspired
** names: stampColor, isPeak, codifiedArrow, freeMucusSensation...). The screens read a flat shape (stamp "R", fc_score, pos...) and
** the day form is a list of {name, value}: these functions convert between the three. */
import { fc_score_from_api, fc_score_to_codified } from "./fc_notation.js";
import { of_day, to_day_fields } from "./descriptions.js";
import { to_celsius } from "./temperature.js";
import { clean_label, clean_text } from "./text.js";

// the fields of a FertilityCare note that hold one code or null ("0" is a code); with them, codifiedBleedingBrown (boolean) and codifiedMucusObservation (list)
const codified_code_fields = ["codifiedBleedingObservation", "codifiedMucusSensation", "codifiedNumberObservations", "codifiedPainObservations"];
export const codified_fields = [...codified_code_fields, "codifiedBleedingBrown", "codifiedMucusObservation"];
// the content a Day holds, as opposed to where it stands in its cycle, when it was written and which version of it this is
export const day_meta = ["date", "cycleStartDate", "cycleDay", "lastWriteClientUtc", "lastWriteDb", "revision"];

export const arrow_from_api = {"Up":"↑","Down":"↓","Right":"→"};
export const arrow_to_api = {"↑":"Up","↓":"Down","→":"Right"};

export function stamp_from_api(d) {
	const code = {"Red":"R","Green":"G","Yellow":"Y"}[d.stampColor] || "";
	return code + (d.stampBaby ? "BB" : "");
}

// a Day with nothing in it
export function blank_day(date) {
	const day = {
		date : date, cycleStartDate : null, cycleDay : null, cycleFirstDay : false, dayNotObserved : false,
		stampColor : null, stampBaby : false, isPeak : false, counterStart : null, sexUnion : false, observationPaused : false,
		freeMucusSensation : [], freeMucusObservation : [], freeOther : [], temperature : null, temperatureTime : null, codifiedArrow : null,
		codifiedBleedingBrown : false, codifiedMucusObservation : [],
		comment : "", lastWriteClientUtc : null, lastWriteDb : null, revision : 0,
	};
	codified_code_fields.forEach(field => { day[field] = null; });
	return day;
}
export function is_blank(day) {
	const blank = blank_day(day.date);
	return Object.keys(blank).every(key => day_meta.includes(key) || JSON.stringify(day[key]) === JSON.stringify(blank[key]));
}

// The day the server will hold once it has taken a POST /api/v3/day/{date} body, as far as the page can tell.
export function day_from_body(body, previous) {
	const baby = !!body.stampBaby;
	const temperature = body.temperature > 0;
	const day = Object.assign(blank_day(body.date), {
		cycleFirstDay : !!body.cycleFirstDay,
		dayNotObserved : !!body.dayNotObserved,
		stampColor : body.stampColor || (baby ? "White" : null),
		stampBaby : baby,
		isPeak : !!body.isPeak,
		counterStart : body.counterStart > 0 ? body.counterStart : null,
		sexUnion : !!body.sexUnion,
		observationPaused : !!body.observationPaused,
		freeMucusSensation : (body.freeMucusSensation || []).slice(),
		freeMucusObservation : (body.freeMucusObservation || []).slice(),
		freeOther : (body.freeOther || []).slice(),
		temperature : temperature ? body.temperature : null,
		temperatureTime : temperature && body.temperatureTime ? body.temperatureTime : null,
		codifiedArrow : body.codifiedArrow || null,
		codifiedBleedingBrown : !!body.codifiedBleedingBrown,
		codifiedMucusObservation : (body.codifiedMucusObservation || []).slice(),
		comment : body.comment || "",
		lastWriteClientUtc : body.lastWriteClientUtc ? body.lastWriteClientUtc.replace(" ", "T").replace(/Z?$/, "Z") : null,
		lastWriteDb : previous ? previous.lastWriteDb : null,
		// the version of the server this day was written over (a `revision` in the body is no condition: the queue holds the base)
		revision : previous ? previous.revision ?? 0 : 0,
	});
	codified_code_fields.forEach(field => { day[field] = body[field] === "" ? null : body[field] ?? null; });
	return day;
}

// The content of a day as the server would store it, for a comparison: the texts in their stored form, the label lists as sets, the values
// the server reads back otherwise (a White stamp without the baby is no stamp, "06:45" is "06:45:00", two decimals of a temperature).
function stored_content(day) {
	const out = {};
	const blank = blank_day(day.date);
	Object.keys(blank).forEach((key) => {
		if (!day_meta.includes(key)) out[key] = day[key] === undefined ? blank[key] : day[key];
	});
	["freeMucusSensation", "freeMucusObservation", "freeOther"].forEach((key) => { out[key] = [...new Set((out[key] || []).map(clean_label))].sort(); });
	out.codifiedMucusObservation = [...new Set(out.codifiedMucusObservation || [])].sort();
	out.comment = clean_text(out.comment);
	out.temperature = out.temperature > 0 ? Math.round(out.temperature * 100) / 100 : null;
	out.temperatureTime = out.temperature !== null && out.temperatureTime ? (out.temperatureTime.length === 5 ? out.temperatureTime + ":00" : out.temperatureTime) : null;
	if (out.stampColor === "White" && !out.stampBaby) out.stampColor = null;
	out.counterStart = out.counterStart > 0 ? out.counterStart : null;
	codified_code_fields.concat(["stampColor", "codifiedArrow"]).forEach((key) => { if (out[key] === "" || out[key] === undefined) out[key] = null; });
	["cycleFirstDay", "dayNotObserved", "stampBaby", "isPeak", "sexUnion", "observationPaused", "codifiedBleedingBrown"].forEach((key) => { out[key] = !!out[key]; });
	return out;
}

// Do two Days hold the same thing once the server has stored them? Where they stand in their cycle, when and by whom they were written and
// their revision are set aside (the one case a conflict needs no one to choose: introduction, section 8, of the API).
export function same_day(a, b) {
	return JSON.stringify(stored_content(a)) === JSON.stringify(stored_content(b));
}

// The fields of two Days that differ, as the server would store them (day_meta set aside).
export function differing_fields(a, b) {
	const left = stored_content(a), right = stored_content(b);
	return Object.keys(left).filter((key) => JSON.stringify(left[key]) !== JSON.stringify(right[key]));
}

// a Day of the API -> the flat shape the screens draw. `descriptions` is the list of known descriptions, to recover their ids.
export function day_from_api(d, descriptions) {
	return {
		date_obs : d.date,
		cycle : d.cycleStartDate,
		pos : d.cycleDay,
		cycle_1st_day : d.cycleFirstDay,
		day_not_observed : d.dayNotObserved,
		stamp : stamp_from_api(d),
		is_peak : d.isPeak,
		counter_start : d.counterStart,
		union_sex : d.sexUnion,
		observation_paused : d.observationPaused,
		temperature : d.temperature,
		time_temp_taken : d.temperatureTime,
		fc_score : fc_score_from_api(d),
		fc_flow : d.codifiedBleedingObservation ?? null,
		fc_sensation : d.codifiedMucusSensation ?? null,
		fc_letters : d.codifiedMucusObservation || [],
		fc_arrow : arrow_from_api[d.codifiedArrow] || "",
		comment : d.comment,
		description : of_day(d, descriptions),
		last_write : d.lastWriteClientUtc || d.lastWriteDb || null,
	};
}

// The fields of the day form ([{name, value}], what serializeArray() gives; flat names: date, stamp, baby, fc_score, fc_arrow, temp,
// time_temp_taken, counter_start, is_peak, union_sex, cycle_1st_day, day_not_observed, observation_paused, comment, description[],
// last_write_client_UTC; the individual fc_* boxes are scratch state that builds fc_score) -> the JSON body POST /api/v3/day expects.
// `unit` is the one the temperature of the form was typed in (the account's temperatureUnit): the body carries Celsius.
export function day_to_api(fields, descriptions, unit = "C") {
	const get = (n) => fields.filter(f => f.name == n).map(f => f.value);
	const get1 = (n) => { const v = get(n); return v.length ? v[0] : undefined; };
	return Object.assign({
		date : get1('date'),
		stampColor : {"R":"Red","G":"Green","Y":"Yellow","":null}[get1('stamp') || ''],
		stampBaby : get1('baby') == 'BB',
		codifiedArrow : arrow_to_api[get1('fc_arrow')] || null,
		temperature : get1('temp') ? to_celsius(parseFloat(get1('temp').replace(',', '.')), unit) : null,
		temperatureTime : get1('time_temp_taken') || null,
		counterStart : parseInt(get1('counter_start') || '0'),
		isPeak : get1('is_peak') == '1',
		sexUnion : get1('union_sex') == '1',
		cycleFirstDay : get1('cycle_1st_day') == '1',
		dayNotObserved : get1('day_not_observed') == '1',
		observationPaused : get1('observation_paused') == '1',
		comment : get1('comment') || '',
		lastWriteClientUtc : get1('last_write_client_UTC') || null,
	}, fc_score_to_codified(get1('fc_score') || ''),
	// a chip stands for a description by its name, which is what a day carries it by
	to_day_fields(get('description[]'), descriptions));
}
