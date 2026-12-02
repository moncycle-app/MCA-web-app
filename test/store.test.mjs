// The local copy: queue, retry, refusals, end of session, drop of an old copy, descriptions made offline. localStorage is a stub in memory and
// the API is scripted (test/support/fake_api.mjs); nothing here touches a network.
import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { install } from "./support/browser_stub.mjs";
import { server, install_fake_api, location_calls } from "./support/fake_api.mjs";

install();
install_fake_api();
const { moncycle_store: store } = await import("/js/model/store.js");
const { moncycle_config } = await import("/js/core/config.js");
moncycle_config.set_api_url("/api/v3");   // the default is relative to the page

const ACCOUNT = { userId: 7, nickname: "T", method: "cervicalMucus", temperatureTracking: false, settings: { timelineAscending: { value: true, isSet: false, default: true } }, customSettings: {} };
const DAY = "2026-03-10";
const events = [];

function answer_for(request) {
	const path = request.url.replace("/api/v3", "");
	if (path === "/server_info") return { status: 200, json: { data: { appVersion: "16dev" } } };
	if (path.startsWith("/day/") && request.method === "POST") return { status: 200, json: { data: { ...request.body, cycleStartDate: DAY, cycleDay: 1, lastWriteDb: "2026-03-10T10:00:00Z" } } };
	return { status: 404, json: { error: { code: "not_found", message: "" } } };
}

beforeEach(() => {
	localStorage.clear();
	location_calls.length = 0;
	server.requests.length = 0;
	server.handler = answer_for;
	events.length = 0;
	store.listeners = {};
	["changed", "sent", "failed", "status"].forEach((name) => store.on(name, (detail) => events.push([name, detail])));
	store.expired = false;
	store.checked_version = true;   // the version stamp is the business of its own tests
	store.compat = null;
	store.blocked = null;
	store.error = null;
	store.retry_count = 0;
	store.touched = {};
	store.edit_base = {};
	store.wipe_data(false);
	store.account = { ...ACCOUNT, allCyclesFirstDay: [DAY], allObservationPausedDates: [] };
});
afterEach(() => { clearTimeout(store.retry_timer); clearTimeout(store.poll_timer); });

const body = (extra = {}) => ({ date: DAY, stampColor: "Green", comment: "x", lastWriteClientUtc: "2026-03-10T09:00:00Z", ...extra });
const writes = () => server.requests.filter((request) => request.method !== "GET" && request.url.includes("/day/"));

test("a day is in the copy and the queue at once, then sent and replaced by the server's", async () => {
	store.queue_day(body());
	assert.equal(store.get_day(DAY).stampColor, "Green");
	assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem("data_pending"))), [DAY]);
	await store.flush();
	assert.equal(writes().length, 1);
	assert.equal(store.pending_count(), 0);
	assert.equal(JSON.parse(localStorage.getItem("data_pending")).length ?? Object.keys(JSON.parse(localStorage.getItem("data_pending"))).length, 0);
	assert.equal(store.days[DAY].lastWriteDb, "2026-03-10T10:00:00Z");
	assert.ok(events.some(([name, detail]) => name === "sent" && detail.date === DAY));
});

test("a day that cannot be sent waits, the error says network, and a later flush sends it", async () => {
	let up = false;
	server.handler = (request) => (up ? answer_for(request) : { status: 0 });
	store.queue_day(body());
	await assert.rejects(store.flush());
	assert.equal(store.pending_count(), 1);
	assert.equal(store.error.kind, "network");
	assert.ok(store.retry_timer, "a retry is planned");
	up = true;
	await store.flush();
	assert.equal(store.pending_count(), 0);
	assert.equal(store.error, null);
});

test("a server in trouble is retried, a refusal (4xx) is dropped and the day downloaded again", async () => {
	server.handler = () => ({ status: 500, json: { error: { code: "server_error", message: "boom" } } });
	store.queue_day(body());
	await assert.rejects(store.flush());
	assert.equal(store.pending_count(), 1);
	assert.equal(store.error.kind, "server");

	server.handler = (request) => {
		if (request.method === "POST") return { status: 400, json: { error: { code: "validation_failed", message: "bad", details: { issues: [{ field: "comment", code: "too_long", message: "Too long." }] } } } };
		return { status: 200, json: { data: { ...body({ comment: "server" }), cycleStartDate: DAY, cycleDay: 1 } } };
	};
	await store.flush();
	assert.equal(store.pending_count(), 0);
	const failed = events.find(([name]) => name === "failed")[1];
	assert.equal(failed.date, DAY);
	assert.equal(failed.message, "Too long.");
	assert.equal(store.days[DAY].comment, "server");
});

test("409 stale_write: the late write is dropped and the server's day comes back", async () => {
	server.handler = (request) => {
		if (request.method === "POST") return { status: 409, json: { error: { code: "stale_write", message: "late" } } };
		return { status: 200, json: { data: { ...body({ comment: "newer elsewhere" }), cycleStartDate: DAY, cycleDay: 1 } } };
	};
	store.queue_day(body({ comment: "mine" }));
	await store.flush();
	assert.equal(store.pending_count(), 0);
	assert.equal(store.error.kind, "rejected");
	assert.equal(store.error.code, "stale_write");
	assert.equal(store.days[DAY].comment, "newer elsewhere");
	assert.deepEqual(store.stale, []);
});

test("401 unauthorized ends the session: storage emptied, back to /auth", async () => {
	store.init();
	server.handler = () => ({ status: 401, json: { error: { code: "unauthorized", message: "no" } } });
	localStorage.setItem("auth", "7");
	store.queue_day(body());
	await assert.rejects(store.flush());
	assert.equal(localStorage.length, 0);
	assert.deepEqual(location_calls, ["replace /#/auth", "reload"]);
	assert.equal(store.expired, true);
});

test("a 401 that is a wrong password is not the end of the session", () => {
	assert.equal(store.is_unauthorized({ status: 401, responseJSON: { error: { code: "invalid_credentials" } } }), false);
	assert.equal(store.is_unauthorized({ status: 401, responseJSON: { error: { code: "unauthorized" } } }), true);
	assert.equal(store.is_unauthorized({ status: 401 }), true);
	assert.equal(store.is_unauthorized({ status: 403 }), false);
});

test("the body of a day read keeps the note's boolean and list", () => {
	const read = { ...store.blank_day(DAY), codifiedBleedingBrown: true, codifiedMucusObservation: ["K", "L"], codifiedMucusSensation: "0", cycleDay: 3 };
	const again = store.body_of_day(read, "2026-03-10T10:00:00Z");
	assert.equal(again.codifiedBleedingBrown, true);
	assert.deepEqual(again.codifiedMucusObservation, ["K", "L"]);
	assert.equal(again.codifiedMucusSensation, "0");
	assert.equal(again.cycleDay, undefined);
});

test("a copy of schema 8 is dropped, its queue kept with the note of the API", () => {
	localStorage.setItem("data_version", "8/16dev/test-webapp");
	localStorage.setItem("data_account", JSON.stringify(ACCOUNT));
	localStorage.setItem("data_last_sync", JSON.stringify("2026-03-10T00:00:00Z"));
	localStorage.setItem("data_day_" + DAY, JSON.stringify({ date: DAY, codifiedBleedingObservation: "VLB", codifiedMucusObservation: "KL" }));
	const packed = { ...body(), codifiedBleedingObservation: "VLB", codifiedMucusSensation: "10", codifiedMucusObservation: "KL" };
	localStorage.setItem("data_pending", JSON.stringify({ [DAY]: { op: "put", body: packed }, "2026-03-09": { op: "delete", lastWriteClientUtc: null } }));
	store.init();
	// the copy is gone; the day of the queue is shown from the queue (the user's latest), not from the old copy
	assert.deepEqual(Object.keys(store.days), [DAY]);
	assert.equal(store.days[DAY].codifiedBleedingObservation, "VL");
	assert.equal(store.last_sync, null);
	assert.equal(store.pending_count(), 2);
	const kept = JSON.parse(localStorage.getItem("data_pending"))[DAY].body;
	assert.equal(kept.codifiedBleedingObservation, "VL");
	assert.equal(kept.codifiedBleedingBrown, true);
	assert.deepEqual(kept.codifiedMucusObservation, ["K", "L"]);
	assert.equal(kept.comment, packed.comment);
	assert.equal(store.pending["2026-03-09"].op, "delete");
});

test("a copy of another schema is dropped, with its queue", () => {
	localStorage.setItem("data_version", "7/16dev/test-webapp");
	localStorage.setItem("data_account", JSON.stringify(ACCOUNT));
	localStorage.setItem("data_last_sync", JSON.stringify("2026-03-10T00:00:00Z"));
	localStorage.setItem("data_day_" + DAY, JSON.stringify({ date: DAY, comment: "old" }));
	localStorage.setItem("data_pending", JSON.stringify({ [DAY]: { op: "put", body: body() } }));
	localStorage.setItem("auth", "7");
	store.init();
	assert.deepEqual(store.days, {});
	assert.equal(store.account, null);
	assert.equal(store.pending_count(), 0);
	assert.equal(localStorage.getItem("data_day_" + DAY), null);
	assert.equal(localStorage.getItem("auth"), "7");
});

test("a copy of the same schema is read back, queue included", () => {
	localStorage.setItem("data_version", `${store.schema}/16dev/test-webapp`);
	localStorage.setItem("data_account", JSON.stringify({ ...ACCOUNT, allCyclesFirstDay: [DAY], allObservationPausedDates: [] }));
	localStorage.setItem("data_last_sync", JSON.stringify("2026-03-10T00:00:00Z"));
	localStorage.setItem("data_day_" + DAY, JSON.stringify({ date: DAY, comment: "kept" }));
	localStorage.setItem("data_pending", JSON.stringify({ [DAY]: { op: "put", body: body() } }));
	store.init();
	assert.equal(store.days[DAY].comment, "kept");
	assert.equal(store.pending_count(), 1);
});

test("an update of the API drops the copy, keeps the queue and reloads the page", async () => {
	store.checked_version = false;
	store.webapp_version = { version: "test-webapp" };
	localStorage.setItem("data_version", `${store.schema}/15/test-webapp`);
	localStorage.setItem("data_day_" + DAY, JSON.stringify({ date: DAY, comment: "old" }));
	server.handler = (request) => (request.method === "POST" ? { status: 0 } : answer_for(request));   // the write waits in the queue
	store.queue_day(body());
	await new Promise((resolve) => setTimeout(resolve, 20));
	server.requests.length = 0;
	store.check_version();   // never settles: the page is reloaded
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(location_calls, ["reload"]);
	assert.equal(store.pending_count(), 1);
	assert.equal(localStorage.getItem("data_version"), `${store.schema}/16dev/test-webapp`);
});

test("a description made offline shows at once, is sent, then lives in the server's list", async () => {
	server.handler = (request) => {
		if (request.url.endsWith("/description") && request.method === "POST") return { status: 201, json: { data: { id: 31, name: request.body.name, type: request.body.type } } };
		return answer_for(request);
	};
	store.queue_description("  Fatigue ", "sensation", "2026-03-10T09:00:00Z");
	assert.deepEqual(store.all_descriptions().map((d) => [d.id, d.name, d.type]), [[null, "fatigue", "sensation"]]);
	await store.flush();
	assert.equal(store.pending_descriptions.length, 0);
	assert.deepEqual(store.all_descriptions().map((d) => [d.id, d.name]), [[31, "fatigue"]]);
});

test("a description whose name is taken is not a failure: the server's list is read again", async () => {
	server.handler = (request) => {
		if (request.url.endsWith("/description") && request.method === "POST") return { status: 409, json: { error: { code: "duplicate_name", message: "taken" } } };
		if (request.url.endsWith("/description")) return { status: 200, json: { data: [{ id: 5, name: "fatigue", type: "sensation", useCount: 0 }] } };
		return answer_for(request);
	};
	store.queue_description("fatigue", "sensation");
	await store.flush();
	assert.equal(store.pending_descriptions.length, 0);
	assert.equal(store.error, null);
	assert.deepEqual(store.all_descriptions().map((d) => d.id), [5]);
});

test("an API generation out of the range blocks every write and keeps the queue", async () => {
	server.handler = (request) => (request.url.endsWith("/server_info") ? { status: 200, json: { data: { appVersion: "99" } } } : answer_for(request));
	const incompatible = [];
	store.on("incompatible", (detail) => incompatible.push(detail));
	store.queue_day(body());
	await store.flush();
	assert.equal(writes().length, 0);
	assert.equal(store.pending_count(), 1);
	assert.equal(incompatible.length, 1);
});

/* ---------------------------------------------------------------------------
** Revisions, If-Match and the conflicts the user settles. `db` is a server that keeps revisions and answers If-Match as the contract
** says (412 revision_mismatch with details.current), and cleans the texts it stores as the real one does.
** ------------------------------------------------------------------------ */
const { clean_text, clean_label } = await import("/js/model/text.js");
const { blank_day } = await import("/js/model/day.js");

let db = {};
const day_in_db = (date) => db[date] || { ...blank_day(date), revision: 0 };
const if_match_of = (request) => request.headers["If-Match"];
function revision_server(request) {
	const path = request.url.replace("/api/v3", "");
	const date = (path.match(/^\/day\/(\d{4}-\d{2}-\d{2})/) || [])[1];
	if (path === "/server_info") return { status: 200, json: { data: { appVersion: "16dev" } } };
	if (!date) return { status: 404, json: { error: { code: "not_found", message: "" } } };
	const current = day_in_db(date);
	if (request.method === "GET") return { status: 200, json: { data: current }, headers: { ETag: `"${current.revision}"` } };
	const tag = if_match_of(request);
	if (tag !== undefined && tag !== `"${current.revision}"`) {
		return { status: 412, json: { error: { code: "revision_mismatch", message: "no longer that version", details: { current } } } };
	}
	if (request.method === "DELETE") {
		db[date] = { ...blank_day(date), revision: current.revision + 1 };
		return { status: 204, headers: { ETag: `"${db[date].revision}"` } };
	}
	const body = request.body;
	const stored = { ...blank_day(date), ...body, date, comment: clean_text(body.comment || ""), revision: current.revision + 1, lastWriteDb: "2026-03-10T10:00:00Z" };
	["freeMucusSensation", "freeMucusObservation", "freeOther"].forEach((key) => { stored[key] = (body[key] || []).map(clean_label); });
	db[date] = stored;
	return { status: current.revision ? 200 : 201, json: { data: stored }, headers: { ETag: `"${stored.revision}"` } };
}
// a write made elsewhere (another device): the revision moves
function written_elsewhere(date, fields) {
	const current = day_in_db(date);
	db[date] = { ...current, ...fields, revision: current.revision + 1, lastWriteClientUtc: "2026-03-11T08:00:00Z", lastWriteDb: "2026-03-11T08:00:01Z" };
	return db[date];
}
const conflict_events = () => events.filter(([name]) => name === "conflicts");
const day_writes = () => writes();

function with_revisions() {
	db = {};
	server.handler = revision_server;
	server.max_in_flight = 0;
	store.on("conflicts", (detail) => events.push(["conflicts", detail]));
}
// a day the copy holds as the server answered it
function known_day(date, revision, fields = {}) {
	db[date] = { ...blank_day(date), stampColor: "Green", comment: "seen", ...fields, revision };
	store.set_day({ ...db[date] });
}

test("text: the stored form of a text and of a label, joiners kept", () => {
	assert.equal(clean_text("  a\r\nb\rc\u0007\u0000 \t\n"), "a\nb\nc");
	assert.equal(clean_text(" x "), " x ", "a no-break space is no space to PHP's trim");
	assert.equal(clean_text("👩‍👧 ‎"), "👩‍👧 ‎");
	assert.equal(clean_label("  Dry\tSOFT "), "dry\tsoft");
});

test("a change remembers the revision it is based on, across two edits, and sends it as If-Match", async () => {
	with_revisions();
	known_day(DAY, 4);
	let up = false;
	server.handler = (request) => (up ? revision_server(request) : { status: 0 });
	store.queue_day(body({ comment: "one" }));
	await assert.rejects(store.flush());
	store.queue_day(body({ comment: "two" }));
	await assert.rejects(store.flush());
	assert.equal(store.pending[DAY].base, 4);
	up = true;
	await store.flush();
	assert.ok(day_writes().length >= 1);
	assert.ok(day_writes().every((request) => if_match_of(request) === '"4"'), "every try names the first base");
	assert.equal(store.days[DAY].revision, 5);
	assert.equal(store.days[DAY].comment, "two");
});

test("the day form keeps the revision it opened on, a sync under it does not move the base", async () => {
	with_revisions();
	known_day(DAY, 2);
	store.begin_edit(DAY);
	store.merge({ days: [written_elsewhere(DAY, { comment: "elsewhere" })] });
	assert.equal(store.days[DAY].revision, 3);
	server.handler = () => ({ status: 0 });
	store.queue_day(body({ comment: "mine" }));
	await assert.rejects(store.flush());
	assert.equal(store.pending[DAY].base, 2);
	store.end_edit();
});

test("a new day is sent with If-Match \"0\"; an entry of an older version of the app without If-Match", async () => {
	with_revisions();
	store.queue_day(body());
	await store.flush();
	assert.equal(if_match_of(day_writes()[0]), '"0"');

	server.requests.length = 0;
	localStorage.setItem("data_version", "9/16dev/test-webapp");
	localStorage.setItem("data_pending", JSON.stringify({ "2026-03-11": { op: "put", body: body({ date: "2026-03-11" }) } }));
	store.init();
	assert.equal(store.pending["2026-03-11"].base, undefined);
	await store.flush();
	assert.equal(day_writes().length, 1);
	assert.equal(if_match_of(day_writes()[0]), undefined);
	assert.equal(store.pending_count(), 0);
});

test("a cleared day keeps the revision of the ETag of its 204, and the next write names it", async () => {
	with_revisions();
	known_day(DAY, 3);
	store.queue_delete(DAY, "2026-03-10T09:00:00Z");
	await store.flush();
	assert.equal(store.days[DAY], undefined);
	assert.equal(store.revision_of(DAY), 4);
	assert.equal(JSON.parse(localStorage.getItem("data_revisions"))[DAY], 4);
	store.queue_day(body());
	await store.flush();
	assert.equal(if_match_of(day_writes().at(-1)), '"4"');
});

test("412: the day goes to the conflicts with both versions, the rest of the queue is sent, the copy shows the user's", async () => {
	with_revisions();
	const dates = ["2026-03-10", "2026-03-11", "2026-03-12"];
	dates.forEach((date) => known_day(date, 1));
	const theirs = written_elsewhere("2026-03-11", { comment: "on the other phone" });
	dates.forEach((date) => store.queue_day(body({ date, comment: "mine " + date })));
	await store.flush();
	assert.equal(store.pending_count(), 0);
	assert.deepEqual(Object.keys(store.conflicts), ["2026-03-11"]);
	const conflict = store.conflict_list()[0];
	assert.equal(conflict.local.comment, "mine 2026-03-11");
	assert.equal(conflict.server.comment, "on the other phone");
	assert.equal(conflict.server.revision, theirs.revision);
	assert.equal(conflict.local_written, "2026-03-10T09:00:00Z");
	assert.equal(conflict.server_written, "2026-03-11T08:00:00Z");
	assert.equal(store.days["2026-03-11"].comment, "mine 2026-03-11");
	assert.equal(db["2026-03-10"].comment, "mine 2026-03-10");
	assert.equal(db["2026-03-12"].comment, "mine 2026-03-12");
	assert.equal(conflict_events().at(-1)[1].count, 1);
	assert.equal(events.filter(([name, detail]) => name === "status").at(-1)[1].conflicts, 1);
	assert.ok(!events.some(([name]) => name === "failed"), "a conflict is no refusal");

	// a later sync brings that day again: the server's side follows, the conflict stays
	const newer = written_elsewhere("2026-03-11", { comment: "again elsewhere" });
	store.merge({ days: [newer] });
	assert.equal(store.conflicts["2026-03-11"].server.comment, "again elsewhere");
	assert.equal(store.days["2026-03-11"].comment, "mine 2026-03-11");

	// the list survives a reload of the store
	store.conflicts = {};
	localStorage.setItem("data_version", `${store.schema}/16dev/test-webapp`);
	store.init();
	assert.equal(store.conflict_count(), 1);
	assert.equal(store.conflicts["2026-03-11"].local.body.comment, "mine 2026-03-11");
});

test("keep mine: sent again with the server's revision; another 412 updates the conflict and nothing is retried by itself", async () => {
	with_revisions();
	known_day(DAY, 1);
	written_elsewhere(DAY, { comment: "elsewhere" });   // revision 2
	store.queue_day(body({ comment: "mine" }));
	await store.flush();
	assert.equal(store.conflict_count(), 1);

	server.requests.length = 0;
	written_elsewhere(DAY, { comment: "a third write" });   // revision 3: the user chose over revision 2
	store.keep_mine([DAY]);
	await store.flush();
	assert.deepEqual(day_writes().map(if_match_of), ['"2"']);
	assert.equal(store.conflicts[DAY].server.comment, "a third write");
	assert.equal(store.conflicts[DAY].server.revision, 3);
	await store.flush();
	assert.equal(day_writes().length, 1, "no new try without the user");

	store.keep_mine([DAY]);
	await store.flush();
	assert.equal(store.conflict_count(), 0);
	assert.equal(db[DAY].comment, "mine");
	assert.equal(store.days[DAY].revision, 4);
});

test("keep the server's: the change is dropped, the copy takes the server's day", async () => {
	with_revisions();
	known_day(DAY, 1);
	written_elsewhere(DAY, { comment: "elsewhere", isPeak: true });
	store.queue_day(body({ comment: "mine" }));
	await store.flush();
	server.requests.length = 0;
	assert.equal(store.keep_server([DAY]), 1);
	await store.flush();
	assert.equal(day_writes().length, 0);
	assert.equal(store.conflict_count(), 0);
	assert.equal(store.pending_count(), 0);
	assert.equal(store.days[DAY].comment, "elsewhere");
	assert.equal(store.days[DAY].isPeak, true);
	assert.equal(store.revision_of(DAY), 2);
});

test("a 412 on a day equal to the server's once stored (CRLF, trailing spaces, labels in another order) asks nothing", async () => {
	with_revisions();
	known_day(DAY, 1);
	written_elsewhere(DAY, { stampColor: "Green", comment: "a\nb", freeMucusSensation: ["dry", "soft"], temperature: 36.5, temperatureTime: "06:45:00", lastWriteClientUtc: "2026-03-11T08:00:00Z" });
	store.queue_day(body({ comment: "a\r\nb  ", freeMucusSensation: ["Soft ", "dry"], temperature: 36.5, temperatureTime: "06:45" }));
	await store.flush();
	assert.equal(store.conflict_count(), 0);
	assert.equal(store.pending_count(), 0);
	assert.equal(store.days[DAY].comment, "a\nb");
	assert.equal(store.revision_of(DAY), 2);
	assert.ok(events.some(([name, detail]) => name === "sent" && detail.date === DAY));
});

test("300 conflicts: sent a few at a time, then one choice for all of them", async () => {
	with_revisions();
	const dates = Array.from({ length: 300 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
	dates.forEach((date) => known_day(date, 1));
	dates.forEach((date) => written_elsewhere(date, { comment: "elsewhere" }));
	const slow = (request) => new Promise((resolve) => setTimeout(() => resolve(revision_server(request)), 1));
	server.handler = slow;
	dates.forEach((date) => store.queue_day(body({ date, comment: "offline for weeks" })));
	await store.flush();
	assert.equal(store.conflict_count(), 300);
	assert.ok(server.max_in_flight > 1 && server.max_in_flight <= store.flush_concurrency, "bounded concurrency: " + server.max_in_flight);

	const { bulk_choose } = await import("/screens/conflicts/conflicts.js");
	const i18n = await import("/js/core/i18n.js");
	const { readFileSync } = await import("node:fs");
	i18n.use_catalog(JSON.parse(readFileSync(new URL("../src/i18n/fr.json", import.meta.url), "utf8")), "fr");
	const asked = [];
	server.requests.length = 0;
	server.max_in_flight = 0;
	assert.equal(bulk_choose("mine", dates, (question) => { asked.push(question); return true; }), 300);
	await store.flush();
	assert.deepEqual(asked, ["Garder vos versions pour 300 jours ?"]);
	assert.equal(store.conflict_count(), 0);
	assert.equal(day_writes().length, 300);
	assert.ok(day_writes().every((request) => if_match_of(request) === '"2"'));
	assert.ok(server.max_in_flight <= store.flush_concurrency);
	assert.ok(dates.every((date) => db[date].comment === "offline for weeks"));

	// refused: nothing changes
	dates.slice(0, 5).forEach((date) => written_elsewhere(date, { comment: "x" }));
	dates.slice(0, 5).forEach((date) => store.queue_day(body({ date, comment: "y" })));
	await store.flush();
	assert.equal(bulk_choose("server", dates.slice(0, 5), () => false), 0);
	assert.equal(store.conflict_count(), 5);
});

test("a ZWJ emoji goes through the queue, the send and the answer whole", async () => {
	with_revisions();
	const family = "👩‍👧";
	store.queue_day(body({ comment: family + " ok  ", freeMucusSensation: [family] }));
	assert.ok(JSON.parse(localStorage.getItem("data_pending"))[DAY].body.comment.includes(family));
	await store.flush();
	assert.ok(day_writes()[0].body.comment.includes("‍"));
	assert.equal(store.days[DAY].comment, family + " ok");
	assert.deepEqual(store.days[DAY].freeMucusSensation, [family]);
});

test("a sync does not overwrite a waiting day nor move its base", async () => {
	with_revisions();
	known_day(DAY, 2);
	server.handler = () => ({ status: 0 });
	store.queue_day(body({ comment: "waiting" }));
	await assert.rejects(store.flush());
	store.touched = {};
	store.merge({ days: [written_elsewhere(DAY, { comment: "elsewhere" })] });
	assert.equal(store.days[DAY].comment, "waiting");
	assert.equal(store.pending[DAY].base, 2);
});

test("labels: a new name never goes to freeOther, and no label is made of type undefined", async () => {
	const { to_day_fields } = await import("/js/model/descriptions.js");
	const list = [{ name: "old", type: 0 }, { name: "dry", type: 2 }, { name: "clear", type: 1 }];
	assert.deepEqual(to_day_fields(["old", "dry", "clear", "unknown"], list), { freeMucusObservation: ["clear"], freeMucusSensation: ["dry"], freeOther: ["old"] });
	assert.throws(() => store.queue_description("x", "undefined"));
	assert.equal(store.pending_descriptions.length, 0);
});
