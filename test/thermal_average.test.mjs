// The thermal average reference line of the temperature chart: the pure rule (model/thermal_average.js), the account's `thermalAverage` setting
// and what the chart does with it (a second dataset, the top of the axis). A mathematical reading aid: nothing is stored, queued or sent.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { install } from "./support/browser_stub.mjs";
import { install_fake_api } from "./support/fake_api.mjs";

install();
install_fake_api();
const catalog = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../src/i18n/${name}.json`, import.meta.url)), "utf8"));
const i18n = await import("/js/core/i18n.js");
const { thermal_average, thermal_line, round_shown, offset_in, thermal_axis_max } = await import("/js/model/thermal_average.js");
const { structure_of } = await import("/js/model/cycles.js");
const { heat } = await import("/js/model/temperature.js");
const { moncycle_store: store } = await import("/js/model/store.js");
const { add_days } = await import("/js/model/dates.js");
const { to_unit } = await import("/js/model/temperature.js");

// consecutive days from `start` with these temperatures (null: a day without temperature)
const run = (start, temperatures) => temperatures.map((temperature, i) => ({ date: add_days(start, i), temperature }));
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("no peak: the mean of the last 3 temperatures of the last run", () => {
	close(thermal_average(run("2026-05-01", [36.2, 36.3, 36.4, 36.5, 36.6])), 36.5);
	close(thermal_average(run("2026-05-01", [36.4, 36.5, 36.6])), 36.5);
	assert.equal(thermal_average([]), null);
	assert.equal(thermal_average(null), null);
});

test("no peak: a last run shorter than 3 gives null, even when an older run has 3 or more", () => {
	const days = [...run("2026-05-01", [36.2, 36.3, 36.4, 36.5]), ...run("2026-05-07", [36.6, 36.7])];
	assert.equal(thermal_average(days), null);
});

test("a gap of more than a day, or a day without temperature, ends a run", () => {
	const gap = [...run("2026-05-01", [36.2, 36.3]), ...run("2026-05-04", [36.4, 36.5])];   // the 3rd is missing from the list
	assert.equal(thermal_average(gap), null);
	assert.equal(thermal_average(run("2026-05-01", [36.2, 36.3, null, 36.5, 36.6])), null);
	assert.equal(thermal_average(run("2026-05-01", [36.2, 36.3, "", 36.5, 36.6])), null);
	assert.equal(thermal_average(run("2026-05-01", [36.2, 36.3, NaN, 36.5, 36.6])), null);
	close(thermal_average(run("2026-05-01", [36.0, null, 36.3, 36.4, 36.5])), 36.4);   // the last run is the 3 after the hole
});

test("a peak freezes the mean on the 3 days before it; the peak day and what follows are left out", () => {
	const days = run("2026-05-01", [36.2, 36.3, 36.4, 36.5, 36.9, 37.0, 37.1]);   // peak on the 5th (36.9)
	close(thermal_average(days, "2026-05-05"), (36.3 + 36.4 + 36.5) / 3);
	close(thermal_average(days, ["2026-05-05"]), (36.3 + 36.4 + 36.5) / 3);
	// the same with no temperature on the peak day, and none after it
	close(thermal_average(days.slice(0, 4), "2026-05-05"), (36.3 + 36.4 + 36.5) / 3);
});

test("a peak with only 2 days before it, or no day P-1, gives null", () => {
	assert.equal(thermal_average(run("2026-05-01", [36.4, 36.5, 36.9]), "2026-05-03"), null);   // P-3 missing
	assert.equal(thermal_average(run("2026-05-01", [36.2, 36.3, 36.4, null, 36.9]), "2026-05-05"), null);   // P-1 missing
	assert.equal(thermal_average(run("2026-05-01", [36.2, null, 36.4, 36.5, 36.9]), "2026-05-05"), null);   // P-3..P-1 not all there
	assert.equal(thermal_average(run("2026-05-01", [36.2, 36.3, 36.4, 36.5]), "2026-05-01"), null);   // nothing before the peak
});

test("two peaks: the earliest one is used; with the peak removed the sliding window comes back", () => {
	const days = run("2026-05-01", [36.2, 36.3, 36.4, 36.5, 36.9, 37.0, 37.1]);
	close(thermal_average(days, ["2026-05-07", "2026-05-05"]), (36.3 + 36.4 + 36.5) / 3);
	close(thermal_average(days, ["2026-05-05", "2026-05-07"]), (36.3 + 36.4 + 36.5) / 3);
	close(thermal_average(days, []), (36.9 + 37.0 + 37.1) / 3);
	close(thermal_average(days, null), (36.9 + 37.0 + 37.1) / 3);
});

test("a month or year boundary and a change of hour are consecutive days", () => {
	close(thermal_average(run("2026-02-27", [36.1, 36.2, 36.3, 36.4])), 36.3);   // 27, 28 Feb, 1, 2 Mar
	close(thermal_average(run("2026-12-30", [36.1, 36.2, 36.3, 36.4])), 36.3);   // over the new year
	close(thermal_average(run("2028-02-28", [36.1, 36.2, 36.3, 36.4])), 36.3);   // 29 Feb 2028 exists
	for (const zone of ["Europe/Paris", "America/New_York", "Australia/Lord_Howe"]) {
		const before = process.env.TZ;
		process.env.TZ = zone;
		close(thermal_average(run("2026-03-26", [36.1, 36.2, 36.3, 36.4, 36.5, 36.6, 36.7, 36.8])), 36.7);   // the week of the March change of hour
		close(thermal_average(run("2026-10-22", [36.1, 36.2, 36.3, 36.4, 36.5, 36.6, 36.7, 36.8]), "2026-10-29"), 36.6);   // and of the October one
		if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
	}
});

test("the line is the average plus 0.3 degrees, the offset being 0.54 (not 32) in Fahrenheit", () => {
	assert.equal(thermal_line(37.4), 37.7);
	assert.equal(thermal_line(37.4, "C"), 37.7);
	assert.equal(thermal_line(36.5, "F"), 98.2);   // (36.5 + 0.3) x 9/5 + 32 = 98.24
	assert.equal(thermal_line(null), null);
	close(offset_in("C"), 0.3);
	close(offset_in("F"), 0.54);
	// the same distance above the average whichever way it is taken: to_unit(m) + 0.54, to the rounding of one decimal
	for (const m of [36.2, 36.5, 36.83, 37.1]) assert.ok(Math.abs(thermal_line(m, "F") - (to_unit(m, "F") + 0.54)) <= 0.1 + 1e-9, String(m));
	assert.ok(thermal_line(36.5, "F") - 98 < 1);   // never "+ 32" on the delta (that would be about 130)
});

test("the axis: raised (line plus one offset) only when the line is above the highest temperature", () => {
	close(thermal_axis_max(37.7, 37.2), 38.0);
	assert.equal(thermal_axis_max(37.2, 37.2), undefined);
	assert.equal(thermal_axis_max(36.8, 37.2), undefined);
	close(thermal_axis_max(98.2, 97.9, "F"), 98.74);   // in Fahrenheit the headroom is 0.54, the axis being in Fahrenheit
	assert.equal(thermal_axis_max(97.9, 98.2, "F"), undefined);
});

// ---- the shared vectors: the iOS app and the PDF of the backend test the same ones (dates d1, d2... consecutive, temperatures in Celsius) ----
const d = (n) => add_days("2026-05-01", n - 1);
const vector = (temperatures) => temperatures.map((temperature, i) => ({ date: d(i + 1), temperature }));
const H = (days, peaks = null) => {
	const m = thermal_average(days, peaks);
	return { m, C: thermal_line(m, "C"), F: thermal_line(m, "F") };
};

test("vector A: no peak, the last 3 of the run", () => {
	const got = H(vector([36.40, 36.50, 36.45, 36.60, 36.55]));
	close(got.m, (36.45 + 36.60 + 36.55) / 3);   // 36.5333...
	assert.equal(got.C, 36.83);
	assert.equal(got.F, 98.3);
});

test("vector B: a peak on d5 takes d2, d3, d4; d5 and later never count", () => {
	const days = vector([36.40, 36.50, 36.45, 36.60, 36.55]);
	const got = H(days, d(5));
	close(got.m, (36.50 + 36.45 + 36.60) / 3);   // 36.5167
	assert.equal(got.C, 36.82);
	assert.equal(got.F, 98.3);
	// days after the peak, with temperatures, change nothing
	assert.deepEqual(H([...days, { date: d(6), temperature: 37.2 }, { date: d(7), temperature: 37.3 }], d(5)), got);
});

test("vector C: 98.15 is rounded up (the float trap of Math.round(x * 10) / 10)", () => {
	const got = H(vector([36.40, 36.45, 36.50]));
	close(got.m, 36.45);
	assert.equal(got.C, 36.75);
	assert.equal(got.F, 98.2);
	assert.equal(to_unit(got.m + 0.3, "F"), 98.1);   // the trap itself, which the line does not fall in
	assert.equal(round_shown(98.15, 1), 98.2);
	assert.equal(round_shown(36.745, 2), 36.75);
	assert.equal(round_shown(98.14, 1), 98.1);
});

test("vector D: the last run has 2 temperatures, no peak: null", () => {
	assert.equal(thermal_average(vector([36.4, 36.5, 36.6, null, 36.7, 36.8])), null);
	assert.equal(thermal_average(vector([36.4, 36.5, 36.6, 36.7, 36.8]).filter((day) => day.date !== d(4))), null);   // d4 absent altogether
});

test("vector E: P-1 missing gives null; a peak on d4 with d1..d3 takes their mean", () => {
	const days = vector([36.4, 36.5, 36.6, null, 36.9]);
	assert.equal(thermal_average(days, d(5)), null);
	close(thermal_average(days, d(4)), (36.4 + 36.5 + 36.6) / 3);
});

test("vector F: two peaks (d4 and d8), the earliest is used", () => {
	const days = vector([36.4, 36.5, 36.6, 36.9, 37.0, 37.1, 37.2, 37.3, 37.4]);
	close(thermal_average(days, [d(8), d(4)]), (36.4 + 36.5 + 36.6) / 3);
	close(thermal_average(days, [d(4), d(8)]), (36.4 + 36.5 + 36.6) / 3);
});

test("vector G: an older run of 5, a gap, a run of 2: null, nothing borrowed", () => {
	assert.equal(thermal_average(vector([36.2, 36.3, 36.4, 36.5, 36.6, null, 36.7, 36.8])), null);
});

test("vector H: a month and a year boundary, and the week of a change of hour, are consecutive", () => {
	close(thermal_average(run("2026-12-30", [36.40, 36.50, 36.60])), 36.5);   // 30, 31 Dec 2026, 1 Jan 2027
	close(thermal_average(run("2026-12-29", [36.40, 36.50, 36.60, 36.70]), "2027-01-01"), 36.5);   // the peak on the new year: 29, 30, 31 Dec
	for (const zone of ["Europe/Paris", "America/New_York"]) {
		const before = process.env.TZ;
		process.env.TZ = zone;
		close(thermal_average(run("2026-03-27", [36.40, 36.50, 36.60])), 36.5);   // 27, 28, 29 Mar 2026: Europe changes hour on the 29th
		close(thermal_average(run("2026-03-06", [36.40, 36.50, 36.60, 37.0]), "2026-03-09"), 36.5);   // 6, 7, 8 Mar: the US change on the 8th
		close(thermal_average(run("2026-10-23", [36.40, 36.50, 36.60, 37.0]), "2026-10-26"), 36.5);   // 23, 24, 25 Oct: Europe, back
		if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
	}
});

// ---- the chart: a fake Chart object is enough, the dataset and the axis are what matters ----
const { state, reset_state } = await import("/screens/timeline/state.js");
const chart_view = await import("/screens/timeline/chart_view.js");
const style = await import("/screens/timeline/chart_style.js");

function fake_chart(id) {
	const attributes = {};
	const chart = {
		data: { datasets: [{ data: null }] },
		options: { scales: { y: {} } },
		canvas: { setAttribute: (k, v) => { attributes[k] = v; }, removeAttribute: (k) => { delete attributes[k]; }, attributes },
		update() { },
	};
	state.graphs[id] = chart;
	return chart;
}
const fake_page = () => {
	const box = { attributes: {}, style: {}, hidden: false, offsetWidth: 1, getClientRects: () => [1], setAttribute(k, v) { this.attributes[k] = v; } };
	globalThis.document = { getElementById: () => box, documentElement: {} };
	globalThis.getComputedStyle = () => ({ getPropertyValue: () => " #e03131 ", display: "block" });
	return box;
};
// the days of a cycle the way graph_preparation_data takes them
function load_cycle(id, start, temperatures, peak_index = -1) {
	const data = {};
	temperatures.forEach((temperature, i) => { data[add_days(start, i)] = { cycle: id, temperature, is_peak: i === peak_index }; });
	chart_view.graph_preparation_data(data);
}

const setting = (value, is_set = true, standard = value) => ({ value, isSet: is_set, default: standard });
const account = ({ thermal = false, unit = "C" } = {}) => ({ settings: {
	temperatureUnit: setting(unit, unit !== "C", "C"), thermalAverage: setting(thermal, thermal, false) } });
const show = (on) => store.set_setting("thermalAverage", on);

beforeEach(() => {
	localStorage.clear();
	reset_state();
	i18n.use_catalog(catalog("en"), "en");
	state.constante = {};
	store.account = account();
});

test("chart, option off: the same single dataset and the same range as before", () => {
	fake_page();
	load_cycle("c1", "2026-05-01", [36.2, 36.3, 36.4, 36.5]);
	const chart = fake_chart("c1");
	chart_view.graph_update("c1");
	assert.equal(chart.data.datasets.length, 1);
	assert.equal(chart.options.scales.y.suggestedMax, undefined);
	assert.equal(chart.canvas.attributes["aria-label"], undefined);
});

test("chart, option on: one more dataset across the cycle, outside tooltip and legend; the text alternative has the line, not the raw average", () => {
	fake_page();
	show(true);
	load_cycle("c1", "2026-05-01", [36.2, 36.3, 36.4, 36.5]);   // mean of the last 3: 36.4, line 36.7
	const chart = fake_chart("c1");
	chart_view.graph_update("c1");
	assert.equal(chart.data.datasets.length, 2);
	const line = chart.data.datasets[1];
	assert.equal(line.thermal, true);
	assert.deepEqual(Object.values(line.data), [36.7, 36.7]);
	assert.equal(Object.keys(line.data).length, 2);
	assert.equal(line.pointRadius, 0);
	assert.equal(line.fill, false);
	assert.equal(line.borderColor, "#e03131");
	assert.equal(line.label_text, "36.70°C (+0.30°C)");
	assert.equal(chart.canvas.attributes["aria-label"], "Thermal average plus 0.3 degrees: 36.70 °C");
	assert.ok(!JSON.stringify([line.label_text, chart.canvas.attributes]).includes("36.4"));
	assert.equal(chart.options.scales.y.suggestedMax, 37.0);   // 36.7 is above the highest temperature, 36.5
	// drawn again with the option off: back to the plain chart
	show(false);
	chart_view.graph_update("c1");
	assert.equal(chart.data.datasets.length, 1);
	assert.equal(chart.options.scales.y.suggestedMax, undefined);
});

test("chart: no line when there is no average, and the axis is left alone when the line is below the highest temperature", () => {
	fake_page();
	show(true);
	load_cycle("c1", "2026-05-01", [36.2, 36.3]);
	let chart = fake_chart("c1");
	chart_view.graph_update("c1");
	assert.equal(chart.data.datasets.length, 1);
	// a peak at the 5th: 36.2 36.3 36.4 give 36.3 + 0.3 = 36.6, under the 37.1 reached after it
	load_cycle("c2", "2026-06-01", [36.1, 36.2, 36.3, 36.4, 36.8, 37.1], 4);
	chart = fake_chart("c2");
	chart_view.graph_update("c2");
	assert.equal(chart.data.datasets.length, 2);
	assert.equal(chart.options.scales.y.suggestedMax, undefined);
	// the peak removed from the day: the sliding window (36.4, 36.8 and 37.1 give 36.77, so 37.07, still under 37.1)
	load_cycle("c2", "2026-06-01", [36.1, 36.2, 36.3, 36.4, 36.8, 37.1]);
	chart_view.graph_update("c2");
	assert.equal(Object.values(chart.data.datasets[1].data)[0], 37.07);
});

test("chart in Fahrenheit: the curve, the line, its label and the axis are all in the account's unit", () => {
	fake_page();
	show(true);
	store.account = account({ thermal: true, unit: "F" });
	load_cycle("c1", "2026-05-01", [36.40, 36.45, 36.50]);   // vector C: H = 36.75 C = 98.15 F, shown 98.2
	const chart = fake_chart("c1");
	chart_view.graph_update("c1");
	assert.equal(chart.data.datasets[1].label_text, "98.2°F (+0.54°F)");
	assert.equal(chart.canvas.attributes["aria-label"], "Thermal average plus 0.3 degrees: 98.2 °F");
	assert.deepEqual(Object.values(state.graph_data.c1), [97.5, 97.6, 97.7]);   // the curve in Fahrenheit, as the axis shows it
	assert.deepEqual(Object.values(chart.data.datasets[1].data), [98.2, 98.2]);   // the line at the rounded H its label gives
	close(chart.options.scales.y.suggestedMax, 98.2 + 0.54);   // and the axis is raised from it by the Fahrenheit offset
	assert.equal(state.graph_days.c1["2026-05-01"].temperature, 36.40);   // what the average and the colours read stays Celsius
});

test("chart: a day marked not observed has no point and does not count", () => {
	fake_page();
	show(true);
	// 36.2 36.3 36.4 then a not-observed day carrying 36.9, then 36.5 36.6: the last run is the 2 after it, so no line
	const data = {};
	[36.2, 36.3, 36.4, 36.9, 36.5, 36.6].forEach((temperature, i) => {
		data[add_days("2026-05-01", i)] = { cycle: "c1", temperature, is_peak: false, day_not_observed: i === 3 };
	});
	chart_view.graph_preparation_data(data);
	const chart = fake_chart("c1");
	chart_view.graph_update("c1");
	assert.ok(Number.isNaN(Object.values(state.graph_data.c1)[3]));   // the curve does not draw it
	assert.equal(chart.data.datasets.length, 1);
	// the same days with the 4th observed: the last 3 are 36.9 36.5 36.6
	data["2026-05-04"].day_not_observed = false;
	chart_view.graph_preparation_data(data);
	assert.equal(chart.data.datasets.length, 2);
	assert.equal(chart.data.datasets[1].label_text, "36.97°C (+0.30°C)");
});

test("chart: a pause ends the cycle, the days after it count for nothing", () => {
	fake_page();
	show(true);
	state.constante = { all_cycles_1st_day: ["2026-05-01"], all_observation_paused_dates: ["2026-05-04"] };
	load_cycle("2026-05-01", "2026-05-01", [36.2, 36.3, 36.4, 36.5, 36.9, 37.0, 37.1]);
	const chart = fake_chart("2026-05-01");
	chart_view.graph_update("2026-05-01");
	assert.deepEqual(Object.keys(state.graph_days["2026-05-01"]), ["2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04"]);
	assert.equal(Object.keys(state.graph_data["2026-05-01"]).length, 4);
	assert.equal(chart.data.datasets[1].label_text, "36.70°C (+0.30°C)");   // 36.3 36.4 36.5, not 36.9 37.0 37.1
});

test("chart: a server that sends no thermalAverage setting gives no line", () => {
	fake_page();
	store.account = { settings: { temperatureUnit: setting("C", false) } };
	load_cycle("c1", "2026-05-01", [36.2, 36.3, 36.4, 36.5]);
	const chart = fake_chart("c1");
	chart_view.graph_update("c1");
	assert.equal(chart.data.datasets.length, 1);
	assert.equal(store.setting("thermalAverage"), false);
});

test("the setting is part of what the cycles are drawn from: a change (here or by a sync) draws them again", () => {
	const before = structure_of(store.account);
	show(true);
	assert.notEqual(structure_of(store.account), before);
	show(null);   // back to the default
	assert.equal(store.account.settings.thermalAverage.isSet, false);
	assert.equal(structure_of(store.account), before);
	assert.equal(localStorage.getItem("thermal_average"), null);   // nothing on the device: it is the account's
});

test("chart: the peak day's line and point, whatever the thermal average setting", () => {
	fake_page();
	load_cycle("c1", "2026-05-01", [36.2, 36.3, 36.4, 36.5, 36.9], 4);
	const chart = fake_chart("c1");
	chart.palette = { cold: "#4169e1", hot: "#b469e1", bg: "#000000" };
	chart_view.graph_update("c1");
	assert.deepEqual(chart.peak_line.labels, ["2026-05-05"]);   // the x labels are the ISO dates
	assert.deepEqual(chart.peak_line.indexes, [4]);
	assert.equal(chart.peak_line.glyph, "⛰️");   // the badge holds the app's peak emoji
	assert.equal(chart.data.datasets.length, 1);   // a drawing, not a dataset: nothing in the tooltip or the legend
	assert.equal(chart.options.plugins, undefined);   // nothing in Chart.js's options (its proxies break on it)
	// the points: the peak's larger and ringed with --temp-hot; their colours come from chart.point_colours (by day, below)
	const points = style.curve_style();
	const at = (index, y, type = "data") => ({ type, dataIndex: index, parsed: { y }, chart });
	assert.equal(points.pointRadius(at(4, 36.9)), 6);
	assert.equal(points.pointBorderColor(at(4, 36.9)), "#b469e1");
	assert.equal(points.pointRadius(at(3, 36.5)), 3.5);
	assert.equal(points.pointRadius(at(4, 36.9, "dataset")), 3.5);   // a context other than a point's is no peak
	// the peak taken away: no line
	load_cycle("c1", "2026-05-01", [36.2, 36.3, 36.4, 36.5, 36.9]);
	assert.deepEqual(chart.peak_line.labels, []);
	assert.equal(points.pointRadius(at(4, 36.9)), 3.5);
});

test("chart colours: the heat of the timeline's pills, mixed like color-mix in srgb", () => {
	assert.equal(heat(36.2), 0);
	assert.equal(heat(36.5), 0);
	close(heat(37.0), 0.5);
	assert.equal(heat(37.5), 1);
	assert.equal(heat(38.2), 1);
	assert.equal(heat(NaN), 0);
	assert.equal(style.mix("#000000", "#ffffff", 0.5), "#808080");
	assert.equal(style.mix("#4169e1", "#b469e1", 0), "#4169e1");
	assert.equal(style.mix("#fff", "#000", 1), "#000000");
	assert.equal(style.mix("red", "#000000", 0.2), "red");   // no hex: the nearer end
	assert.equal(style.with_alpha("#b469e1", 0.16), "rgba(180, 105, 225, 0.16)");
});

const P = { cold: "#4169e1", hot: "#b469e1", bg: "#000000", red: "#c7303f", green: "#23955a", yellow: "#fbca0b", white: "#fbfbfb", white_edge: "#d2d2d2", neutral: "#8a8a8a" };

test("chart colours by stamp: each point in its day's stamp colour, the white one edged so that it shows", () => {
	assert.equal(style.CURVE_COLOURS, "stamp");
	assert.deepEqual(style.day_colours(P, { stamp: "R" }, 36.5), { fill: "#c7303f", edge: "#c7303f", line: "#c7303f" });
	assert.deepEqual(style.day_colours(P, { stamp: "G" }, 36.5), { fill: "#23955a", edge: "#23955a", line: "#23955a" });
	assert.deepEqual(style.day_colours(P, { stamp: "YBB" }, 36.5), { fill: "#fbca0b", edge: "#fbca0b", line: "#fbca0b" });   // with a baby: its colour
	assert.deepEqual(style.day_colours(P, { stamp: "BB" }, 36.5), { fill: "#fbfbfb", edge: "#d2d2d2", line: "#d2d2d2" });
	assert.deepEqual(style.day_colours(P, { stamp: "" }, 36.5), { fill: "#8a8a8a", edge: "#8a8a8a", line: "#8a8a8a" });
	assert.deepEqual(style.day_colours(P, undefined, 36.5), { fill: "#8a8a8a", edge: "#8a8a8a", line: "#8a8a8a" });
	// the other choice: by temperature, as the timeline's pills
	assert.deepEqual(style.day_colours(P, { stamp: "R" }, 37.8, "heat"), { fill: "#000000", edge: "#b469e1", line: "#b469e1" });
});

test("chart: the curve goes from the colour of a point to the colour of the next", () => {
	const stops = [];
	const chart = { palette: P, point_colours: [style.day_colours(P, { stamp: "R" }), style.day_colours(P, { stamp: "G" }), style.day_colours(P, { stamp: "G" })],
		ctx: { createLinearGradient: (x0, y0, x1, y1) => ({ x0, x1, addColorStop: (at, colour) => stops.push([at, colour]) }) } };
	const segment = style.curve_style({ chart }).segment.borderColor;
	const between = (i, j) => segment({ type: "segment", p0DataIndex: i, p1DataIndex: j, p0: { x: 10 * i }, p1: { x: 10 * j } });
	const gradient = between(0, 1);
	assert.deepEqual([gradient.x0, gradient.x1], [0, 10]);
	assert.deepEqual(stops, [[0, "#c7303f"], [1, "#23955a"]]);
	assert.equal(between(1, 2), "#23955a");   // the same colour at both ends: no gradient
	assert.equal(style.curve_style({}).segment.borderColor({ p0DataIndex: 0, p1DataIndex: 1, p0: { x: 0 }, p1: { x: 1 } }), undefined);   // no chart yet
});

test("chart: a second tap on the day shown closes the tooltip; a tap on another day moves it", () => {
	let active = [];
	const chart = { tooltip: { getActiveElements: () => active, setActiveElements: (list) => { active = list; } }, setActiveElements() { } };
	const click = () => { const args = { event: { type: "click" }, changed: false }; style.tap_plugin.afterEvent(chart, args); return args.changed; };
	active = [{ index: 3 }];   // Chart.js's tooltip took the tap first
	assert.equal(click(), false);
	assert.deepEqual(active, [{ index: 3 }]);
	active = [{ index: 5 }];   // another day: it shows that one
	assert.equal(click(), false);
	active = [{ index: 5 }];   // the same day again: closed
	assert.equal(click(), true);
	assert.deepEqual(active, []);
	style.tap_plugin.afterEvent(chart, { event: { type: "mousemove" } });   // only a click counts
	active = [{ index: 5 }];
	assert.equal(click(), false);   // after a close, a tap opens again
	assert.equal(style.close_tooltip(chart), true);
	assert.equal(style.close_tooltip(chart), false);   // nothing open: nothing to draw again
});

test("chart axis and tooltip: the day of the cycle, the date, the temperature in the account's unit, the stamp and the peak", () => {
	fake_page();
	store.account = account({ unit: "F" });
	const data = {};
	[36.4, 36.6, 36.9].forEach((temperature, i) => { data[add_days("2026-05-01", i)] = { cycle: "c1", temperature, pos: i + 1, stamp: ["G", "RBB", "BB"][i], is_peak: i === 2 }; });
	chart_view.graph_preparation_data(data);
	const chart = fake_chart("c1");
	chart_view.graph_update("c1");
	assert.equal(style.day_number(chart, "2026-05-02"), 2);
	assert.equal(style.day_number({ days: { "2026-05-01": {}, "2026-05-02": {} } }, "2026-05-02"), 2);   // no cycleDay: its place
	const tip = style.tooltip({ cold: "#4169e1", hot: "#b469e1", card: "#111111", ink: "#eeeeee", muted: "#888888", line: "#333333" });
	const item = (date) => ({ chart, label: date, parsed: { y: state.graph_data.c1[date] }, dataset: {} });
	const title = tip.callbacks.title([item("2026-05-02")]);
	assert.equal(title[0], "Day 2");
	assert.match(title[1], /2.*MAY|MAY.*2/);
	assert.equal(tip.callbacks.label(item("2026-05-02")), "97.9 °F");   // 36.6 C in the account's unit
	assert.deepEqual(tip.callbacks.footer([item("2026-05-01")]), ["🟢 Green stamp"]);
	assert.deepEqual(tip.callbacks.footer([item("2026-05-02")]), ["🔴 Red stamp with baby 👶"]);
	assert.deepEqual(tip.callbacks.footer([item("2026-05-03")]), ["⚪ White stamp 👶", "⛰️ Peak day"]);
	assert.equal(tip.filter({ ...item("2026-05-01"), dataset: { thermal: true } }), false);
	assert.equal(tip.filter({ ...item("2026-05-01"), parsed: { y: NaN } }), false);
	assert.equal(tip.filter(item("2026-05-01")), true);
});

test("the thermal label goes where it covers no point of the curve", () => {
	const area = { left: 0, right: 400, top: 0, bottom: 200 };
	// nothing near the line: at the right, above it
	assert.deepEqual(style.pill_place(area, 100, 100, []), { left: 296, top: 76 });
	// a point at the right above the line: at the right under it
	assert.deepEqual(style.pill_place(area, 100, 100, [{ x: 350, y: 85 }]), { left: 296, top: 104 });
	// the right taken above and under: at the left above
	assert.deepEqual(style.pill_place(area, 100, 100, [{ x: 350, y: 85 }, { x: 330, y: 115 }]), { left: 4, top: 76 });
	// no room above the line (near the top of the plot): under it only
	assert.deepEqual(style.pill_place(area, 10, 100, []), { left: 296, top: 14 });
	// everywhere covered: the first place
	const everywhere = [{ x: 350, y: 85 }, { x: 330, y: 115 }, { x: 50, y: 85 }, { x: 50, y: 115 }];
	assert.deepEqual(style.pill_place(area, 100, 100, everywhere), { left: 296, top: 76 });
});

test("the peak emoji is centred on its disc from the glyph's own bounds", () => {
	// a glyph whose ink goes 2 px left and 12 px right of its origin, 11 px up and 1 px down: its middle is 5 px right, 5 px up of the origin
	assert.deepEqual(style.centred_text_origin({ actualBoundingBoxLeft: 2, actualBoundingBoxRight: 12, actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 1 }, 100, 50), { x: 95, y: 55 });
	assert.deepEqual(style.centred_text_origin({ actualBoundingBoxLeft: 6, actualBoundingBoxRight: 6, actualBoundingBoxAscent: 6, actualBoundingBoxDescent: 6 }, 100, 50), { x: 100, y: 50 });
	assert.equal(style.centred_text_origin({ width: 12 }, 100, 50), null);   // no bounds: the line box's centre
});
