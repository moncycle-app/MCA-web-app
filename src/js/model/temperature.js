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

/* Celsius and Fahrenheit. The API and the local copy always carry Celsius; a person reads and types the unit of the account (`temperatureUnit`).
** Pure functions: model/format.js adds the account's unit. */

const round = (value, decimals) => Math.round(value * 10 ** decimals) / 10 ** decimals;

// Celsius -> the number of the unit: Fahrenheit on one decimal, Celsius as it is stored (two at most)
export function to_unit(celsius, unit = "C") {
	return unit === "F" ? round(celsius * 9 / 5 + 32, 1) : round(celsius, 2);
}
// a number of the unit -> Celsius on two decimals, what the API wants
export function to_celsius(value, unit = "C") {
	return round(unit === "F" ? (value - 32) * 5 / 9 : value, 2);
}

// How warm a temperature (Celsius) is drawn, from 0 (36.5° and under) to 1 (37.5° and over): the timeline's temperature pills mix --temp-cold and
// --temp-hot by it (timeline.css), and the chart's curve and points take the same colours.
const HEAT_COLD = 36.5;
const HEAT_HOT = 37.5;
export function heat(celsius) {
	return Math.min(1, Math.max(0, (celsius - HEAT_COLD) / (HEAT_HOT - HEAT_COLD))) || 0;
}

// The time a temperature was taken is told only when it is 30 minutes or more from the usual one, the mean of the recent times ("HH:MM[:SS]").
// With no recent time there is no usual one, so no shift.
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export function time_shifted(time, recent_times) {
	const usual = recent_times.reduce((sum, recent) => sum + minutes(recent), 0) / recent_times.length;
	return Math.abs(minutes(time) - usual) >= 30;
}
