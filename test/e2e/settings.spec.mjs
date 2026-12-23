// The settings screen: every panel opens, the nickname saves by itself.
import { test, expect, API, sql } from "./fixtures.mjs";

test("every panel opens from the menu", async ({ page, signed_in }) => {
	await signed_in.goto("/#/settings");
	await expect(page.locator("#menu a.menu_item:not([hidden])").first()).toBeVisible();
	const names = await page.locator("#menu a.menu_item:not([hidden])").evaluateAll((items) => items.map((item) => item.id.replace("menu_", "")));
	expect(names.length).toBeGreaterThanOrEqual(7);
	for (const name of names) {
		await page.locator("#menu_" + name).click();
		await expect(page.locator("#panel_" + name)).toBeVisible();
		await page.locator("#nav_back").click();
		await expect(page.locator("#menu")).toBeVisible();
	}
});

test("the nickname saves by itself", async ({ page, signed_in }) => {
	await signed_in.goto("/#/settings/profile");
	const saved = page.waitForResponse((answer) => answer.url().endsWith("/api/v3/account") && answer.request().method() !== "GET");
	await page.locator("#i_nickname").fill("Nouveau pseudo");
	await page.locator("#i_nickname").blur();
	expect((await saved).ok()).toBe(true);
	await page.reload();
	await expect(page.locator("#i_nickname")).toHaveValue("Nouveau pseudo");
});

// The Affichage panel: each optional setting is a form that sends its key alone, null puts it back to the default, and the timeline follows.
const posted = (page) => page.waitForResponse((answer) => answer.url().endsWith("/api/v3/account") && answer.request().method() === "POST");

test("the date order is saved alone and the day rows follow it, then it is reset with null", async ({ page, signed_in, account }) => {
	await signed_in.goto("/#/settings/display");
	const reset = page.locator('form[data-setting="dateOrder"] button[name="reset"]');
	await expect(reset).toBeDisabled();
	await expect(reset).toBeHidden();   // at its default, there is nothing to go back to
	await expect(page.locator("#i_date_order")).toHaveValue("DAY_FIRST");
	let saved = posted(page);
	await page.locator("#i_date_order").selectOption("MONTH_FIRST");
	expect((await saved).request().postDataJSON()).toEqual({ dateOrder: "MONTH_FIRST" });
	await expect(reset).toBeEnabled();
	await expect(reset).toBeVisible();
	await page.goto("/");
	await expect(page.locator("#timeline .d").first()).toHaveText(/^(Today|Auj\.)$/);
	// "T NOV 3": the initial, the month on 3 letters, the day (and ", 25" when the year is not this one)
	await expect(page.locator("#timeline .d").nth(1)).toHaveText(/^\S [^\d\s]{3} \d{1,2}(, \d\d)?$/);
	await page.goto("/#/settings/display");
	saved = posted(page);
	await reset.click();
	expect((await saved).request().postDataJSON()).toEqual({ dateOrder: null });
	await expect(page.locator("#i_date_order")).toHaveValue("DAY_FIRST");
	await page.goto("/");
	await expect(page.locator("#timeline .d").nth(1)).toHaveText(/^\S \d{1,2} [^\d\s]{3}( \d\d)?$/);
	const stored = await (await account.request.get(`${API}/api/v3/account`, { headers: account.auth })).json();
	expect(stored.data.settings.dateOrder.isSet).toBe(false);
});

test("the colour behind the days can be switched off", async ({ page, signed_in, account }) => {
	await signed_in.goto("/#/settings/display");
	await expect(page.locator("#i_day_background")).toBeChecked();
	const saved = posted(page);
	await page.locator('label[for="i_day_background"]').click();   // the box itself is drawn by its label
	expect((await saved).request().postDataJSON()).toEqual({ dayBackgroundColor: false });
	await page.goto("/");
	await expect(page.locator("html")).toHaveClass(/no_day_color/);
	await expect.poll(async () => (await (await account.request.get(`${API}/api/v3/account`, { headers: account.auth })).json()).data.settings.dayBackgroundColor.value).toBe(false);
});

test("the temperature unit is offered with the temperature, and a refused change puts the control back", async ({ page, signed_in, account }) => {
	await signed_in.goto("/#/settings/display");
	await expect(page.locator("#f_temperature_unit")).toBeHidden();   // the account does not track the temperature
	await account.request.post(`${API}/api/v3/account`, { data: { temperatureTracking: true }, headers: { "Content-Type": "application/json", ...account.auth } });
	await page.reload();
	await expect(page.locator("#f_temperature_unit")).toBeVisible();
	await expect(page.locator("#i_temperature_unit")).toHaveValue("C");
	await page.route("**/api/v3/account", (route) => route.request().method() === "POST"
		? route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "Validation failed.", details: { issues: [{ field: "temperatureUnit", code: "invalid_value", message: "not an unit" }] } } } })
		: route.fallback());
	await page.locator("#i_temperature_unit").selectOption("F");
	await expect(page.locator("#i_temperature_unit")).toHaveValue("C");
	await expect(page.locator('form[data-setting="temperatureUnit"] .form_msg')).toContainText("not an unit");
});

// The thermal average line of the temperature chart is the account's optional setting `thermalAverage`: a form of its own like the others, offered
// with the temperature and only when the server knows the setting, synced to the person's other devices.
const track_temperature = (account) => account.request.post(`${API}/api/v3/account`, { data: { temperatureTracking: true }, headers: { "Content-Type": "application/json", ...account.auth } });
const account_posts = (page) => {
	const bodies = [];
	page.on("request", (request) => { if (request.url().endsWith("/api/v3/account") && request.method() === "POST") bodies.push(request.postDataJSON()); });
	return bodies;
};

// another browser of the same person: a context of its own (its own localStorage), signed in like `signed_in`
async function second_device(browser, account, base_url) {
	const context = await browser.newContext({ baseURL: base_url });
	await context.route("**/api/v3/server_info", async (route) => {
		const answer = await route.fetch();
		const body = await answer.json();
		if (body.data) { delete body.data.newsUrl; delete body.data.termsOfServiceUrl; delete body.data.termsOfServiceUrls; }
		await route.fulfill({ response: answer, json: body });
	});
	const page = await context.newPage();
	const answer = await page.request.post("/api/v3/token", { data: { email: account.email, password: account.password, name: "WEB-APP e2e 2", tokenDelivery: "cookie" } });
	expect(answer.ok()).toBe(true);
	await page.goto("/#/auth");
	await expect(page.locator("#i_login_email")).toBeVisible();
	await page.evaluate((id) => { localStorage.auth = id; }, String((await answer.json()).data.userId));
	await page.goto("about:blank");
	return { page, context };
}

test("the thermal average is an account setting: sent alone, kept across a reload and on another device, reset with null", async ({ page, signed_in, account, browser }, info) => {
	await signed_in.goto("/#/settings/display");
	await expect(page.locator("#f_thermal_average")).toBeHidden();   // the account does not track the temperature
	await track_temperature(account);
	await page.reload();
	await expect(page.locator("#f_thermal_average")).toBeVisible();
	await expect(page.locator("#i_thermal_average")).not.toBeChecked();   // off by default
	await expect(page.locator("#f_thermal_average")).toContainText("indication only");   // the explanation, from the catalog
	await expect(page.locator("#f_thermal_average")).not.toContainText("device");
	const reset = page.locator('form[data-setting="thermalAverage"] button[name="reset"]');
	await expect(reset).toBeDisabled();
	const bodies = account_posts(page);
	let saved = posted(page);
	await page.locator('label[for="i_thermal_average"]').click();   // the box itself is drawn by its label
	expect((await saved).request().postDataJSON()).toEqual({ thermalAverage: true });
	await page.waitForTimeout(300);
	expect(bodies).toEqual([{ thermalAverage: true }]);   // one request, the key alone
	await expect(page.locator("#i_thermal_average")).toBeChecked();
	await expect(reset).toBeEnabled();
	expect(await page.evaluate(() => localStorage.getItem("thermal_average"))).toBeNull();   // nothing kept on the device
	await page.reload();
	await expect(page.locator("#i_thermal_average")).toBeChecked();
	// the person's other device
	const other = await second_device(browser, account, info.project.use.baseURL);
	await other.page.goto("/#/settings/display");
	await expect(other.page.locator("#i_thermal_average")).toBeChecked();
	await other.context.close();
	// back to the default
	saved = posted(page);
	await reset.click();
	expect((await saved).request().postDataJSON()).toEqual({ thermalAverage: null });
	await expect(page.locator("#i_thermal_average")).not.toBeChecked();
	const stored = await (await account.request.get(`${API}/api/v3/account`, { headers: account.auth })).json();
	expect(stored.data.settings.thermalAverage).toEqual({ value: false, isSet: false, default: false });
});

test("the thermal average box is absent when the server does not send the setting", async ({ page, signed_in, account }) => {
	await track_temperature(account);
	await page.route("**/api/v3/account", async (route) => {
		if (route.request().method() !== "GET") return route.fallback();
		const answer = await route.fetch();
		if (answer.status() !== 200) return route.fulfill({ response: answer });
		const body = await answer.json();
		delete body.data.settings.thermalAverage;   // an older server, or one of the person's own
		await route.fulfill({ response: answer, json: body });
	});
	await signed_in.goto("/#/settings/display");
	await expect(page.locator("#f_temperature_unit")).toBeVisible();   // the temperature is tracked: the panel is drawn from this account
	await expect(page.locator("#f_thermal_average")).toBeHidden();
});

test("a refused thermal average puts the box back and says why", async ({ page, signed_in, account }) => {
	await track_temperature(account);
	await signed_in.goto("/#/settings/display");
	await expect(page.locator("#i_thermal_average")).not.toBeChecked();
	await page.route("**/api/v3/account", (route) => route.request().method() === "POST"
		? route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "Validation failed.", details: { issues: [{ field: "thermalAverage", code: "unknown_field", message: "unknown field" }] } } } })
		: route.fallback());
	await page.locator('label[for="i_thermal_average"]').click();
	await expect(page.locator("#i_thermal_average")).not.toBeChecked();
	await expect(page.locator('form[data-setting="thermalAverage"] .form_msg')).toContainText("unknown field");
});

test("a token made in the settings is asked in the answer, for the length chosen, in minutes", async ({ signed_in, account }) => {
	await signed_in.goto("/#/settings/devices");
	await signed_in.locator("#panel_devices summary").click();
	await signed_in.locator("#i_token_new_name").fill("backup script");
	await signed_in.locator("#i_token_new_expires").selectOption("129600");   // 90 days
	await signed_in.locator("#i_token_new_password").fill(account.password);
	const sent = signed_in.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/v3/token"));
	await signed_in.locator("#but_token_create").click();
	const payload = (await sent).postDataJSON();
	expect(payload.tokenDelivery).toBe("body");
	expect(payload.expiresInMinutes).toBe(129600);
	for (const legacy of ["cookie", "expiresInDays"]) expect(payload).not.toHaveProperty(legacy);
	await expect(signed_in.locator("#token_new_result")).toBeVisible();
	await expect(signed_in.locator("#i_token_new_value")).toHaveValue(/^[A-Za-z0-9]{256}$/);
	const { rows } = await sql(account.request, "SELECT TIMESTAMPDIFF(MINUTE, date_creation, date_expire) AS minutes FROM auth_token WHERE no_user_account = ? AND name = 'backup script'", [account.user_id]);
	expect(rows.map((row) => Number(row.minutes))).toEqual([129600]);
	expect(await signed_in.context().cookies()).toEqual(expect.arrayContaining([expect.objectContaining({ name: "MONCYCLEAPP_TOKEN" })]));   // the session's own cookie stays
});
