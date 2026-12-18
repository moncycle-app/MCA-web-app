import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./support/browser_stub.mjs";
install();
const { moncycle_config: config } = await import("/js/core/config.js");

test("parse_api_url", () => {
	assert.equal(config.parse_api_url("/api/v3"), "/api/v3");
	assert.equal(config.parse_api_url("api/v3"), "api/v3");
	assert.equal(config.parse_api_url("https://tableau.moncycle.app/api/v3/"), "https://tableau.moncycle.app/api/v3");
	assert.equal(config.parse_api_url("https://tableau.moncycle.app"), null);
	assert.equal(config.parse_api_url("ftp://x/api/v3"), null);
	assert.equal(config.parse_api_url(5), null);
});
test("api_url and remote", () => {
	config.set_api_url("/api/v3");
	assert.equal(config.api_url("/day/2026-03-10"), "/api/v3/day/2026-03-10");
	assert.equal(config.remote, false);
	config.set_api_url("https://api.example/api/v3");
	assert.equal(config.api_url("/token"), "https://api.example/api/v3/token");
	assert.equal(config.remote, true);
	assert.equal(config.is_api_call("https://api.example/api/v3/token"), true);
	assert.equal(config.is_api_call("https://other.example/api/v3/token"), false);
});

test("parse_token_delivery: cookie or body, nothing else", () => {
	assert.equal(config.parse_token_delivery("cookie"), "cookie");
	assert.equal(config.parse_token_delivery(" body "), "body");
	assert.equal(config.parse_token_delivery("Cookie"), null);
	assert.equal(config.parse_token_delivery("header"), null);
	assert.equal(config.parse_token_delivery(""), null);
	assert.equal(config.parse_token_delivery(true), null);
	assert.equal(config.parse_token_delivery(undefined), null);
});

// The page's own origin is https://app.example (browser_stub.mjs)
test("the API of the same origin uses the cookie, whatever config.json says (and a declaration there is warned about)", () => {
	const warned = [];
	const warn = console.warn;
	console.warn = (message) => warned.push(message);
	try {
		for (const declared of [undefined, "cookie", "body"]) {
			config.set_api_url("/api/v3", declared);
			assert.equal(config.remote, false);
			assert.equal(config.delivery, "cookie");
		}
	} finally { console.warn = warn; }
	assert.equal(warned.length, 2);   // the two declarations, not the missing one
});
test("another origin keeps the token, unless config.json declares the cookie", () => {
	config.set_api_url("https://api.example/api/v3");
	assert.equal(config.delivery, "body");
	config.set_api_url("https://api.example/api/v3", "body");
	assert.equal(config.delivery, "body");
	config.set_api_url("https://api.example/api/v3", "cookie");
	assert.equal(config.delivery, "cookie");
	assert.equal(config.remote, true);
});
test("an invalid tokenDelivery is ignored, with a warning, as an invalid apiUrl is", () => {
	const warned = [];
	const warn = console.warn;
	console.warn = (message) => warned.push(message);
	try {
		config.set_api_url("https://api.example/api/v3", "header");
		assert.equal(config.delivery, "body");
		config.set_api_url("https://api.example/api/v3", 5);
		assert.equal(config.delivery, "body");
		config.set_api_url("https://api.example/api/v3", null);   // not declared: no warning
	} finally { console.warn = warn; }
	assert.equal(warned.length, 2);
});
test("a sign-in on a public device always asks for the token in the answer", () => {
	config.set_api_url("/api/v3");
	assert.equal(config.token_delivery(false), "cookie");
	assert.equal(config.token_delivery(true), "body");
	config.set_api_url("https://api.example/api/v3", "cookie");
	assert.equal(config.token_delivery(false), "cookie");
	assert.equal(config.token_delivery(true), "body");
});

// what a call of the API carries: no credentials with a Bearer token, the cookie otherwise (with credentials on another origin)
async function sent_by_fetch() {
	const calls = [];
	const real = globalThis.fetch;
	globalThis.fetch = async (url, options) => { calls.push(options); return {}; };
	try { await config.fetch("/api/v3/account"); } finally { globalThis.fetch = real; }
	return calls[0];
}
test("same origin: the cookie goes along, no header", async () => {
	config.set_api_url("/api/v3");
	config.set_token("kept");
	const call = await sent_by_fetch();
	assert.equal(call.credentials, "same-origin");
	assert.equal(call.headers.Authorization, undefined);
});
test("another origin with the cookie: credentials are included, no header", async () => {
	config.set_api_url("https://api.example/api/v3", "cookie");
	config.set_token("kept");
	const call = await sent_by_fetch();
	assert.equal(call.credentials, "include");
	assert.equal(call.headers.Authorization, undefined);
});
test("another origin with the token: a Bearer header, no credentials", async () => {
	config.set_api_url("https://api.example/api/v3");
	config.set_token("kept");
	const call = await sent_by_fetch();
	assert.equal(call.credentials, "omit");
	assert.equal(call.headers.Authorization, "Bearer kept");
});
test("a public device sends its token as a header whatever the API's way, and no credentials", async () => {
	const { device } = await import("/js/core/device.js");
	device.begin_public();
	try {
		for (const [url, declared] of [["/api/v3", undefined], ["https://api.example/api/v3", "cookie"], ["https://api.example/api/v3", "body"]]) {
			config.set_api_url(url, declared);
			config.set_token("kept");
			const call = await sent_by_fetch();
			assert.equal(call.credentials, "omit", url + " " + declared);
			assert.equal(call.headers.Authorization, "Bearer kept", url + " " + declared);
		}
	} finally { device.clear(); }
});
