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

/* The FertilityCare notation (VLB 10KL AD): one note typed and shown as text, and its six fields in the API. The text is an input and
** display format only, the API never sees it. The codes belong to the method, they are not text for the user.
**
** The note is the user's: every part holds any number of codes, in any order, even where the notation wants one code in its place. A
** note is refused (error, nothing saved) only when it holds something that is no code. A note that breaks the notation but holds only
** codes is saved all the same, with a warning (fc_note_problems). */

const FLOWS = ["VH", "VL", "H", "M", "L"];   // VL before L
const DISCHARGES = ["10DL", "10SL", "10WL", "10", "2W", "0", "2", "4", "6", "8"];   // the longest code first
const LETTERS = ["B", "C", "G", "K", "P", "Y", "R", "L"];   // the order the server answers them in
const NUMBERS = ["X1", "X2", "X3", "AD"];
const PAINS = ["RAP", "LAP", "AP"];

// The codes of each field in the order the server answers them in (the order of its SET columns), which the lists of a Day keep.
export const FC_ORDER = {
	codifiedBleedingObservation : ["VH", "H", "M", "L", "VL"],
	codifiedMucusSensation : ["0", "2", "2W", "4", "6", "8", "10", "10DL", "10SL", "10WL"],
	codifiedMucusObservation : LETTERS,
	codifiedNumberObservations : NUMBERS,
	codifiedPainObservations : ["AP", "RAP", "LAP"],
};
export const fc_in_order = (field, codes) => FC_ORDER[field].filter((code) => (codes || []).includes(code));

const starts_with_code = (text, codes) => codes.find((code) => text.startsWith(code));

// What a note may look like to follow the notation: each part once, in the order of the notation. Whatever the server can hold has a
// spelling that passes, and whatever passes is read whole by fc_score_to_codified (C/K is C and K). A note that does not pass is saved
// all the same when it holds only codes (a warning).
export const fc_note_regex = /^\s*((VH|VL|H|M|L(?!AP))\s*B?|B)?\s*(10DL|10SL|10WL|10|2W|[02468])?\s*(C\/K|[BCGKLPYR]){0,8}\s*(X[123]|AD)?\s*(RAP|LAP|AP)?\s*$/i;

/* A note cut into codes, whatever their order: [{part, code}] with `part` one of "bleeding", "discharge", "letters", "number", "pain" or
** "unknown" (not a code: one character). L is the light flow only first in the note (a note starting with a space has no flow: " L" is
** the letter), any other L the lubricative letter; RAP and LAP are pains, never a letter and then AP; a B is brown only beside the flows
** at the head of the note, anywhere else it is a letter of the mucus. */
function fc_note_tokens(str) {
	const text = String(str ?? "").toUpperCase();
	const tokens = [];
	let rest = text.trimStart();
	let first = !/^\s/.test(text);
	while (rest !== "") {
		let part, code;
		if ((code = starts_with_code(rest, PAINS))) part = "pain";
		else if ((code = starts_with_code(rest, NUMBERS))) part = "number";
		else if ((code = starts_with_code(rest, DISCHARGES))) part = "discharge";
		else if ((code = starts_with_code(rest, first ? FLOWS : ["VH", "VL", "H", "M"]))) part = "bleeding";
		else if (rest.startsWith("C/K")) { part = "letters"; code = "C/K"; }
		else if (rest.startsWith("B") && tokens.every((token) => token.part === "bleeding") && !tokens.some((token) => token.code === "B")) { part = "bleeding"; code = "B"; }
		else if (LETTERS.includes(rest[0])) { part = "letters"; code = rest[0]; }
		else { part = "unknown"; code = rest[0]; }
		tokens.push({ part, code });
		first = false;
		rest = rest.slice(code.length).trimStart();
	}
	return tokens;
}

// Can this note be saved: does it hold nothing but codes? (An empty note can.)
export function fc_note_is_storable(str) {
	return !fc_note_tokens(str).some((token) => token.part === "unknown");
}

/* What is wrong with a note, one problem per part of the notation: [{part, found, level}] with `part` one of "bleeding", "discharge",
** "letters", "number", "pain" (a part given twice or too many letters), "order" (parts out of order) or "unknown" (not a code), `found`
** the codes or characters concerned, `level` "error" for what is no code (the note cannot be saved) and "warning" for the rest (the note
** is saved though it breaks the notation). An empty list for a note that follows the notation; for one that does not, never empty. */
export function fc_note_problems(str) {
	const text = String(str ?? "").toUpperCase();
	if (fc_note_regex.test(text)) return [];
	const RANK = { bleeding: 0, discharge: 1, letters: 2, number: 3, pain: 4 };
	const tokens = fc_note_tokens(text);
	const problems = [];
	const found_in = (part) => tokens.filter((token) => token.part === part).map((token) => token.code);
	for (const part of ["bleeding", "discharge", "number", "pain"]) {
		const codes = found_in(part).filter((code) => part !== "bleeding" || code !== "B");   // brown comes once beside the flows
		if (codes.length > 1) problems.push({ part, found: codes.join(" "), level: "warning" });
	}
	if (found_in("letters").length > 8) problems.push({ part: "letters", found: found_in("letters").join(" "), level: "warning" });
	const unknown = found_in("unknown");
	if (unknown.length) problems.push({ part: "unknown", found: unknown.join(" "), level: "error" });
	const firsts = tokens.filter((token, at) => token.part !== "unknown" && tokens.findIndex((other) => other.part === token.part) === at);
	const letters_apart = tokens.filter((token) => token.part === "letters").some((token, at, all) => all.length > 1 && tokens.indexOf(token) - tokens.indexOf(all[0]) !== at);
	if (firsts.some((token, at) => at > 0 && RANK[token.part] < RANK[firsts[at - 1].part]) || letters_apart) problems.push({ part: "order", found: "", level: "warning" });
	if (!problems.length) problems.push({ part: "order", found: "", level: "warning" });   // never an empty answer for a note that breaks the notation
	return problems;
}

// A note -> the six fields of the API (lists of codes in the server's order, each once). Every code of the note counts, wherever it stands.
// The notation has one B, brown or black bleeding: it is in the letters only beside a discharge ("6BC"), anywhere else it is
// codifiedBleedingBrown. What is no code is left out (fc_note_is_storable tells it first).
export function fc_score_to_codified(str) {
	const found = { bleeding: [], discharge: [], letters: [], number: [], pain: [] };
	let brown = false;
	for (const { part, code } of fc_note_tokens(str)) {
		if (part === "unknown") continue;
		if (part === "bleeding" && code === "B") brown = true;
		else if (code === "C/K") found.letters.push("C", "K");
		else found[part].push(code);
	}
	if (found.discharge.length === 0 && found.letters.includes("B")) brown = true;
	return {
		codifiedBleedingObservation : fc_in_order("codifiedBleedingObservation", found.bleeding),
		codifiedBleedingBrown : brown,
		codifiedMucusSensation : fc_in_order("codifiedMucusSensation", found.discharge),
		codifiedMucusObservation : fc_in_order("codifiedMucusObservation", found.letters.filter((letter) => letter !== "B" || found.discharge.length > 0)),
		codifiedNumberObservations : fc_in_order("codifiedNumberObservations", found.number),
		codifiedPainObservations : fc_in_order("codifiedPainObservations", found.pain),
	};
}

// The six fields of a Day -> the note shown: "VLB 10KL AD", "LB". The flows are written with the light one first (an L is the light flow only
// first in a note), the brown after them. The letter L alone starts with a space (" L"): "L" is the light flow.
export function fc_score_from_api(d) {
	const list = (field) => Array.isArray(d[field]) ? d[field] : [];
	const flows = list("codifiedBleedingObservation");
	const flow = (flows.includes("L") ? "L" : "") + flows.filter((code) => code !== "L").join("") + (d.codifiedBleedingBrown ? "B" : "");
	const discharge = list("codifiedMucusSensation").join("");
	const letters = list("codifiedMucusObservation");
	const parts = [flow, discharge + letters.join(""), list("codifiedNumberObservations").join(""), list("codifiedPainObservations").join("")];
	const note = parts.filter((part) => part !== "").join(" ");
	return flow === "" && discharge === "" && letters[0] === "L" ? " " + note : note;
}

/* The boxes of the day form, by id ("fc_" and the code, in lower case; the light flow is fc_flow_l, fc_l is the letter L, fc_b is brown, and
** fc_r the red letter). The letter B has no box. Every box is free: ticking one unticks none. */
const box_of = (code) => "fc_" + code.toLowerCase();
const flow_box = (code) => code === "L" ? "fc_flow_l" : box_of(code);

// The boxes ticked -> the note. A letter B typed beside a discharge stays while there is a discharge: `note` is the note before the change.
export function fc_note_from_boxes(boxes, note) {
	const ticked = (field, id = box_of) => FC_ORDER[field].filter((code) => boxes.includes(id(code)));
	const discharge = ticked("codifiedMucusSensation");
	const typed_b = discharge.length > 0 && fc_score_to_codified(note).codifiedMucusObservation.includes("B");
	return fc_score_from_api({
		codifiedBleedingObservation : ticked("codifiedBleedingObservation", flow_box),
		codifiedBleedingBrown : boxes.includes("fc_b"),
		codifiedMucusSensation : discharge,
		codifiedMucusObservation : [...(typed_b ? ["B"] : []), ...LETTERS.filter((letter) => letter !== "B" && boxes.includes(box_of(letter)))],
		codifiedNumberObservations : ticked("codifiedNumberObservations"),
		codifiedPainObservations : ticked("codifiedPainObservations"),
	});
}

// The note -> the boxes ticked.
export function fc_boxes_from_note(text) {
	const note = fc_score_to_codified(text);
	return [
		...note.codifiedBleedingObservation.map(flow_box),
		...(note.codifiedBleedingBrown ? ["fc_b"] : []),
		...note.codifiedMucusSensation.map(box_of),
		...note.codifiedNumberObservations.map(box_of),
		...note.codifiedPainObservations.map(box_of),
		...note.codifiedMucusObservation.filter((letter) => letter !== "B").map(box_of),
	];
}
