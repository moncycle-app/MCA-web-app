// Cycles are objects of their own (/cycle of the API): the copy keeps them whole from the sync, places the days in them, queues their changes
// with If-Match, and settles what the server refuses (412 to check, 409 cycle_exists / cycle_finished / stale_write, cycle_has_content on a
// day). Also what the timeline reads of them: the heading, the type of a date, the editor's rules. localStorage is a stub in memory and the
// API is scripted (test/support/fake_api.mjs).
import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { install } from "./support/browser_stub.mjs";
import { server, install_fake_api } from "./support/fake_api.mjs";

install();
install_fake_api();
const { moncycle_store: store } = await import("/js/model/store.js");
const { moncycle_config } = await import("/js/core/config.js");
const cycles = await import("/js/model/cycles.js");
const { structure_of, type_name } = cycles;
moncycle_config.set_api_url("/api/v3");

const ACCOUNT = { userId: 7, nickname: "T", method: "cervicalMucus", temperatureTracking: false, settings: {}, customSettings: {} };
const cycle = (id, startDate, extra = {}) => ({ id, startDate, title: null, comment: null, method: "cervicalMucus", temperatureTracking: false, finished: false, revision: 1, lastWriteClientUtc: null, lastWriteDb: null, ...extra });
const events = [];

// the server: cycles by id; answers like the contract (201/200 + ETag, 204, 412 with details.current, the codes of 409)
let held = {};
let next_id = 100;
function cycle_server(request) {
	const path = request.url.replace("/api/v3", "").split("?")[0];
	const match = /^\/cycle\/(\d+)$/.exec(path);
	const if_match = request.headers["If-Match"];
	if (path === "/cycle" && request.method === "GET") return { status: 200, json: { data: Object.values(held).sort((a, b) => (a.startDate < b.startDate ? 1 : -1)) } };
	if (path === "/cycle" && request.method === "POST") {
		const there = Object.values(held).find((one) => one.startDate === request.body.startDate);
		if (there) return { status: 409, json: { error: { code: "cycle_exists", message: "", details: { id: there.id } } } };
		const made = cycle(next_id++, request.body.startDate, { title: request.body.title?.trim() || null, comment: request.body.comment?.trim() || null, method: ACCOUNT.method, temperatureTracking: ACCOUNT.temperatureTracking });
		held[made.id] = made;
		return { status: 201, json: { data: made }, headers: { ETag: '"1"' } };
	}
	if (match) {
		const one = held[match[1]];
		if (!one) return { status: 404, json: { error: { code: "not_found", message: "" } } };
		if (request.method === "GET") return { status: 200, json: { data: one }, headers: { ETag: `"${one.revision}"` } };
		if (if_match && if_match !== `"${one.revision}"`) return { status: 412, json: { error: { code: "revision_mismatch", message: "", details: { current: one } } } };
		if (request.method === "DELETE") { delete held[one.id]; return { status: 204 }; }
		const body = request.body;
		if (one.finished && ((body.method && body.method !== one.method) || (body.temperatureTracking !== undefined && body.temperatureTracking !== one.temperatureTracking))) {
			return { status: 409, json: { error: { code: "cycle_finished", message: "" } } };
		}
		if (body.startDate && Object.values(held).some((other) => other !== one && other.startDate === body.startDate)) {
			return { status: 409, json: { error: { code: "cycle_exists", message: "", details: { id: Object.values(held).find((other) => other.startDate === body.startDate).id } } } };
		}
		const changed = { ...one, revision: one.revision + 1 };
		["startDate", "method", "temperatureTracking"].forEach((key) => { if (body[key] !== undefined) changed[key] = body[key]; });
		["title", "comment"].forEach((key) => { if (body[key] !== undefined) changed[key] = body[key].trim() === "" ? null : body[key].trim(); });
		held[one.id] = changed;
		return { status: 200, json: { data: changed }, headers: { ETag: `"${changed.revision}"` } };
	}
	if (path.startsWith("/day/") && request.method === "POST") return { status: 200, json: { data: { ...request.body, revision: 2 } } };
	if (path.startsWith("/day/") && request.method === "GET") return { status: 200, json: { data: { date: path.slice(5), revision: 2, cycleFirstDay: true } } };
	if (path === "/server_info") return { status: 200, json: { data: { appVersion: "16dev" } } };
	if (path === "/account") return { status: 304 };
	if (path === "/timeline_sync") return { status: 200, json: { data: { syncTimestamp: "2026-03-20T10:00:00Z", days: [], descriptions: [], cycles: Object.values(held), allCyclesFirstDay: Object.values(held).map((one) => one.startDate), allObservationPausedDates: [] } } };
	return { status: 404, json: { error: { code: "not_found", message: "" } } };
}
const cycle_writes = () => server.requests.filter((request) => request.method !== "GET" && request.url.includes("/cycle"));
// the store sends, then syncs, by itself after a change: wait for both to be over
async function settle() {
	for (let i = 0; i < 20; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await (store.flushing || store.syncing || Promise.resolve()).catch(() => { });
	}
}

beforeEach(() => {
	localStorage.clear();
	server.requests.length = 0;
	held = {};
	next_id = 100;
	server.handler = cycle_server;
	events.length = 0;
	store.listeners = {};
	["changed", "failed", "cycle_failed", "conflicts"].forEach((name) => store.on(name, (detail) => events.push([name, detail])));
	Object.assign(store, { expired: false, checked_version: true, compat: null, blocked: null, error: null, retry_count: 0, touched: {}, edit_base: {}, cycles_touched: {} });
	store.wipe_data(false);
	store.account = { ...ACCOUNT, allCyclesFirstDay: [], allObservationPausedDates: [] };
	localStorage.setItem("data_version", `${store.schema}/16dev/test-webapp`);
});
afterEach(() => { clearTimeout(store.retry_timer); clearTimeout(store.poll_timer); });

// --- the model ---------------------------------------------------------------------------------------------------------------------------
test("the cycle of a date, its type, the account's before the first cycle", () => {
	const list = [cycle(2, "2026-03-10", { method: "fertilityCare", temperatureTracking: true }), cycle(1, "2026-02-10")];
	assert.equal(cycles.cycle_at(list, "2026-03-09").id, 1);
	assert.equal(cycles.cycle_at(list, "2026-03-10").id, 2);
	assert.equal(cycles.cycle_at(list, "2026-01-01"), null);
	assert.deepEqual(cycles.type_at(list, ACCOUNT, "2026-03-15"), { method: "fertilityCare", temperatureTracking: true });
	assert.deepEqual(cycles.type_at(list, { method: "fertilityCare", temperatureTracking: false }, "2026-01-01"), { method: "fertilityCare", temperatureTracking: false });
	assert.equal(type_name({ method: "fertilityCare", temperatureTracking: true }), "fc_temp");
	assert.equal(type_name({ method: "cervicalMucus", temperatureTracking: false }), "mucus");
	assert.deepEqual(cycles.starts_of(list), ["2026-03-10", "2026-02-10"]);
});

test("the heading: the title when there is one, else the timeline's own", () => {
	assert.equal(cycles.cycle_heading(cycle(1, "2026-03-10", { title: "After the holidays" })), "After the holidays");
	assert.equal(cycles.cycle_heading(cycle(1, "2026-03-10")), null);
	assert.equal(cycles.cycle_heading(null), null);
});

test("two cycles are the same once stored: id, revision, clocks and finished set aside, texts cleaned", () => {
	const a = cycle(1, "2026-03-10", { title: "Holidays", comment: null, revision: 3, lastWriteDb: "x" });
	assert.ok(cycles.same_cycle(a, cycle(1, "2026-03-10", { title: " Holidays\r\n", comment: "", revision: 9, finished: true })));
	assert.ok(!cycles.same_cycle(a, cycle(1, "2026-03-10", { title: "Holidays", method: "fertilityCare" })));
	assert.deepEqual(cycles.cycle_patch(cycle(1, "2026-03-11", { title: null, comment: "c" }), a), { startDate: "2026-03-11", title: "", comment: "c" });
});

test("a cycle is finished when another follows it or one of its days is paused", () => {
	const list = [cycle(2, "2026-03-10"), cycle(1, "2026-02-10")];
	assert.equal(cycles.cycle_finished(list, [], list[1]), true);
	assert.equal(cycles.cycle_finished(list, [], list[0]), false);
	assert.equal(cycles.cycle_finished(list, ["2026-03-12"], list[0]), true);
});

test("a change of a cycle's title, comment or type draws the timeline again", () => {
	const account = { ...ACCOUNT, allCyclesFirstDay: ["2026-03-10"], allObservationPausedDates: [] };
	const base = structure_of(account, [cycle(1, "2026-03-10")]);
	assert.notEqual(structure_of(account, [cycle(1, "2026-03-10", { title: "T" })]), base);
	assert.notEqual(structure_of(account, [cycle(1, "2026-03-10", { comment: "C" })]), base);
	assert.notEqual(structure_of(account, [cycle(1, "2026-03-10", { method: "fertilityCare" })]), base);
	assert.equal(structure_of(account, [cycle(1, "2026-03-10", { revision: 5 })]), base);
});

// --- the store: the list of the sync -----------------------------------------------------------------------------------------------------
test("the cycles of a sync replace the copy's whole, are kept in localStorage, and give the account its first days", () => {
	store.set_cycles([cycle(1, "2026-02-10"), cycle(9, "2026-01-10")]);
	store.merge({ days: [], descriptions: [], cycles: [cycle(2, "2026-03-10", { title: "T" }), cycle(1, "2026-02-10")], allCyclesFirstDay: ["2026-03-10", "2026-02-10"], allObservationPausedDates: [] });
	assert.deepEqual(store.cycles.map((one) => one.id), [2, 1], "the cycle absent from the answer is deleted");
	assert.deepEqual(JSON.parse(localStorage.getItem("data_cycles")).map((one) => one.id), [2, 1]);
	assert.deepEqual(store.account.allCyclesFirstDay, ["2026-03-10", "2026-02-10"]);
	assert.equal(store.cycle_starting("2026-03-10").title, "T");
	store.write("data_last_sync", "2026-03-20T10:00:00Z");   // (a copy without a cursor is not read back)
	store.init();
	assert.equal(store.cycle_by_id(2).title, "T", "read back from localStorage");
});

test("a sync keeps what this device changed and has not sent: an update, a delete, a cycle made here", () => {
	store.set_cycles([cycle(1, "2026-02-10"), cycle(2, "2026-03-10")]);
	server.handler = () => ({ status: 0 });
	store.queue_cycle_update(1, { title: "mine" }, "2026-03-20T09:00:00Z");
	store.queue_cycle_delete(2, "2026-03-20T09:00:00Z");
	const made = store.queue_cycle_create("2026-04-01", "2026-04-01T09:00:00Z");
	store.merge({ days: [], cycles: [cycle(2, "2026-03-10"), cycle(1, "2026-02-10", { title: "theirs", revision: 2 })], allObservationPausedDates: [] });
	assert.equal(store.cycle_by_id(1).title, "mine");
	assert.equal(store.cycle_by_id(2), null);
	assert.equal(store.cycle_by_id(made.id).startDate, "2026-04-01");
});

test("the local twin places the days in the stored cycles, and a day written offline makes or unmakes one", () => {
	store.set_cycles([cycle(1, "2026-03-01"), cycle(2, "2026-03-10")]);
	store.set_day({ ...store.blank_day("2026-03-12"), comment: "x", revision: 1 });
	store.recompute_cycles();
	assert.equal(store.days["2026-03-12"].cycleStartDate, "2026-03-10");
	assert.equal(store.days["2026-03-12"].cycleDay, 3);
	server.handler = () => ({ status: 0 });
	store.queue_day({ date: "2026-03-11", cycleFirstDay: true, comment: "new start", lastWriteClientUtc: "2026-03-11T09:00:00Z" });
	assert.equal(store.days["2026-03-12"].cycleStartDate, "2026-03-11");
	assert.equal(store.days["2026-03-12"].cycleDay, 2);
	assert.ok(store.is_local_id(store.cycle_starting("2026-03-11").id), "a cycle of its own, made by the write of its day");
	assert.equal(store.pending_cycles.length, 0, "the write of the day makes it: no create");
	assert.equal(store.is_editable(store.cycle_starting("2026-03-11")), false, "editable once the sync gives it its id");
	// the sync does not know it yet: the day waits, its cycle stays
	store.merge({ days: [], cycles: [cycle(2, "2026-03-10"), cycle(1, "2026-03-01")], allObservationPausedDates: [] });
	assert.ok(store.cycle_starting("2026-03-11"));
	assert.equal(store.days["2026-03-12"].cycleStartDate, "2026-03-11");
});

// --- the store: writing a cycle ----------------------------------------------------------------------------------------------------------
test("a cycle made offline goes as POST /cycle without If-Match, and the answer's id replaces the local one", async () => {
	const made = store.queue_cycle_create("2026-03-15", "2026-03-15T09:00:00Z");
	assert.ok(store.is_local_id(made.id));
	assert.equal(store.days["2026-03-15"].cycleFirstDay, true, "its first day is marked in the copy");
	await settle();
	const create = cycle_writes().find((request) => request.method === "POST" && request.url.endsWith("/cycle"));
	assert.deepEqual(create.body, { startDate: "2026-03-15", lastWriteClientUtc: "2026-03-15T09:00:00Z" });
	assert.equal(create.headers["If-Match"], undefined);
	assert.equal(store.cycle_by_id(made.id), null);
	assert.equal(store.cycle_starting("2026-03-15").id, 100);
	assert.equal(store.pending_cycles.length, 0);
	assert.deepEqual(store.queue_cycle_create("2026-03-15", null), { exists: 100 }, "a date that starts a cycle already: nothing is made");
});

test("a change of a cycle is partial, named by the revision it was based on (If-Match), and kept as stored", async () => {
	held[1] = cycle(1, "2026-03-10", { revision: 4 });
	store.set_cycles([held[1]]);
	server.handler = () => ({ status: 0 });
	store.queue_cycle_update(1, { title: "  Holidays " }, "2026-03-20T09:00:00Z");
	store.queue_cycle_update(1, { comment: "two" }, "2026-03-20T09:01:00Z");
	assert.equal(store.pending_cycles.length, 1);
	assert.equal(store.pending_cycles[0].base, 4, "the second change keeps the first one's base");
	assert.equal(store.cycle_by_id(1).title, "Holidays", "the copy shows the stored form at once");
	server.handler = cycle_server;
	await settle();
	const update = cycle_writes().find((request) => request.url.endsWith("/cycle/1"));
	assert.equal(update.headers["If-Match"], '"4"');
	assert.deepEqual(update.body, { title: "  Holidays ", comment: "two", lastWriteClientUtc: "2026-03-20T09:01:00Z" });
	assert.equal(store.cycle_by_id(1).revision, 5);
	assert.equal(store.cycle_by_id(1).comment, "two");
});

test("a cycle deleted: DELETE with If-Match, its first day stays and no longer starts a cycle", async () => {
	held[1] = cycle(1, "2026-03-01");
	held[2] = cycle(2, "2026-03-10", { revision: 3, title: "T" });
	store.set_cycles([held[2], held[1]]);
	store.set_day({ ...store.blank_day("2026-03-10"), cycleFirstDay: true, comment: "kept", revision: 1 });
	store.queue_cycle_delete(2, "2026-03-20T09:00:00Z");
	assert.equal(store.days["2026-03-10"].cycleFirstDay, false);
	assert.equal(store.days["2026-03-10"].comment, "kept");
	assert.equal(store.days["2026-03-10"].cycleStartDate, "2026-03-01");
	await settle();
	const remove = cycle_writes().find((request) => request.method === "DELETE");
	assert.ok(remove.url.endsWith("/cycle/2?lastWriteClientUtc=2026-03-20T09%3A00%3A00Z"));
	assert.equal(remove.headers["If-Match"], '"3"');
	assert.equal(held[2], undefined);
	assert.equal(store.cycle_by_id(2), null);
});

// --- the store: what the server refuses --------------------------------------------------------------------------------------------------
test("412 on a cycle: both versions kept to check; keep mine sends what differs over the server's revision", async () => {
	held[1] = cycle(1, "2026-03-10", { revision: 2 });
	store.set_cycles([{ ...held[1] }]);
	held[1] = { ...held[1], comment: "theirs", revision: 3 };
	store.queue_cycle_update(1, { title: "mine" }, "2026-03-20T09:00:00Z");
	await settle();
	assert.equal(store.conflict_count(), 1);
	const [conflict] = store.cycle_conflict_list();
	assert.equal(conflict.local.title, "mine");
	assert.equal(conflict.server.comment, "theirs");
	assert.equal(store.cycle_by_id(1).title, "mine", "the copy shows the user's version until the choice");
	assert.ok(events.some(([name, detail]) => name === "conflicts" && detail.cycles.includes(1)));
	server.requests.length = 0;
	store.keep_mine_cycles([1]);
	await settle();
	const sent = cycle_writes().at(-1);
	assert.equal(sent.headers["If-Match"], '"3"');
	assert.deepEqual(sent.body, { title: "mine", comment: "", lastWriteClientUtc: "2026-03-20T09:00:00Z" }, "my version whole: its comment was empty");
	assert.equal(store.conflict_count(), 0);
	assert.equal(held[1].title, "mine");
});

test("412 on a cycle: keep the server's drops the change; equal versions ask nothing", async () => {
	held[1] = cycle(1, "2026-03-10", { revision: 2 });
	store.set_cycles([{ ...held[1] }]);
	held[1] = { ...held[1], title: "theirs", revision: 3 };
	store.queue_cycle_update(1, { comment: "mine" }, null);
	await settle();
	store.keep_server_cycles([1]);
	assert.equal(store.conflict_count(), 0);
	assert.equal(store.cycle_by_id(1).title, "theirs");
	assert.equal(store.cycle_by_id(1).comment, null);

	held[1] = { ...held[1], comment: "same", revision: 4 };
	store.queue_cycle_update(1, { comment: " same\r\n" }, null);
	await settle();
	assert.equal(store.conflict_count(), 0, "the same once stored: the server's is taken");
	assert.equal(store.cycle_by_id(1).revision, 4);
});

test("409 cycle_exists: a cycle made here on a date the server has one already goes, the page is told which", async () => {
	held[5] = cycle(5, "2026-03-15", { title: "elsewhere" });
	const made = store.queue_cycle_create("2026-03-15", null);
	await settle();
	const failed = events.find(([name]) => name === "cycle_failed");
	assert.equal(failed[1].code, "cycle_exists");
	assert.equal(failed[1].details.id, 5);
	assert.equal(store.cycle_by_id(made.id), null);
	assert.equal(store.cycle_starting("2026-03-15").id, 5, "the cycles are read again");
	assert.equal(store.pending_cycles.length, 0);
});

test("409 cycle_finished: the type of a finished cycle does not change, the change is dropped", async () => {
	held[1] = cycle(1, "2026-02-10", { finished: true });
	held[2] = cycle(2, "2026-03-10");
	store.set_cycles([held[2], held[1]]);
	assert.equal(store.is_finished(store.cycle_by_id(1)), true);
	assert.equal(store.is_finished(store.cycle_by_id(2)), false);
	store.queue_cycle_update(1, { method: "fertilityCare" }, null);
	await settle();
	assert.equal(events.find(([name]) => name === "cycle_failed")[1].code, "cycle_finished");
	assert.equal(store.cycle_by_id(1).method, "cervicalMucus");
	assert.equal(store.pending_cycles.length, 0);
});

test("409 stale_write on a change sent without If-Match: dropped, the cycle read again", async () => {
	held[1] = cycle(1, "2026-03-10", { title: "later", revision: 6 });
	store.set_cycles([cycle(1, "2026-03-10", { revision: 0 })]);
	server.handler = (request) => (request.method === "POST" && request.url.endsWith("/cycle/1") ? { status: 409, json: { error: { code: "stale_write", message: "" } } } : cycle_server(request));
	store.queue_cycle_update(1, { title: "mine" }, "2020-01-01T00:00:00Z", 0);
	await settle();
	assert.equal(cycle_writes()[0].headers["If-Match"], undefined, "no revision known: no If-Match");
	assert.equal(events.find(([name]) => name === "cycle_failed")[1].code, "stale_write");
	assert.equal(store.cycle_by_id(1).title, "later");
});

test("409 cycle_has_content on a day: the write is dropped, the cycle is back, the page is told, no error of the sync", async () => {
	const titled = cycle(1, "2026-03-10", { title: "Holidays", revision: 2 });
	held[1] = titled;
	store.set_cycles([titled]);
	store.set_day({ ...store.blank_day("2026-03-10"), cycleFirstDay: true, comment: "x", revision: 1 });
	server.handler = (request) => (request.method === "POST" && request.url.includes("/day/")
		? { status: 409, json: { error: { code: "cycle_has_content", message: "", details: { cycle: titled } } } } : cycle_server(request));
	store.queue_day({ date: "2026-03-10", cycleFirstDay: false, comment: "x", lastWriteClientUtc: "2026-03-20T09:00:00Z" });
	assert.equal(store.cycle_starting("2026-03-10"), null);
	await settle();
	const failed = events.find(([name]) => name === "failed");
	assert.equal(failed[1].code, "cycle_has_content");
	assert.equal(failed[1].cycle.title, "Holidays");
	assert.equal(store.cycle_starting("2026-03-10").title, "Holidays");
	assert.equal(store.days["2026-03-10"].cycleFirstDay, true);
	assert.equal(store.error, null);
	assert.equal(store.pending_count(), 0);
});

test("POST /account moved the current cycle's type: that cycle is read again", async () => {
	held[1] = cycle(1, "2026-03-10", { method: "fertilityCare", revision: 2 });
	store.set_cycles([cycle(1, "2026-03-10")]);
	await store.reload_cycle(1);
	assert.equal(store.cycle_by_id(1).method, "fertilityCare");
	assert.deepEqual(store.type_at("2026-03-12"), { method: "fertilityCare", temperatureTracking: false });
});

test("a copy of schema 10 is dropped with its queue kept; the cycles' queue and conflicts survive an update of the app", () => {
	localStorage.setItem("data_version", "10/16dev/test-webapp");
	localStorage.setItem("data_pending", JSON.stringify({ "2026-03-11": { op: "put", body: { date: "2026-03-11", comment: "x" }, base: 1 } }));
	store.init();
	assert.equal(store.pending["2026-03-11"].base, 1);
	store.pending_cycles = [{ id: "local-x", op: "create", startDate: "2026-04-01", title: "T", comment: "", method: "cervicalMucus", temperatureTracking: false, lastWriteClientUtc: null }];
	store.write("data_pending_cycles", store.pending_cycles);
	store.wipe_data(true);
	store.show_unsent();
	assert.equal(store.pending_cycles.length, 1);
	assert.equal(store.cycle_by_id("local-x").title, "T");
});

// --- what the timeline reads ------------------------------------------------------------------------------------------------------------
test("the editor: the type of the current cycle only, a cycle made by its day once it has its id", async () => {
	const { editor_rules, start_bounds, changed_fields } = await import("/screens/timeline/cycle_editor.js");
	store.set_cycles([cycle(2, "2026-03-10"), cycle(1, "2026-02-10"), { ...cycle("local-a", "2026-04-01"), revision: 0 }]);
	assert.deepEqual(editor_rules(store.cycle_by_id(1)), { editable: true, type: false }, "finished: its type is frozen");
	assert.deepEqual(editor_rules(store.cycle_by_id("local-a")), { editable: false, type: false }, "no id and no create waiting");
	store.set_cycles([cycle(2, "2026-03-10"), cycle(1, "2026-02-10")]);
	assert.deepEqual(editor_rules(store.cycle_by_id(2)), { editable: true, type: true }, "the current cycle");
	assert.deepEqual(start_bounds(store.cycle_by_id(1)), { min: "", max: "2026-03-09" });
	assert.equal(start_bounds(store.cycle_by_id(2)).min, "2026-02-11");
	// the form's fields that changed, as POST /cycle/{id} takes them
	const form = (values, checked) => ({
		elements: { title: { value: values.title }, comment: { value: values.comment }, startDate: { value: values.startDate } },
		querySelectorAll: (selector) => {
			const name = /name="([^"]+)"/.exec(selector)[1];
			return checked[name] !== undefined ? [{ value: checked[name], checked: true, type: "radio" }] : [];
		},
	});
	const opened = cycle(2, "2026-03-10", { title: "T" });
	assert.deepEqual(changed_fields(form({ title: "T ", comment: "", startDate: "2026-03-10" }, { method: "cervicalMucus", temperatureTracking: "0" }), opened, true), {});
	assert.deepEqual(changed_fields(form({ title: "", comment: "c", startDate: "2026-03-11" }, { method: "fertilityCare", temperatureTracking: "1" }), opened, true),
		{ title: "", comment: "c", startDate: "2026-03-11", method: "fertilityCare", temperatureTracking: true });
	assert.deepEqual(changed_fields(form({ title: "T", comment: "", startDate: "2026-03-10" }, { method: "fertilityCare", temperatureTracking: "1" }), opened, false), {}, "a frozen type sends nothing");
});

test("each cycle in its own type: a FertilityCare cycle stays one when the account is now cervical mucus", async () => {
	const { nfp_method_at, is_fc_at, has_temperature_at } = await import("/screens/timeline/cycle_view.js");
	store.account = { ...ACCOUNT, method: "cervicalMucus", temperatureTracking: false };
	store.set_cycles([cycle(2, "2026-03-10"), cycle(1, "2026-02-10", { method: "fertilityCare", temperatureTracking: true })]);
	assert.equal(nfp_method_at("2026-02-20"), 4);
	assert.equal(is_fc_at("2026-02-20"), true);
	assert.equal(has_temperature_at("2026-02-20"), true);
	assert.equal(nfp_method_at("2026-03-12"), 2);
	assert.equal(is_fc_at("2026-03-12"), false);
	assert.equal(nfp_method_at("2026-01-01"), 2, "before the first cycle: the account's");
});

test("the conflicts screen: the rows of a cycle and the fields that differ", async () => {
	const { cycle_row_value, differing_cycle_fields } = await import("/screens/conflicts/conflicts.js");
	const mine = cycle(1, "2026-03-10", { title: "mine" });
	const theirs = cycle(1, "2026-03-10", { title: "theirs", comment: " ", temperatureTracking: true, revision: 4 });
	assert.deepEqual(differing_cycle_fields(mine, theirs), ["title", "temperatureTracking"]);
	assert.deepEqual(differing_cycle_fields(null, theirs).length, 5, "deleted here: everything differs");
	assert.equal(cycle_row_value("title", mine), "mine");
	assert.equal(cycle_row_value("comment", theirs), null);
	assert.equal(cycle_row_value("title", null), null);
});
