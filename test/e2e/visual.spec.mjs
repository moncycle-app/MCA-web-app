// Visual regression: every screen compared with its baseline image (test/e2e/visual.spec.mjs-snapshots/), light and dark, phone and
// desktop. The page's clock starts at a fixed date and the account is made with fixed dates, so that the same data gives the same picture every day.
// Baselines depend on the fonts and the renderer: they are made, and compared, in the Playwright image only (Linux, see
// playwright.config.mjs); elsewhere these tests are skipped. After a wanted change of the look: `--update-snapshots`, then look at every new image before committing it.
import { test as base, expect, API } from "./fixtures.mjs";

const NOW = new Date("2026-03-20T09:00:00+01:00");
const TODAY = "2026-03-20";
const PREVIOUS = "2026-01-24";   // a finished cycle of 29 days
const CURRENT = "2026-02-22";    // the cycle under way, until TODAY
const VIEWPORTS = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 900 } };

function date_plus(start, count) {
	const date = new Date(start + "T12:00:00Z");
	date.setUTCDate(date.getUTCDate() + count);
	return date.toISOString().slice(0, 10);
}

// The days of a cycle, one entry per day from its start: [stamp, temperature, extra fields]. A missing entry is a day left to fill in.
const RED = ["Red"], GREEN = ["Green"], YELLOW = ["Yellow"];
function previous_cycle() {
	const days = [];
	for (let i = 0; i < 5; i++) days.push([RED, 36.45 - i * 0.02]);
	for (let i = 0; i < 5; i++) days.push([GREEN, 36.35 + (i % 2) * 0.05, { freeMucusSensation: ["dry"] }]);
	for (let i = 0; i < 4; i++) days.push([YELLOW, 36.4 + i * 0.03, { freeMucusSensation: ["wet"], freeMucusObservation: ["clear and stretchy"], stampBaby: true }]);
	days.push([YELLOW, 36.35, { isPeak: true, freeMucusObservation: ["clear and stretchy"], stampBaby: true, comment: "Peak" }]);
	for (let i = 0; i < 14; i++) days.push(i === 6 || i === 9 ? null : [GREEN, 36.75 + (i % 3) * 0.08, i === 2 ? { counterStart: 3 } : {}]);
	return days;
}
function current_cycle() {
	const days = [];
	for (let i = 0; i < 4; i++) days.push([RED, 36.5 - i * 0.03]);
	for (let i = 0; i < 6; i++) days.push([GREEN, 36.3 + (i % 3) * 0.04, i === 3 ? { sexUnion: true } : {}]);
	days.push(null, [YELLOW, 36.38, { freeMucusSensation: ["wet"] }], [YELLOW, 36.42, { comment: "A long comment, to see how a day row wraps its text on a narrow screen." }]);
	days.push([YELLOW, 36.33, { isPeak: true, stampBaby: true }]);
	for (let i = 0; i < 12; i++) days.push(i === 4 ? [null, null, { dayNotObserved: true }] : [GREEN, 36.8 + (i % 4) * 0.05]);
	days.push(null);   // today, empty
	return days;
}

const test = base.extend({
	// an account of its own (not the fixtures' one, whose cycle is relative to the real date), filled through the API
	visual_account: async ({ playwright }, use, info) => {
		const request = await playwright.request.newContext();
		const headers = { "Content-Type": "application/json" };
		const email = `visual-${info.workerIndex}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
		const password = "Passw0rdPassw0rd";
		const created = await (await request.post(API + "/_test/account", { headers, data: { email, password, nickname: "Testeuse", method: 2 } })).json();
		const auth = { ...headers, Authorization: "Bearer " + created.token };
		const ok = async (answer) => { expect(answer.ok(), await answer.text()).toBe(true); return answer; };
		await ok(await request.post(API + "/api/v3/account", { headers: auth, data: { method: "cervicalMucus", temperatureTracking: true, thermalAverage: true, language: "EN" } }));
		for (const [start, days] of [[PREVIOUS, previous_cycle()], [CURRENT, current_cycle()]]) {
			for (const [index, entry] of days.entries()) {
				if (!entry) continue;
				const [stamp, temperature, extra = {}] = entry;
				const data = { cycleFirstDay: index === 0, stampColor: stamp ? stamp[0] : null, temperature, ...extra, lastWriteClientUtc: new Date().toISOString() };
				await ok(await request.post(`${API}/api/v3/day/${date_plus(start, index)}`, { headers: auth, data }));
			}
		}
		const cycles = (await (await request.get(API + "/api/v3/cycle", { headers: auth })).json()).data;
		const current = cycles.find((cycle) => cycle.startDate === CURRENT);
		await ok(await request.post(`${API}/api/v3/cycle/${current.id}`, { headers: auth, data: { comment: "Holidays in the mountains" } }));
		await use({ email, password, auth, request });
		await request.dispose();
	},

	// signed in through the API (a cookie session), the clock starting at NOW (it runs: a frozen clock stops the chart's animation)
	visual_page: async ({ page, visual_account }, use) => {
		await page.clock.install({ time: NOW });
		const answer = await page.request.post("/api/v3/token", { data: { email: visual_account.email, password: visual_account.password, name: "WEB-APP visual", tokenDelivery: "cookie" } });
		expect(answer.ok()).toBe(true);
		await page.goto("/#/auth");
		await expect(page.locator("#i_login_email")).toBeVisible();
		await page.evaluate((id) => { localStorage.auth = id; }, String((await answer.json()).data.userId));
		await page.goto("about:blank");
		await use(page);
	},
});

test.use({ timezoneId: "Europe/Paris", locale: "en-GB", reducedMotion: "reduce" });
test.skip(process.platform !== "linux", "the baselines are made in the Playwright image (playwright.config.mjs)");

// Chart.js draws its animation on a canvas, which `animations: "disabled"` does not stop: wait until no canvas changes for a while
async function charts_settled(page) {
	const pictures = () => page.evaluate(() => [...document.querySelectorAll("canvas")].map((canvas) => canvas.toDataURL()).join());
	let before = await pictures();
	for (let tries = 0; tries < 20; tries++) {
		await page.waitForTimeout(300);
		const now = await pictures();
		if (now === before) return;
		before = now;
	}
	throw new Error("the charts never stopped moving");
}
const SHOT = { animations: "disabled", caret: "hide", maxDiffPixelRatio: 0.002 };
async function shot(page, name, options = {}) {
	await charts_settled(page);
	await expect(page).toHaveScreenshot(name + ".png", { ...SHOT, ...options });
}

async function timeline(page) {
	await page.goto("/");
	await expect(page.locator("#timeline")).toBeVisible();
	await expect(page.locator("#o-" + TODAY)).toBeVisible();
	await expect(page.locator(`#graph-c-${CURRENT} canvas`)).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
}

for (const scheme of ["light", "dark"]) {
	for (const [size, viewport] of Object.entries(VIEWPORTS)) {
		test.describe(`${scheme} ${size}`, () => {
			test.use({ colorScheme: scheme, viewport });
			const name = (screen) => `${screen}-${scheme}-${size}`;

			test("sign-in and sign-up", async ({ page }) => {
				await page.clock.install({ time: NOW });
				await page.goto("/#/auth");
				await expect(page.locator("#i_login_email")).toBeVisible();
				await shot(page, name("auth"));
				await page.goto("/#/register");
				await expect(page.locator("form").first()).toBeVisible();
				await shot(page, name("register"), { fullPage: true });
			});

			test("timeline", async ({ visual_page: page }) => {
				await timeline(page);
				await shot(page, name("timeline"));
				// the whole finished cycle: heading, chart with its thermal line, every day
				await charts_settled(page);
				await expect(page.locator(`#c-${PREVIOUS}`)).toHaveScreenshot(name("timeline-previous") + ".png", SHOT);
				await page.locator("#but_mini_maxi").click();
				await expect(page.locator("#recap")).toBeVisible();
				await shot(page, name("timeline-mini"));
			});

			test("day form", async ({ visual_page: page }) => {
				await timeline(page);
				await page.locator("#o-" + date_plus(CURRENT, 13)).click();
				await expect(page.locator("#day_form")).toBeVisible();
				await shot(page, name("day-form"));
			});

			test("cycle options", async ({ visual_page: page }) => {
				await timeline(page);
				await page.locator(`#c-${PREVIOUS} .cycle_head > h2`).click();
				const options = page.locator(`#c-${PREVIOUS} .cycle_options`);
				await expect(options).toHaveClass(/open/);
				await options.scrollIntoViewIfNeeded();
				await shot(page, name("cycle-options"));
			});

			test("settings", async ({ visual_page: page, visual_account }) => {
				const mask = [page.getByText(visual_account.email)];
				await page.goto("/#/settings");
				await expect(page.locator("#menu_tracking")).toBeVisible();
				await shot(page, name("settings"), { mask });
				for (const panel of ["tracking", "profile", "display", "descriptions", "notifications", "data", "deletion"]) {
					await page.goto("/#/settings/" + panel);
					await page.waitForLoadState("networkidle");
					await shot(page, name("settings-" + panel), { mask, fullPage: true });
				}
			});

			test("days to check", async ({ visual_page: page, visual_account }) => {
				await timeline(page);
				await page.locator("#o-" + TODAY).click();
				await expect(page.locator("#day_form")).toBeVisible();
				const elsewhere = await visual_account.request.post(`${API}/api/v3/day/${TODAY}`, { headers: visual_account.auth, data: { stampColor: "Red", comment: "Written on the phone", lastWriteClientUtc: new Date().toISOString() } });
				expect(elsewhere.ok()).toBe(true);
				await page.locator("#from_com").fill("Written on the computer");
				await page.locator("#from_com").blur();
				await expect(page.locator("#day_form_conflict")).toBeVisible();
				await page.locator("#day_form_close").click();
				await expect(page.locator("#conflicts_signal")).toBeVisible();
				await shot(page, name("timeline-conflict-signal"));
				await page.locator("#conflicts_signal").click();
				await expect(page.locator("#cf-" + TODAY)).toBeVisible();
				// when each side was written: the server's is the real time of the test run
				await shot(page, name("conflicts"), { mask: [page.locator(".cf_written")] });
			});
		});
	}
}
