/* moncycle.app
**
** Copyright (C) 2021-2026 Tech 4 Fertility, aka. T4F (https://tech4fertility.org)
** SPDX-License-Identifier: AGPL-3.0-or-later
**
** This program is free software: you can redistribute it and/or modify it under
** the terms of the GNU Affero General Public License as published by the Free
** Software Foundation, either version 3 of the License, or (at your option) any
** later version. It is distributed WITHOUT ANY WARRANTY; see the licence for details.
**
** https://www.moncycle.app
** https://github.com/moncycle-app/backend-api-web-app
*/

/* Where the API is, and how a session reaches it. config.json (next to index.html, optional: without it the API is api/v3 of the same site) holds
** apiUrl: the base URL of the contract, one of the `servers` of the OpenAPI file ("api/v3", relative to the page, for the API of the same site,
** "https://tableau.moncycle.app/api/v3" for another one), and, only for another one, tokenDelivery. Every call of the web app is built with
** api_url("/token"), api_url("/day/2026-03-10")...: the paths of the contract.
**
** A page's own code waits for the file: `await moncycle_config.ready` at the top of the page's module (main.js does, before the router starts).
**
** Two questions, kept apart. Where is the API: another origin than the page's ("remote") or not. How does the token travel: as the API's
** HttpOnly cookie ("cookie": the script never sees the token, the calls carry credentials) or kept here and sent as `Authorization: Bearer`
** ("body": the sign-in answer holds the token). The API of the same origin always uses the cookie. A remote one uses Bearer, unless config.json
** declares tokenDelivery "cookie" (the operator then allows credentials from this origin, and the cookie must be one the browser sends: SameSite).
** The page cannot tell whether the two origins are one site (the browser has no public-suffix list for it), so it never guesses. A public device
** (device.js) always uses Bearer: no cookie is left in a browser that is not the person's.
*/
import { device } from "./device.js";

export const moncycle_config = {
	default_api_url : "api/v3",
	token_key : "auth_token",
	api_base : "api/v3",
	remote : false,
	delivery : "cookie",   // "cookie" or "body" (the API of this origin: cookie; another one: config.json's tokenDelivery, else body)
	ready : null,

	// the base URL checked: https or http link, or a path (relative to the page or not), ending in a version of the contract (/v3); else null
	parse_api_url : function (value) {
		if (typeof value !== "string") return null;
		let base = value.trim().replace(/\/+$/, "");
		if (!/^(https?:\/\/[^\/?#]+)?[^?#:]*\/v\d+$/.test(base)) return null;
		return base;
	},
	// "cookie" or "body" (the words of `tokenDelivery` in POST /token); anything else null
	parse_token_delivery : function (value) {
		if (typeof value !== "string") return null;
		let delivery = value.trim();
		return delivery === "cookie" || delivery === "body" ? delivery : null;
	},
	api_url : function (path) {
		return moncycle_config.api_base + path;
	},
	// `token_delivery`: tokenDelivery of config.json, when it holds one. It only means something for another origin.
	set_api_url : function (value, token_delivery) {
		let base = moncycle_config.parse_api_url(value);
		if (base === null) {
			console.warn("config.json: apiUrl is missing or not a link ending in /vN, using " + moncycle_config.default_api_url);
			base = moncycle_config.default_api_url;
		}
		moncycle_config.api_base = base;
		moncycle_config.remote = new URL(base, window.location.href).origin !== window.location.origin;

		const declared = token_delivery == null ? null : moncycle_config.parse_token_delivery(token_delivery);
		if (token_delivery != null && declared === null) console.warn('config.json: tokenDelivery must be "cookie" or "body", ignored');
		if (declared !== null && !moncycle_config.remote) console.warn("config.json: tokenDelivery is ignored, the API of this origin always uses the cookie");
		moncycle_config.delivery = moncycle_config.remote ? declared || "body" : "cookie";
	},
	// the call is for the API (and not for some other server)
	is_api_call : function (url) {
		return new URL(url, window.location.href).href.startsWith(new URL(moncycle_config.api_base, window.location.href).href + "/");
	},

	// the token of a remote API, in localStorage but outside the copy (data_*): an update of the app drops the copy, not the session
	token : function () {
		try { return device.keep.getItem(moncycle_config.token_key); } catch (e) { return null; }
	},
	set_token : function (token) {
		try { device.keep.setItem(moncycle_config.token_key, token); } catch (e) { console.error(e); }
	},
	// How a sign-in asks for its token (`tokenDelivery` of POST /token): a public device keeps the token itself, any other follows the API
	token_delivery : function (public_device) {
		return public_device ? "body" : moncycle_config.delivery;
	},
	// the token travels as a header (it is kept here), not as a cookie
	bearer : function () { return moncycle_config.token_delivery(device.is_public()) === "body"; },
	// the headers a call of the API carries
	headers : function () {
		let token = moncycle_config.bearer() ? moncycle_config.token() : null;
		return token ? {"Authorization" : "Bearer " + token} : {};
	},
	// fetch() for the API: no credentials with a Bearer token; the cookie goes along on the same origin, and on another one only with the cookie delivery
	fetch : function (url, options) {
		return fetch(url, Object.assign({}, options, {
			credentials : moncycle_config.bearer() ? "omit" : (moncycle_config.remote ? "include" : "same-origin"),
			headers : Object.assign({}, (options || {}).headers, moncycle_config.headers()),
		}));
	},

	// the pages name the API as "api/v3/..." in the action of a form and the link of a download (what a browser without script would
	// use): they are pointed at the configured API once, so that the script reads the right address from the form
	point_pages : function (root = document) {
		root.querySelectorAll('form[action^="api/v"], a[href^="api/v"]').forEach(function (element) {
			let name = element.tagName === "FORM" ? "action" : "href";
			element.setAttribute(name, moncycle_config.api_url(element.getAttribute(name).replace(/^api\/v\d+/, "")));
		});
	},

	load : function () {
		return fetch("config.json", {cache : "no-store", credentials : "omit"})
			.then(function (response) { return response.ok ? response.json() : Promise.reject(new Error("HTTP " + response.status)); })
			.then(function (config) { moncycle_config.set_api_url((config || {}).apiUrl, (config || {}).tokenDelivery); })
			.catch(function (e) {
				console.warn("config.json not read (" + e.message + "), using " + moncycle_config.default_api_url);
				moncycle_config.set_api_url(moncycle_config.default_api_url);
			});
	},
};

if (globalThis.document && globalThis.location) moncycle_config.ready = moncycle_config.load();   // the tests have no page
