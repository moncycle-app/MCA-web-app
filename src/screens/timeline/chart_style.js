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

/* The look of the temperature chart of a cycle (chart_view.js holds its data). Every colour is a variable of css/theme.css, read when a chart is
** made (`palette`) and kept on the chart object (`chart.palette`); the script only mixes them. What the drawings need (`chart.days`: the days of
** the cycle by ISO date, `chart.peak_line`: the peak days, `chart.point_colours`: the colours of each point) is on the chart object too, NEVER in
** `chart.options`: Chart.js wraps its options in proxies that resolve every key (an array breaks them) and cannot be assigned into themselves.
**  - each point takes a colour of its day (CURVE_COLOURS): its stamp's, as in the timeline (the default), or its temperature's, as the timeline's
**    temperature pills; the curve between two points goes from the colour of one to the colour of the other; smooth (monotone: no bump above or
**    under a reading) with rounded joins;
**  - the peak day: a soft band and a thin line in --temp-hot from a badge (the app's peak emoji on a disc) above the plot, and its point larger,
**    ringed in --temp-hot;
**  - the x axis counts the days of the cycle; a tap (or the pointer) near a day shows its day number, date, temperature, stamp and peak, and a
**    second tap on the same day, a tap outside the chart or Escape closes it (tap_plugin, close_tooltips);
**  - the thermal average label sits in a rounded pill. */
import { heat } from "../../js/model/temperature.js";
import { date_compact, format_temperature, temperature_unit } from "../../js/model/format.js";
import * as dates from "../../js/model/dates.js";
import { t } from "../../js/core/i18n.js";

// What colours the points and the curve: "stamp" (the day's stamp) or "heat" (the temperature, from --temp-cold to --temp-hot).
export const CURVE_COLOURS = "stamp";

export const css_color = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// The colours of a chart, from css/theme.css.
export function palette() {
	return {
		cold: css_color("--temp-cold"), hot: css_color("--temp-hot"), bg: css_color("--bg"), ink: css_color("--ink"), muted: css_color("--muted"),
		line: css_color("--line"), card: css_color("--card"), thermal: css_color("--thermal"), font: css_color("--font"),
		red: css_color("--red"), green: css_color("--green"), yellow: css_color("--yellow"), white: css_color("--white"),
		white_edge: css_color("--white-edge"), neutral: css_color("--neutral"),
	};
}

// "#rrggbb" or "#rgb" -> [r, g, b], null for anything else
function rgb(color) {
	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color).trim());
	if (!hex) return null;
	const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
	return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
}
// `ratio` of `to` in `from`, in sRGB like color-mix(in srgb, ...) of timeline.css; a colour that is no hex gives the nearer end
export function mix(from, to, ratio) {
	const a = rgb(from), b = rgb(to);
	if (!a || !b) return ratio < 0.5 ? from : to;
	return "#" + a.map((value, i) => Math.round(value + (b[i] - value) * ratio).toString(16).padStart(2, "0")).join("");
}
// a colour with an alpha, for the fills that let the curve show through
export function with_alpha(color, alpha) {
	const c = rgb(color);
	return c ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})` : color;
}
// the colour of a temperature (Celsius), as its pill in the timeline
export const heat_color = (p, celsius) => mix(p.cold, p.hot, heat(celsius));

// The colours of a day's point: {fill, edge, line}. By stamp: red, green, yellow (a stamp with a baby in its colour), the white one (its edge and
// its piece of curve in --white-edge, which shows on a light page), none: --neutral; the edge is the fill (a ring of the page's colour would cut
// the curve beside each point, and vanish on a dark page). By heat: the page's background ringed in the temperature's colour.
export function day_colours(p, day, celsius, by = CURVE_COLOURS) {
	if (by === "heat") {
		const colour = heat_color(p, celsius);
		return { fill: p.bg, edge: colour, line: colour };
	}
	const stamp = (day && day.stamp) || "";
	const colour = { R: p.red, G: p.green, Y: p.yellow }[stamp.replace("BB", "")];
	if (colour) return { fill: colour, edge: colour, line: colour };
	if (stamp === "BB") return { fill: p.white, edge: p.white_edge, line: p.white_edge };
	return { fill: p.neutral, edge: p.neutral, line: p.neutral };
}

const on_peak = (context) => context.type === "data" && !!context.chart.peak_line && context.chart.peak_line.indexes.includes(context.dataIndex);
const colours_at = (chart, index) => (chart.point_colours && chart.point_colours[index]) || { fill: chart.palette.neutral, edge: chart.palette.bg, line: chart.palette.neutral };

// The piece of curve between two points: from the colour of the first to the colour of the second. A segment's context has no chart (Chart.js
// gives it p0, p1 and their indexes only): `holder.chart` is set by a beforeInit plugin (chart_view.js); before it, the dataset's own colour.
function segment_colour(holder, context) {
	const chart = holder.chart;
	if (!chart || !chart.palette) return undefined;
	const from = colours_at(chart, context.p0DataIndex).line, to = colours_at(chart, context.p1DataIndex).line;
	if (from === to || !Number.isFinite(context.p0.x) || !Number.isFinite(context.p1.x) || context.p0.x === context.p1.x) return from;
	const gradient = chart.ctx.createLinearGradient(context.p0.x, 0, context.p1.x, 0);
	gradient.addColorStop(0, from);
	gradient.addColorStop(1, to);
	return gradient;
}

// The options of the curve's dataset (scriptable ones are read at every update, from `chart.palette`, `chart.point_colours`, `chart.peak_line`).
// `holder`: {chart}, filled once the chart exists, for the segments.
export function curve_style(holder = {}) {
	return {
		fill: false,
		borderColor: (context) => context.chart.palette ? context.chart.palette.neutral : undefined,
		segment: { borderColor: (context) => segment_colour(holder, context) },
		borderWidth: 3,
		borderJoinStyle: "round",
		borderCapStyle: "round",
		cubicInterpolationMode: "monotone",
		pointRadius: (context) => on_peak(context) ? 6 : 3.5,
		pointHoverRadius: (context) => on_peak(context) ? 7.5 : 5.5,
		pointHitRadius: 8,   // a finger finds the point
		pointBorderWidth: (context) => on_peak(context) ? 3 : 1.5,
		pointHoverBorderWidth: (context) => on_peak(context) ? 3 : 1.5,
		pointBackgroundColor: (context) => colours_at(context.chart, context.dataIndex).fill,
		pointBorderColor: (context) => on_peak(context) ? context.chart.palette.hot : colours_at(context.chart, context.dataIndex).edge,
		pointHoverBackgroundColor: (context) => colours_at(context.chart, context.dataIndex).fill,
		pointHoverBorderColor: (context) => on_peak(context) ? context.chart.palette.hot : colours_at(context.chart, context.dataIndex).edge,
	};
}

// ---- closing the tooltip: a second tap on the day it shows, a tap outside the chart, Escape ----
export function close_tooltip(chart) {
	if (!chart.tooltip || !chart.tooltip.getActiveElements().length) return false;
	chart.tooltip.setActiveElements([], { x: 0, y: 0 });
	chart.setActiveElements([]);
	chart.tapped_index = null;
	return true;
}
// After the tooltip has taken the click (the plugins of a chart run after the registered ones, Chart.js's tooltip among them): the day the tooltip
// shows is the one tapped; tapped again, it closes.
export const tap_plugin = {
	id: "tap_toggle",
	afterEvent(chart, args) {
		if (args.event.type !== "click") return;
		const active = chart.tooltip ? chart.tooltip.getActiveElements() : [];
		const index = active.length ? active[0].index : null;
		if (index !== null && index === chart.tapped_index) {
			close_tooltip(chart);
			args.changed = true;
		}
		else chart.tapped_index = index;
	}
};

// ---- the peak day ----
// gap: between the badge and the plot, more than the largest point (radius 8 and its ring, on hover), which can stand on the top of the plot
export const PEAK = { band: 14, band_alpha: 0.16, line: 1.5, badge: 11, emoji: 13, gap: 12 };
const has_peak = (chart) => !!chart.peak_line && chart.peak_line.labels.length > 0;
const peak_xs = (chart) => (has_peak(chart) ? chart.peak_line.labels : []).map((label) => chart.scales.x.getPixelForValue(label)).filter(Number.isFinite);
const badge_y = (chart) => chart.chartArea.top - PEAK.gap - PEAK.badge;

// Where to write `text` so that its ink (not its line box) is centred on x, y: with textAlign "left" and textBaseline "alphabetic", from the glyph's
// own bounds (measureText). An emoji's line box differs by font, which put it off the centre of its disc. A canvas without those bounds: the
// line box's centre.
export function centred_text_origin(metrics, x, y) {
	const { actualBoundingBoxLeft: left, actualBoundingBoxRight: right, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = metrics;
	if (![left, right, ascent, descent].every(Number.isFinite)) return null;
	return { x: x - (right - left) / 2, y: y + (ascent - descent) / 2 };
}
function draw_centred(ctx, text, x, y) {
	ctx.textAlign = "left";
	ctx.textBaseline = "alphabetic";
	const origin = centred_text_origin(ctx.measureText(text), x, y);
	if (origin) return ctx.fillText(text, origin.x, origin.y);
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText(text, x, y);
}

export const peak_plugin = {
	id: "peak_line",
	// behind the curve: the band and the line, from under the badge to the bottom of the plot
	beforeDatasetsDraw(chart) {
		const xs = peak_xs(chart);
		if (!xs.length) return;
		const { ctx, chartArea } = chart;
		const top = badge_y(chart) + PEAK.badge;
		ctx.save();
		ctx.fillStyle = with_alpha(chart.palette.hot, PEAK.band_alpha);
		ctx.strokeStyle = chart.palette.hot;
		ctx.lineCap = "round";
		ctx.lineWidth = PEAK.line;
		xs.forEach(function (x) {
			ctx.beginPath();
			if (ctx.roundRect) ctx.roundRect(x - PEAK.band / 2, chartArea.top, PEAK.band, chartArea.bottom - chartArea.top, PEAK.band / 2);
			else ctx.rect(x - PEAK.band / 2, chartArea.top, PEAK.band, chartArea.bottom - chartArea.top);
			ctx.fill();
			ctx.beginPath();
			ctx.moveTo(x, top);
			ctx.lineTo(x, chartArea.bottom);
			ctx.stroke();
		});
		ctx.restore();
	},
	// above the plot (layout_padding leaves the room): the badge, which never covers a point; the app's peak emoji (`timeline.peak_mucus`) on a disc
	// of the page's colour, so that its own colours show, ringed in --temp-hot
	afterDatasetsDraw(chart) {
		const xs = peak_xs(chart);
		if (!xs.length) return;
		const ctx = chart.ctx, y = badge_y(chart);
		xs.forEach(function (x) {
			ctx.save();
			ctx.beginPath();
			ctx.arc(x, y, PEAK.badge, 0, 2 * Math.PI);
			ctx.fillStyle = chart.palette.bg;
			ctx.fill();
			ctx.lineWidth = 2;
			ctx.strokeStyle = chart.palette.hot;
			ctx.stroke();
			ctx.font = PEAK.emoji + "px " + chart.palette.font;
			draw_centred(ctx, chart.peak_line.glyph || "", x, y);
			ctx.restore();
		});
	}
};

// the room around the plot: above it, the badge of a peak day when there is one
export const layout_padding = (context) => ({ top: has_peak(context.chart) ? 2 * PEAK.badge + PEAK.gap + 3 : 10, right: 8, left: 2, bottom: 2 });

// ---- the thermal average label: a rounded pill beside its line, at the first place that covers no point of the curve (right then left, above
// then under the line); when every place covers one, at the right above the line ----
const PILL = { height: 20, padding: 7, margin: 4, clearance: 5 };
export function pill_place(area, line_y, width, points) {
	const tops = [line_y - PILL.height - PILL.margin, line_y + PILL.margin].filter((top) => top >= area.top && top + PILL.height <= area.bottom);
	const lefts = [area.right - PILL.margin - width, area.left + PILL.margin];
	const places = lefts.flatMap((left) => tops.map((top) => ({ left, top })));   // right above, right under, left above, left under
	const free = places.find((place) => !points.some((point) =>
		point.x >= place.left - PILL.clearance && point.x <= place.left + width + PILL.clearance &&
		point.y >= place.top - PILL.clearance && point.y <= place.top + PILL.height + PILL.clearance));
	return free || places[0] || { left: lefts[0], top: Math.max(area.top, line_y - PILL.height - PILL.margin) };
}
export function draw_thermal_label(chart, text, y) {
	const { ctx, chartArea } = chart;
	const p = chart.palette;
	const points = chart.getDatasetMeta(0).data.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y) && !point.skip);
	ctx.save();
	ctx.font = "12px " + p.font;
	const width = ctx.measureText(text).width + 2 * PILL.padding;
	const { left, top } = pill_place(chartArea, y, width, points);
	ctx.beginPath();
	if (ctx.roundRect) ctx.roundRect(left, top, width, PILL.height, PILL.height / 2); else ctx.rect(left, top, width, PILL.height);
	ctx.fillStyle = with_alpha(p.bg, 0.85);
	ctx.fill();
	ctx.lineWidth = 1;
	ctx.strokeStyle = with_alpha(p.thermal, 0.6);
	ctx.stroke();
	ctx.fillStyle = p.thermal;
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText(text, left + width / 2, top + PILL.height / 2 + 0.5);
	ctx.restore();
}

// ---- the axes ----
// the day of the cycle of a date of the chart (the copy's cycleDay; else its place among the days held)
export function day_number(chart, iso) {
	const days = chart.days || {};
	const day = days[iso];
	if (day && day.pos) return day.pos;
	const index = Object.keys(days).indexOf(iso);
	return index < 0 ? "" : index + 1;
}
export function scales(p) {
	return {
		x: {
			grid: { display: false },
			border: { display: false },
			ticks: { color: p.muted, maxRotation: 0, autoSkipPadding: 10, callback(value) { return String(day_number(this.chart, this.getLabelForValue(value))); } },
			title: { display: true, text: t("timeline.chart_x_title"), color: p.muted, font: { size: 11 } },
		},
		y: {
			grid: { color: with_alpha(p.muted, 0.18) },
			border: { display: false, dash: [3, 4] },
			ticks: { color: p.muted, padding: 6, maxTicksLimit: 7 },
		},
	};
}

// ---- the tooltip: the day under a tap or the pointer ----
const STAMP_KEYS = { R: "timeline.chart_stamp_red", G: "timeline.chart_stamp_green", Y: "timeline.chart_stamp_yellow" };
// the lines that tell a day's stamp and peak
export function day_notes(day) {
	const notes = [];
	if (!day) return notes;
	const stamp = day.stamp || "";
	const colour = stamp.replace("BB", "");
	if (STAMP_KEYS[colour]) notes.push(t(STAMP_KEYS[colour]) + (stamp.includes("BB") ? " " + t("timeline.chart_baby") : ""));
	else if (stamp === "BB") notes.push(t("timeline.chart_stamp_white"));
	if (day.is_peak) notes.push(t("timeline.chart_peak"));
	return notes;
}
export function tooltip(p) {
	const day_of = (item) => (item.chart.days || {})[item.label];
	return {
		filter: (item) => !item.dataset.thermal && Number.isFinite(item.parsed.y),
		backgroundColor: with_alpha(p.card, 0.96), titleColor: p.ink, bodyColor: p.ink, footerColor: p.muted,
		borderColor: p.line, borderWidth: 1, cornerRadius: 12, padding: 10, caretSize: 6, caretPadding: 8, boxPadding: 5,
		titleFont: { weight: "bold" }, footerFont: { weight: "normal" },
		callbacks: {
			title: (items) => items.length ? [t("timeline.day_number", { n: day_number(items[0].chart, items[0].label) }), date_compact(dates.parse(items[0].label), true)] : [],
			// the day's Celsius, written in the account's unit (the curve is already in that unit: converting its value again would be wrong)
			label: (item) => t("timeline.chart_temperature", { value: format_temperature((day_of(item) || {}).temperature), unit: temperature_unit() }),
			labelColor: (item) => {
				const colours = colours_at(item.chart, item.dataIndex);
				return { borderColor: colours.edge, backgroundColor: colours.fill, borderWidth: 1, borderRadius: 5 };
			},
			footer: (items) => items.length ? day_notes(day_of(items[0])) : [],
		},
	};
}
