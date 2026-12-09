// Cycles of their own (/cycle of the API): the heading counts the days left to fill in, the note shows under it and is edited in place, the
// options of a cycle move its first day and delete it (its days stay), mark the days left of a finished cycle "not observed", each cycle is
// drawn in its own type, and every refusal of the server is said (cycle_has_content, cycle_exists, 412 to check). The account of the
// fixtures has one cycle, started 4 days ago.
import { test, expect, API, today, days_ago } from "./fixtures.mjs";

async function cycles_of(account) {
	const answer = await account.request.get(`${API}/api/v3/cycle`, { headers: account.auth });
	return (await answer.json()).data;
}
async function current_cycle(account) {
	return (await cycles_of(account)).find((cycle) => cycle.startDate === days_ago(4));
}
// another session (a token) writes a cycle
async function update_elsewhere(account, id, data) {
	const answer = await account.request.post(`${API}/api/v3/cycle/${id}`, { data, headers: account.auth });
	expect(answer.ok()).toBe(true);
	return (await answer.json()).data;
}
async function create_elsewhere(account, data) {
	const answer = await account.request.post(`${API}/api/v3/cycle`, { data, headers: account.auth });
	expect(answer.status()).toBe(201);
	return (await answer.json()).data;
}
// the timeline in its detailed ("maxi") view
async function open_timeline(page) {
	await page.goto("/");
	await expect(page.locator("#recap, #timeline").first()).toBeAttached();
	if (!(await page.locator("#timeline").isVisible())) await page.locator("#but_mini_maxi").click();
	await expect(page.locator("#o-" + today())).toBeVisible();
}
const heading = (page, start) => page.locator(`#c-${start} .cycle_head > h2`);
const options = (page, start) => page.locator(`#c-${start} .cycle_options`);
const note = (page, start) => page.locator(`#c-${start} .cycle_note textarea`);
async function open_options(page, start) {
	await heading(page, start).click();
	await expect(options(page, start)).toHaveClass(/open/);
}
const cycle_write = (id) => (answer) => answer.url().includes(`/api/v3/cycle/${id}`) && answer.request().method() === "POST";

test("the heading of the cycle under way: up to today, the days left to fill in", async ({ page, signed_in }) => {
	await open_timeline(signed_in);
	const title = heading(page, days_ago(4));
	await expect(title.locator(".nb_to_fill")).toBeVisible();
	await expect(title.locator(".cycle_fin")).toHaveText(/auj|today/i);
	// the figures stay, the comparison with the cycles before is gone; the type of a cycle is changed in the settings only
	await open_options(page, days_ago(4));
	await expect(options(page, days_ago(4)).locator(".stats_bar")).toBeVisible();
	await expect(options(page, days_ago(4)).locator(".stats_compare")).toHaveCount(0);
	await expect(options(page, days_ago(4)).locator(".cycle_not_observed_form")).toHaveCount(0);
	await expect(page.locator("#cycle_editor")).toHaveCount(0);
});

test("the note of a cycle: added from the options, saved when the field is left, as text, kept on the server", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	const start = days_ago(4);
	await expect(note(page, start)).toBeHidden();
	await open_options(page, start);
	await options(page, start).locator(".cycle_note_button").click();
	await expect(note(page, start)).toBeFocused();
	await note(page, start).fill("<b>line one</b>\nline two");
	const saved = page.waitForResponse(cycle_write((await current_cycle(account)).id));
	await note(page, start).blur();
	const request = (await saved).request();
	expect(request.headers()["if-match"]).toMatch(/^"\d+"$/);
	expect(request.postDataJSON()).toMatchObject({ comment: "<b>line one</b>\nline two" });
	await expect.poll(async () => (await current_cycle(account)).comment).toBe("<b>line one</b>\nline two");
	await page.reload();
	await expect(note(page, start)).toHaveValue("<b>line one</b>\nline two");
	await expect(page.locator(`#c-${start} .cycle_note b`)).toHaveCount(0);
});

test("the note: Escape gives the text back and saves nothing", async ({ page, signed_in, account }) => {
	const cycle = await current_cycle(account);
	await update_elsewhere(account, cycle.id, { comment: "kept" });
	await open_timeline(signed_in);
	let writes = 0;
	page.on("request", (request) => { if (request.url().includes("/api/v3/cycle/") && request.method() !== "GET") writes++; });
	await note(page, days_ago(4)).click();
	await note(page, days_ago(4)).fill("changed");
	await note(page, days_ago(4)).press("Escape");
	await expect(note(page, days_ago(4))).toHaveValue("kept");
	expect(writes).toBe(0);
});

test("a cycle deleted from its options: the question says its days stay and its note goes, the days join the cycle before", async ({ page, signed_in, account }) => {
	const cycle = await current_cycle(account);
	await create_elsewhere(account, { startDate: days_ago(40) });
	await update_elsewhere(account, cycle.id, { comment: "to delete" });
	await open_timeline(signed_in);
	await open_options(page, days_ago(4));
	let question = "";
	page.once("dialog", (dialog) => { question = dialog.message(); dialog.accept(); });
	const deleted = page.waitForResponse((answer) => answer.url().includes(`/api/v3/cycle/${cycle.id}`) && answer.request().method() === "DELETE");
	await options(page, days_ago(4)).locator(".cycle_delete_form button").click();
	expect((await deleted).status()).toBe(204);
	expect(question).toMatch(/précédent|previous/i);
	expect(question).toMatch(/note/i);
	expect((await cycles_of(account)).map((one) => one.startDate)).toEqual([days_ago(40)]);
	await expect(page.locator(`#c-${days_ago(4)}`)).toHaveCount(0);
	await expect(page.locator("#o-" + today())).toBeVisible();   // in the cycle before
});

test("the first day moved, between the first days around it", async ({ page, signed_in, account }) => {
	await create_elsewhere(account, { startDate: days_ago(40) });
	await open_timeline(signed_in);
	const cycle = await current_cycle(account);
	await open_options(page, days_ago(4));
	await options(page, days_ago(4)).locator(".cycle_move_button").click();
	const field = options(page, days_ago(4)).locator(".cycle_move_form [name=startDate]");
	await expect(field).toHaveAttribute("min", days_ago(39));
	await expect(field).toHaveAttribute("max", today());
	await field.fill(days_ago(6));
	const saved = page.waitForResponse(cycle_write(cycle.id));
	await options(page, days_ago(4)).locator(".cycle_move_form [type=submit]").click();
	expect((await saved).request().postDataJSON()).toMatchObject({ startDate: days_ago(6) });
	await expect(page.locator(`#c-${days_ago(6)}`)).toBeAttached();
	expect((await cycles_of(account)).find((one) => one.id === cycle.id).startDate).toBe(days_ago(6));
});

test("unticking the first day of a cycle asks first: no, the box is ticked again; yes, the cycle goes with its note, the day stays", async ({ page, signed_in, account }) => {
	const cycle = await current_cycle(account);
	await create_elsewhere(account, { startDate: days_ago(40) });
	await update_elsewhere(account, cycle.id, { comment: "a note" });
	await open_timeline(signed_in);
	await page.locator("#o-" + days_ago(4)).click();
	await expect(page.locator("#ev_cycle_1st_day")).toBeChecked();
	let writes = 0;
	page.on("request", (request) => { if (/\/api\/v3\/(day|cycle)\//.test(request.url()) && request.method() !== "GET") writes++; });
	page.once("dialog", (dialog) => dialog.dismiss());
	await page.locator("#ev_cycle_1st_day").click();
	await expect(page.locator("#ev_cycle_1st_day")).toBeChecked();
	expect(writes).toBe(0);
	let question = "";
	page.once("dialog", (dialog) => { question = dialog.message(); dialog.accept(); });
	const released = page.waitForResponse(cycle_write(cycle.id));
	const written = page.waitForResponse((answer) => answer.url().includes("/api/v3/day/" + days_ago(4)) && answer.request().method() === "POST");
	await page.locator("#ev_cycle_1st_day").click();
	expect((await released).request().postDataJSON()).toMatchObject({ comment: "" });
	expect((await written).status()).toBe(200);
	expect(question).toMatch(/note/i);
	await expect(page.locator("#cycle_notice")).toBeHidden();
	await expect.poll(async () => (await cycles_of(account)).map((one) => one.startDate)).toEqual([days_ago(40)]);
});

test("cycle_has_content from the server: a note set elsewhere since the page read the cycle; the notice opens the cycle", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	await page.locator("#o-" + days_ago(4)).click();
	await update_elsewhere(account, (await current_cycle(account)).id, { comment: "set elsewhere" });
	page.once("dialog", (dialog) => dialog.accept());
	const refused = page.waitForResponse((answer) => answer.url().includes("/api/v3/day/" + days_ago(4)) && answer.request().method() === "POST");
	await page.locator("#ev_cycle_1st_day").click();
	expect((await refused).status()).toBe(409);
	await expect(page.locator("#cycle_notice")).toBeVisible();
	expect((await current_cycle(account)).comment).toBe("set elsewhere");
	await page.locator("#cycle_notice_open").click();
	await expect(page.locator("#jour_form")).toBeHidden();
	await expect(options(page, days_ago(4))).toHaveClass(/open/);
});

test("the day deleted: a day that starts a cycle says the cycle goes too", async ({ page, signed_in, account }) => {
	await create_elsewhere(account, { startDate: days_ago(40) });
	await open_timeline(signed_in);
	await page.locator("#o-" + days_ago(4)).click();
	let question = "";
	page.once("dialog", (dialog) => { question = dialog.message(); dialog.accept(); });
	const cleared = page.waitForResponse((answer) => answer.url().includes("/api/v3/day/" + days_ago(4)) && answer.request().method() === "DELETE");
	await page.locator("#day_form_delete").click();
	expect((await cleared).status()).toBe(204);
	expect(question).toMatch(/cycle/i);
	await expect.poll(async () => (await cycles_of(account)).map((one) => one.startDate)).toEqual([days_ago(40)]);
});

test("a finished cycle: its days left to fill in marked not observed at once, its heading then gives its length", async ({ page, signed_in, account }) => {
	await create_elsewhere(account, { startDate: days_ago(10) });
	await open_timeline(signed_in);
	await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
	await expect(page.locator(`#c-${days_ago(10)}`)).toBeAttached();
	await page.locator(`#c-${days_ago(10)}`).scrollIntoViewIfNeeded();
	await expect(heading(page, days_ago(10)).locator(".nb_to_fill")).toBeVisible();
	await open_options(page, days_ago(10));
	page.once("dialog", (dialog) => dialog.accept());
	await options(page, days_ago(10)).locator(".cycle_not_observed_form button").click();
	await expect(heading(page, days_ago(10)).locator(".nb_to_fill")).toHaveCount(0);
	await expect(heading(page, days_ago(10)).locator(".nb_jours")).toHaveText("6");
	await expect.poll(async () => {
		const answer = await account.request.get(`${API}/api/v3/day/${days_ago(7)}`, { headers: account.auth });
		return (await answer.json()).data.dayNotObserved;
	}).toBe(true);
});

test("a new notation in the settings is the current cycle's too (meta.currentCycleUpdated)", async ({ page, signed_in, account }) => {
	await signed_in.goto("/#/settings/suivi");
	const cycle_read = page.waitForResponse((answer) => /\/api\/v3\/cycle\/\d+$/.test(answer.url()) && answer.request().method() === "GET");
	await page.locator("label[for=m_fertility_care]").click();
	expect((await cycle_read).ok()).toBe(true);
	await open_timeline(page);
	await expect(page.locator("#o-" + today())).toHaveClass(/o_fc/);
});

test("cycle_exists: a move onto a date another session started a cycle on is refused, that cycle can be opened", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	const other = await create_elsewhere(account, { startDate: days_ago(2) });
	await open_options(page, days_ago(4));
	await options(page, days_ago(4)).locator(".cycle_move_button").click();
	await options(page, days_ago(4)).locator(".cycle_move_form [name=startDate]").fill(days_ago(2));
	const refused = page.waitForResponse((answer) => /\/api\/v3\/cycle\/\d+$/.test(answer.url()) && answer.request().method() === "POST");
	await options(page, days_ago(4)).locator(".cycle_move_form [type=submit]").click();
	expect((await refused).status()).toBe(409);
	await expect(page.locator("#cycle_notice")).toBeVisible();
	await page.locator("#cycle_notice_open").click();
	await expect(options(page, days_ago(2))).toHaveClass(/open/);
	expect((await cycles_of(account)).find((one) => one.id === other.id).startDate).toBe(days_ago(2));
});

test("412 on a cycle: both versions on the conflicts screen, keep mine writes it over the server's", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	const cycle = await current_cycle(account);
	await open_options(page, days_ago(4));
	await options(page, days_ago(4)).locator(".cycle_note_button").click();
	await update_elsewhere(account, cycle.id, { comment: "theirs" });
	await note(page, days_ago(4)).fill("mine");
	const refused = page.waitForResponse(cycle_write(cycle.id));
	await note(page, days_ago(4)).blur();
	expect((await refused).status()).toBe(412);
	await expect(page.locator("#conflicts_signal")).toBeVisible();
	await page.locator("#conflicts_signal").click();
	const card = page.locator("#cf-cycle-" + cycle.id);
	await expect(card).toBeVisible();
	await expect(card.locator(".cf_value", { hasText: "mine" })).toBeVisible();
	await expect(card.locator(".cf_value", { hasText: "theirs" })).toBeVisible();
	await card.locator('button[value="mine"]').click();
	await expect(page.locator("#cf_none")).toBeVisible();
	await expect.poll(async () => (await current_cycle(account)).comment).toBe("mine");
});

test("a new cycle from the form is made with POST /cycle: the day keeps what it holds", async ({ page, signed_in, account }) => {
	await account.request.post(`${API}/api/v3/day/${days_ago(10)}`, { data: { stampColor: "Green", comment: "kept", lastWriteClientUtc: new Date().toISOString() }, headers: account.auth });
	await open_timeline(signed_in);
	// once every cycle is drawn, the timeline ends with the form of a cycle before the first one
	const form = page.locator("#new_cycle form");
	await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
	await expect(form).toBeAttached();
	await form.locator("[name=startDate]").fill(days_ago(10));
	const made = page.waitForResponse((answer) => answer.url().endsWith("/api/v3/cycle") && answer.request().method() === "POST");
	await form.locator("input[type=submit]").click();
	expect((await made).status()).toBe(201);
	const day = await (await account.request.get(`${API}/api/v3/day/${days_ago(10)}`, { headers: account.auth })).json();
	await expect(page.locator(`#c-${days_ago(10)}`)).toBeAttached();
	expect(day.data.comment).toBe("kept");
	expect(day.data.cycleFirstDay).toBe(true);
});
