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
import * as dates from "../../js/model/dates.js";
import { to_unit } from "../../js/model/temperature.js";
import { temperature_unit } from "../../js/model/format.js";
import { cycle_span } from "../../js/model/cycles.js";
import { moncycle_store } from "../../js/model/store.js";
import { thermal_average, thermal_line, offset_in, thermal_axis_max, SHOWN_DECIMALS } from "../../js/model/thermal_average.js";
import { t } from "../../js/core/i18n.js";
import { by_id, display, is_hidden } from "../../js/core/dom.js";
import { load_chart } from "../../js/vendor/chart.js";
import { state } from "./state.js";
import { palette, curve_style, day_colours, peak_plugin, tap_plugin, close_tooltip, layout_padding, draw_thermal_label, scales, tooltip } from "./chart_style.js";

// The thermal average line (see model/thermal_average.js): a second dataset of two points spanning the cycle, flagged `thermal`, which the
// tooltip and the legend leave out; its label is drawn by this small plugin, inside the plot. The chart plots the account's unit (`temperatureUnit`),
// like the line and its label.
const thermal_plugin = {
	id: "thermal_label",
	afterDatasetsDraw(chart) {
		const dataset = chart.data.datasets.find((one) => one.thermal);
		if (!dataset || !dataset.label_text) return;
		draw_thermal_label(chart, dataset.label_text, chart.scales.y.getPixelForValue(dataset.data[Object.keys(dataset.data)[0]]));
	}
};

// A tap outside a chart, or Escape, closes the tooltip a tap opened (on a phone nothing else would: no pointer leaves the chart). Once for the page.
let watching_taps = false;
function watch_outside_taps() {
	if (watching_taps) return;
	watching_taps = true;
	const close_all = (except) => Object.values(state.graphs).forEach(function (chart) {
		if (chart.canvas !== except && close_tooltip(chart)) chart.update("none");
	});
	document.addEventListener("pointerdown", (event) => close_all(event.target));
	document.addEventListener("keydown", (event) => { if (event.key === "Escape") close_all(null); });
}

// The x labels of the peak days of a cycle (the ISO dates, which are the labels of state.graph_data too).
function peak_labels(id) {
	return Object.entries(state.graph_days[id] || {}).filter(([, day]) => day.is_peak).map(([date]) => date);
}

// The line of a cycle from the days held, or null (the account's `thermalAverage` is off, or there is no average). {at, unit, label, text}: the
// rounded H in the account's unit (where the line is on the axis), the label drawn beside it ("37.70°C (+0.30°C)"), and the text alternative of
// the chart, all from the same rounded H. The setting is read at every draw; a change of it changes structure_of, which draws the cycles again.
function thermal_reference(id) {
	if (moncycle_store.setting("thermalAverage") !== true) return null;
	const held = state.graph_days[id] || {};
	const days = Object.entries(held).map(([date, day]) => ({date, temperature: day.temperature}));
	const peaks = Object.entries(held).filter(([, day]) => day.is_peak).map(([date]) => date);
	const average = thermal_average(days, peaks);
	if (average === null) return null;
	const unit = temperature_unit();
	const line = thermal_line(average, unit);
	const slots = {value: line.toFixed(SHOWN_DECIMALS[unit]), unit, delta: offset_in(unit).toFixed(2)};
	return {at: line, unit, label: t("timeline.thermal_average_label", slots), text: t("timeline.thermal_average_alt", slots)};
}

// The chart of a cycle, once Chart.js is there (it is loaded when the first one is asked for); then it is drawn from the data held.
export async function cycle2graph(id) {
	const Chart = await load_chart();
	// the cycles can have been drawn again, or the screen left, while the library came
	const canvas = by_id(`canvas-c-${id}`);
	if (!canvas || state.graphs[id]) return;
	const p = palette();
	const holder = {};   // the chart, for the segments of the curve, whose context has none (see chart_style.js)
	watch_outside_taps();
	const chart = new Chart(canvas, {
		type: 'line',
		data: {
			datasets: [{data: state.graph_data[id], ...curve_style(holder)}]
		},
		// the palette is on the chart object before its first drawing, which happens inside the constructor (see chart_style.js)
		plugins: [{id: "palette", beforeInit: (chart) => { chart.palette = p; holder.chart = chart; }}, peak_plugin, thermal_plugin, tap_plugin],
		options: {
			responsive: true,
			maintainAspectRatio: false,
			layout: {padding: layout_padding},
			interaction: {mode: "index", intersect: false},   // a tap anywhere above a day shows it
			scales: scales(p),
			plugins: {
				legend: {
					display: false,
					labels: {filter: (item, data) => !data.datasets[item.datasetIndex].thermal}
				},
				tooltip: tooltip(p)
			}
		}
	});
	state.graphs[id] = chart;
	graph_update(id);
}

export function graph_update(id) {
	// the chart is made when the library has come; it is updated from the data then
	const chart = state.graphs[id];
	if (!chart) return;
	let empty = true;
	for (let k in state.graph_data[id]) if (empty && !isNaN(state.graph_data[id][k])) empty = false;
	const box = by_id("graph-c-" + id);
	box.setAttribute("empty", empty ? 1 : 0);
	if (empty) {
		display(box, false);
		return;
	}
	if (!is_hidden(by_id("contenu-c-" + id))) display(box, true);
	chart.data.datasets[0].data = state.graph_data[id];
	chart.days = state.graph_days[id] || {};
	const labels = peak_labels(id), x_labels = Object.keys(state.graph_data[id]);
	// the heat of a point is read on its Celsius (state.graph_days), whatever unit the curve is drawn in
	if (chart.palette) chart.point_colours = x_labels.map((date) => day_colours(chart.palette, chart.days[date], chart.days[date] && chart.days[date].temperature));
	chart.peak_line = {labels, indexes: labels.map((label) => x_labels.indexOf(label)), glyph: t("timeline.peak_mucus")};
	set_thermal_line(chart, id);
	chart.update();
}

// The thermal average line of a chart, from the days held: the dataset after the temperatures (none when the option is off or there is no
// average, which leaves the chart as it was), the text alternative, and the top of the axis raised when the line would be above it.
function set_thermal_line(chart, id) {
	const canvas = chart.canvas;
	const reference = thermal_reference(id);
	chart.data.datasets = chart.data.datasets.slice(0, 1);
	chart.options.scales.y.suggestedMax = undefined;
	canvas.removeAttribute("role");
	canvas.removeAttribute("aria-label");
	if (!reference) return;
	const labels = Object.keys(state.graph_data[id]);
	const spanning = {[labels[0]]: reference.at, [labels[labels.length - 1]]: reference.at};
	chart.data.datasets.push({
		thermal: true,
		label_text: reference.label,
		data: spanning,
		fill: false,
		borderColor: chart.palette ? chart.palette.thermal : palette().thermal,   // --thermal of css/theme.css
		borderWidth: 1,
		borderDash: [6, 4],
		pointRadius: 0,
		pointHitRadius: 0,
		pointHoverRadius: 0,
		tension: 0,
	});
	const top = Math.max(...Object.values(state.graph_data[id]).filter((value) => !isNaN(value)));
	chart.options.scales.y.suggestedMax = thermal_axis_max(reference.at, top, reference.unit);   // above the highest temperature: room for the label
	canvas.setAttribute("role", "img");
	canvas.setAttribute("aria-label", reference.text);
}

// Whether `date` is a day of the cycle that starts on `cycle`, as the timeline draws it (cycle_span: a pause ends the cycle, the days after it up
// to the next start belong to no cycle). A cycle the account does not list is left as it is.
function in_cycle(cycle, date) {
	const starts = state.constante.all_cycles_1st_day || [];
	const index = starts.indexOf(cycle);
	if (index < 0) return true;
	const span = cycle_span(starts, state.constante.all_observation_paused_dates || [], index);
	return date >= cycle && date <= dates.str(span.end_date);
}

// The temperature the curve shows for a day, in Celsius, or NaN (no point): none on a day marked "not observed", whose row shows none either.
// The curve and the thermal average take this same value, so that the average is made of exactly the points drawn.
function charted_temperature(day) {
	return day.day_not_observed ? NaN : parseFloat(day.temperature);
}

// The days of a cycle for its chart, keyed by ISO date (Chart.js shows the day of the cycle on the axis and the date in the tooltip): the curve in
// state.graph_data (in the account's unit, as the axis shows it; NaN for no point), and in state.graph_days (Celsius) what the thermal average,
// the colours of the points, the peak and the tooltip read.
export function graph_preparation_data(data) {
	Object.entries(data).forEach(function ([o_date, o_data]) {
		if (!in_cycle(o_data.cycle, o_date)) return;
		if (state.graph_data[o_data.cycle] == undefined) state.graph_data[o_data.cycle] = {};
		const celsius = charted_temperature(o_data);
		state.graph_data[o_data.cycle][o_date] = to_unit(celsius, temperature_unit());
		if (state.graph_days[o_data.cycle] == undefined) state.graph_days[o_data.cycle] = {};
		state.graph_days[o_data.cycle][o_date] = {temperature: celsius, is_peak: !!o_data.is_peak, pos: o_data.pos || null, stamp: o_data.stamp || ""};
		if (state.graphs[o_data.cycle]) graph_update(o_data.cycle);
	});
}
