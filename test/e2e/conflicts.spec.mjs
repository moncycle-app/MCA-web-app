// Days to check: two sessions of one account write the same day. The page (a cookie session) opens the day, the other session (a token)
// writes it meanwhile, the page's change is answered 412: the timeline shows the signal, the review screen both versions, and each
// choice ends with the chosen day on the server.
import { test, expect, API, today, open_today } from "./fixtures.mjs";

async function server_day(account) {
	const answer = await account.request.get(`${API}/api/v3/day/${today()}`, { headers: account.auth });
	return (await answer.json()).data;
}
// the other session writes the day, over whatever it holds
async function write_elsewhere(account, comment) {
	const answer = await account.request.post(`${API}/api/v3/day/${today()}`, {
		data: { stampColor: "Red", comment, lastWriteClientUtc: new Date().toISOString() }, headers: account.auth,
	});
	expect(answer.ok()).toBe(true);
}
// the page changes the comment of the open day: its write names the revision the form opened on
async function conflict_from_page(page, account, mine, theirs) {
	await open_today(page);
	await write_elsewhere(account, theirs);
	await page.locator("#from_com").fill(mine);
	await page.locator("#from_com").blur();
	await expect(page.locator("#jour_form_conflict")).toBeVisible();
	await page.locator("#jour_form_close").click();
	await expect(page.locator("#conflicts_signal")).toBeVisible();
	await page.locator("#conflicts_signal").click();
	const card = page.locator("#cf-" + today());
	await expect(card).toBeVisible();
	await expect(card.locator(".cf_value", { hasText: mine })).toBeVisible();
	await expect(card.locator(".cf_value", { hasText: theirs })).toBeVisible();
	await expect(card.locator(".cf_row_diff .cf_diff").first()).toBeVisible();
	return card;
}

test("a day written in two sessions: keep mine, then keep the server's", async ({ page, signed_in, account }) => {
	const card = await conflict_from_page(signed_in, account, "mine <i>1</i> 👩‍👧", "theirs 1");
	expect((await server_day(account)).comment).toBe("theirs 1");
	await card.locator('button[value="mine"]').click();
	await expect(page.locator("#cf_none")).toBeVisible();
	await expect.poll(async () => (await server_day(account)).comment).toBe("mine <i>1</i> 👩‍👧");
	expect(await page.evaluate(() => Object.keys(JSON.parse(localStorage.data_conflicts || "{}")).length)).toBe(0);

	const again = await conflict_from_page(page, account, "mine 2", "theirs 2");
	await again.locator('button[value="server"]').click();
	await expect(page.locator("#cf_none")).toBeVisible();
	await page.goto("/");
	await expect(page.locator("#conflicts_signal")).toBeHidden();
	await open_today(page);
	await expect(page.locator("#from_com")).toHaveValue("theirs 2");
	expect((await server_day(account)).comment).toBe("theirs 2");
});
