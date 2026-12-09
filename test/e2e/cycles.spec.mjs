// Cycles of their own (/cycle of the API): the heading is the title when there is one, the comment shows under it, the editor changes them,
// moves and deletes the cycle, offers the type of the current cycle only, each cycle is drawn in its own type, and every refusal of the server
// is said (cycle_has_content, cycle_exists, cycle_finished, 412 to check). The account of the fixtures has one cycle, started 4 days ago.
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
async function open_editor(page, start) {
	await heading(page, start).click();
	await page.locator(`#c-${start} .cycle_edit_button`).click();
	await expect(page.locator("#cycle_editor")).toBeVisible();
}

test("a title and a comment: the heading is the title, as text, the comment under it, kept on the server", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	const start = days_ago(4);
	await expect(heading(page, start)).not.toHaveClass(/cycle_titled/);
	await expect(heading(page, start).locator(".nb_jours")).toBeVisible();
	await open_editor(page, start);
	await expect(page.locator("#ce_type")).toBeVisible();   // the current cycle: its type can change
	await page.locator("#ce_title").fill("<b>Holidays</b> 👩‍👧");
	await page.locator("#ce_comment").fill("line one\nline two");
	const saved = page.waitForResponse((answer) => /\/api\/v3\/cycle\/\d+$/.test(answer.url()) && answer.request().method() === "POST");
	await page.locator("#ce_save").click();
	const request = (await saved).request();
	expect(request.headers()["if-match"]).toMatch(/^"\d+"$/);
	expect(request.postDataJSON()).toMatchObject({ title: "<b>Holidays</b> 👩‍👧", comment: "line one\nline two" });
	await expect(heading(page, start)).toHaveText("<b>Holidays</b> 👩‍👧");
	await expect(heading(page, start).locator("b")).toHaveCount(0);
	await expect(page.locator(`#c-${start} .cycle_comment`)).toHaveText("line one\nline two");
	expect((await current_cycle(account)).title).toBe("<b>Holidays</b> 👩‍👧");
	await page.reload();
	await expect(heading(page, start)).toHaveText("<b>Holidays</b> 👩‍👧");
});

test("the editor: a finished cycle keeps its type, the current one can change it", async ({ page, signed_in, account }) => {
	const older = await create_elsewhere(account, { startDate: days_ago(40) });
	expect(older.finished).toBe(true);
	await open_timeline(signed_in);
	await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
	await expect(page.locator(`#c-${days_ago(40)}`)).toBeAttached();
	await page.locator(`#c-${days_ago(40)}`).scrollIntoViewIfNeeded();
	await open_editor(page, days_ago(40));
	await expect(page.locator("#ce_type")).toBeHidden();
	await expect(page.locator("#ce_frozen")).toBeVisible();
	await expect(page.locator("#ce_title")).toBeEnabled();
	await page.locator("#ce_cancel").click();
	await expect(page.locator("#cycle_editor")).toBeHidden();
	await open_editor(page, days_ago(4));
	await expect(page.locator("#ce_type")).toBeVisible();
	await expect(page.locator("#ce_frozen")).toBeHidden();
});

test("the type of the current cycle: its days are drawn and edited in it, whatever the account's notation", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	await expect(page.locator("#o-" + today())).toHaveClass(/o_mucus/);
	await open_editor(page, days_ago(4));
	await page.locator('#ce_type input[name="method"][value="fertilityCare"]').check();
	const saved = page.waitForResponse((answer) => /\/api\/v3\/cycle\/\d+$/.test(answer.url()) && answer.request().method() === "POST");
	await page.locator("#ce_save").click();
	expect((await saved).request().postDataJSON()).toMatchObject({ method: "fertilityCare" });
	await expect(page.locator("#o-" + today())).toHaveClass(/o_fc/);
	await page.locator("#o-" + today()).click();
	await expect(page.locator("#form_fc")).toBeVisible();
	const account_answer = await account.request.get(`${API}/api/v3/account`, { headers: account.auth });
	expect((await account_answer.json()).data.method).toBe("cervicalMucus");
	expect((await current_cycle(account)).method).toBe("fertilityCare");
});

test("a new notation in the settings is the current cycle's too (meta.currentCycleUpdated)", async ({ page, signed_in, account }) => {
	await signed_in.goto("/#/settings/suivi");
	const cycle_read = page.waitForResponse((answer) => /\/api\/v3\/cycle\/\d+$/.test(answer.url()) && answer.request().method() === "GET");
	await page.locator("label[for=m_fertility_care]").click();
	expect((await cycle_read).ok()).toBe(true);
	await open_timeline(page);
	await expect(page.locator("#o-" + today())).toHaveClass(/o_fc/);
});

test("a cycle deleted: the question says its title and comment go too, its days stay", async ({ page, signed_in, account }) => {
	const cycle = await current_cycle(account);
	await create_elsewhere(account, { startDate: days_ago(40) });
	await update_elsewhere(account, cycle.id, { title: "To delete" });
	await open_timeline(signed_in);
	await open_editor(page, days_ago(4));
	let question = "";
	page.once("dialog", (dialog) => { question = dialog.message(); dialog.accept(); });
	const deleted = page.waitForResponse((answer) => answer.url().includes(`/api/v3/cycle/${cycle.id}`) && answer.request().method() === "DELETE");
	await page.locator("#ce_delete_button").click();
	expect((await deleted).status()).toBe(204);
	expect(question).toMatch(/title|titre/i);
	expect(question).toMatch(/comment/i);
	expect((await cycles_of(account)).map((one) => one.startDate)).toEqual([days_ago(40)]);
	await expect(page.locator(`#c-${days_ago(4)}`)).toHaveCount(0);
	await expect(page.locator("#o-" + today())).toBeVisible();   // in the cycle before
});

test("cycle_has_content: the first day of a cycle with a title stays one, the user is told to delete the cycle first", async ({ page, signed_in, account }) => {
	const cycle = await current_cycle(account);
	await update_elsewhere(account, cycle.id, { title: "Holidays" });
	await open_timeline(signed_in);
	await page.locator("#o-" + days_ago(4)).click();
	await expect(page.locator("#ev_cycle_1st_day")).toBeChecked();
	let day_writes = 0;
	page.on("request", (request) => { if (request.url().includes("/api/v3/day/") && request.method() !== "GET") day_writes++; });
	// (a click, not uncheck(): the box is ticked again at once)
	await page.locator("#ev_cycle_1st_day").click();
	await expect(page.locator("#cycle_notice")).toBeVisible();
	await expect(page.locator("#ev_cycle_1st_day")).toBeChecked();
	expect(day_writes).toBe(0);
	await page.locator("#jour_form_close").click();
	await page.locator("#cycle_notice_open").click();
	await expect(page.locator("#cycle_editor")).toBeVisible();
	await expect(page.locator("#ce_title")).toHaveValue("Holidays");
});

test("cycle_has_content from the server: a title set elsewhere since the page read the cycle", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	await page.locator("#o-" + days_ago(4)).click();
	await update_elsewhere(account, (await current_cycle(account)).id, { comment: "set elsewhere" });
	const refused = page.waitForResponse((answer) => answer.url().includes("/api/v3/day/" + days_ago(4)) && answer.request().method() === "POST");
	await page.locator("#ev_cycle_1st_day").uncheck();
	expect((await refused).status()).toBe(409);
	await expect(page.locator("#cycle_notice")).toBeVisible();
	await expect(page.locator("#cycle_notice_text")).toContainText(/delete|supprime/i);
	expect((await current_cycle(account)).comment).toBe("set elsewhere");
});

test("cycle_exists: a move onto a date another session started a cycle on is refused, that cycle can be opened", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	const other = await create_elsewhere(account, { startDate: days_ago(2), title: "Elsewhere" });
	await open_editor(page, days_ago(4));
	await page.locator("#ce_start").fill(days_ago(2));
	const refused = page.waitForResponse((answer) => /\/api\/v3\/cycle\/\d+$/.test(answer.url()) && answer.request().method() === "POST");
	await page.locator("#ce_save").click();
	expect((await refused).status()).toBe(409);
	await expect(page.locator("#cycle_notice")).toBeVisible();
	await page.locator("#cycle_notice_open").click();
	await expect(page.locator("#ce_title")).toHaveValue("Elsewhere");
	expect((await cycles_of(account)).find((one) => one.id === other.id).startDate).toBe(days_ago(2));
});

test("cycle_finished: a type change of a cycle that another session finished meanwhile is refused and said", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	await open_editor(page, days_ago(4));
	await create_elsewhere(account, { startDate: days_ago(1) });
	await page.locator('#ce_type input[name="temperatureTracking"][value="1"]').check();
	const refused = page.waitForResponse((answer) => /\/api\/v3\/cycle\/\d+$/.test(answer.url()) && answer.request().method() === "POST");
	await page.locator("#ce_save").click();
	const answer = await refused;
	expect(answer.status()).toBe(409);
	expect((await answer.json()).error.code).toBe("cycle_finished");
	await expect(page.locator("#cycle_notice")).toBeVisible();
	expect((await current_cycle(account)).temperatureTracking).toBe(false);
});

test("412 on a cycle: both versions on the conflicts screen, keep mine writes it over the server's", async ({ page, signed_in, account }) => {
	await open_timeline(signed_in);
	await open_editor(page, days_ago(4));
	const cycle = await current_cycle(account);
	await update_elsewhere(account, cycle.id, { title: "theirs" });
	await page.locator("#ce_title").fill("mine");
	const refused = page.waitForResponse((answer) => /\/api\/v3\/cycle\/\d+$/.test(answer.url()) && answer.request().method() === "POST");
	await page.locator("#ce_save").click();
	expect((await refused).status()).toBe(412);
	await expect(page.locator("#conflicts_signal")).toBeVisible();
	await page.locator("#conflicts_signal").click();
	const card = page.locator("#cf-cycle-" + cycle.id);
	await expect(card).toBeVisible();
	await expect(card.locator(".cf_value", { hasText: "mine" })).toBeVisible();
	await expect(card.locator(".cf_value", { hasText: "theirs" })).toBeVisible();
	await card.locator('button[value="mine"]').click();
	await expect(page.locator("#cf_none")).toBeVisible();
	await expect.poll(async () => (await current_cycle(account)).title).toBe("mine");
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
