// Sign-in, sign-out, session end, version gate, and who may open which address.
import { test, expect, sign_in_with_ui, sql, open_today } from "./fixtures.mjs";

const is_token_call = (request, method) => request.method() === method && request.url().endsWith("/api/v3/token");
const session_cookie = async (page) => (await page.context().cookies()).find((cookie) => cookie.name === "MONCYCLEAPP_TOKEN");

test("sign in from /auth, see the timeline, sign out", async ({ page, account }) => {
	await sign_in_with_ui(page, account);
	await expect(page.locator("#recap:visible, #timeline:visible")).toHaveCount(1);
	await page.goto("/#/settings");
	const logout = page.waitForRequest((request) => is_token_call(request, "DELETE"));
	await page.locator("#but_logout").click();
	await logout;   // the server ends the session, it is not only forgotten here
	await expect(page.locator("#i_login_email")).toBeVisible();   // the address changes just before the reload: wait for the screen that follows it
	await expect.poll(() => page.evaluate(() => localStorage.length)).toBe(0);
});

test("an ordinary sign-in asks for the cookie, no token reaches the script, and the server's default lifetime applies", async ({ page, account }) => {
	const sent = page.waitForRequest((request) => is_token_call(request, "POST"));
	await sign_in_with_ui(page, account);
	const payload = (await sent).postDataJSON();
	await expect(page.locator("#recap:visible, #timeline:visible")).toHaveCount(1);   // the app has reloaded: the storage is the signed-in page's
	expect(payload.tokenDelivery).toBe("cookie");
	for (const legacy of ["cookie", "expiresInDays", "expiresInMinutes"]) expect(payload).not.toHaveProperty(legacy);
	const cookie = await session_cookie(page);
	expect(cookie).toBeTruthy();
	expect(cookie.httpOnly).toBe(true);
	expect(await page.evaluate(() => [localStorage.getItem("auth_token"), sessionStorage.getItem("auth_token")])).toEqual([null, null]);
	// the cookie dies with its token, a year after sign-in on the server's default rule (it used to last five years)
	const { rows: [row] } = await sql(account.request, "SELECT UNIX_TIMESTAMP(date_creation) AS created FROM auth_token WHERE no_user_account = ? AND name LIKE 'WEB-APP %' ORDER BY no_auth_token DESC LIMIT 1", [account.user_id]);
	expect(Math.abs(cookie.expires - (Number(row.created) + 365 * 86400))).toBeLessThan(5);
});

test("\"this is not my device\": a token that dies after two hours on the server, in the answer, no cookie, sent as Bearer, ended by the sign-out", async ({ page, account }) => {
	await page.goto("/#/auth");
	await page.locator("#i_login_email").fill(account.email);
	await page.locator("#i_password").fill(account.password);
	await page.locator("#i_public_device").check();
	const sent = page.waitForRequest((request) => is_token_call(request, "POST"));
	await page.locator("#signin_but").click();
	const payload = (await sent).postDataJSON();
	expect(payload.tokenDelivery).toBe("body");
	expect(payload.expiresInMinutes).toBe(120);
	for (const legacy of ["cookie", "expiresInDays"]) expect(payload).not.toHaveProperty(legacy);
	await page.waitForURL((url) => url.hash === "#/");
	await expect(page.locator("#recap:visible, #timeline:visible")).toHaveCount(1);   // the app has reloaded: the storage is the signed-in page's

	expect(await session_cookie(page)).toBeUndefined();   // nothing the browser keeps after the tab
	const kept = await page.evaluate(() => ({ session: (sessionStorage.getItem("auth_token") || "").length, local: localStorage.length }));
	expect(kept).toEqual({ session: 256, local: 0 });
	// the server, not the page, ends it: exactly 120 minutes after its creation
	const { rows } = await sql(account.request, "SELECT TIMESTAMPDIFF(MINUTE, date_creation, date_expire) AS minutes FROM auth_token WHERE no_user_account = ? AND date_expire IS NOT NULL", [account.user_id]);
	expect(rows.map((row) => Number(row.minutes))).toEqual([120]);

	await page.goto("/#/settings");
	const logout = page.waitForRequest((request) => is_token_call(request, "DELETE"));
	await page.locator("#but_logout").click();
	expect((await logout).headers().authorization).toMatch(/^Bearer [A-Za-z0-9]{256}$/);
	await expect(page.locator("#i_login_email")).toBeVisible();
	const { rows: left } = await sql(account.request, "SELECT COUNT(*) AS n FROM auth_token WHERE no_user_account = ? AND date_expire IS NOT NULL", [account.user_id]);
	expect(Number(left[0].n)).toBe(0);
});

test("a signed-in user leaves /auth, a signed-out one leaves /settings", async ({ page, signed_in }) => {
	await signed_in.goto("/#/auth").catch(() => { });
	await expect(page).toHaveURL(/#\/$/);
	await page.evaluate(() => localStorage.clear());
	await page.context().clearCookies();
	await page.goto("/#/settings").catch(() => { });   // the redirect to /auth may abort this navigation
	await expect(page).toHaveURL(/#\/auth$/);
});

test("a session that ended on the server sends back to /auth with an empty storage", async ({ page, signed_in, account }) => {
	await open_today(signed_in);
	await sql(account.request, "DELETE FROM auth_token WHERE no_user_account = ?", [account.user_id]);
	await page.locator("#go_green").check();
	await expect(page.locator("#i_login_email")).toBeVisible();   // the address changes just before the reload: wait for the screen that follows it
	await expect.poll(() => page.evaluate(() => localStorage.length)).toBe(0);
});

test("an API generation out of the supported range stops the app and sends nothing", async ({ page, signed_in }) => {
	const writes = [];
	await page.route("**/api/v3/server_info", async (route) => {
		const answer = await route.fetch();
		const body = await answer.json();
		body.data.appVersion = "99";
		delete body.data.newsUrl;
		await route.fulfill({ response: answer, json: body });
	});
	page.on("request", (request) => { if (request.url().includes("/api/") && request.method() !== "GET") writes.push(request.method() + " " + request.url()); });
	await page.goto("/");
	await expect(page.locator("#compat_notice")).toBeVisible();
	expect(writes).toEqual([]);
});
