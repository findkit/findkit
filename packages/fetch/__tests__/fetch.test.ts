import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { rest } from "msw";
import { sign } from "jsonwebtoken";

import fetch from "node-fetch";

import { setupServer } from "msw/node";
import {
	createFindkitFetcher,
	createSearchEndpoint,
	FindkitSearchResponse,
	FindkitErrorResponse,
} from "../src/index";

/**
 * The token content does not matter in these tests since @findkit/fetch does
 * not parse its content
 */
function createJwtToken() {
	return sign({ foo: "bar" }, "secret");
}

Object.assign(global, { fetch });

const server = setupServer();

beforeEach(async () => {
	server.listen();
});

afterEach(async () => {
	server.close();
	server.resetHandlers();
});

describe("fetch", () => {
	test("empty fetch", async () => {
		const { fetch: findkitFetch } = createFindkitFetcher({
			searchEndpoint: "https://test.invalid/multi-search2",
		});

		server.use(
			rest.post("https://test.invalid/multi-search2", (req, res, ctx) => {
				const resData: FindkitSearchResponse = {
					groups: [],
					duration: 123,
				};
				return res(ctx.json(resData));
			}),
		);

		const res = await findkitFetch({
			terms: "",
			groups: [],
		});

		expect(res).toEqual({ duration: 123, groups: [] });
	});

	test("can use publicToken to generate the endpoint", async () => {
		const spy = vi.fn();

		const { fetch: findkitFetch } = createFindkitFetcher({
			publicToken: "thetoken",
		});

		server.use(
			rest.post(
				"https://search.findkit.com/c/thetoken/search",
				(req, res, ctx) => {
					spy(req.url.toString());
					const resData: FindkitSearchResponse = {
						groups: [],
						duration: 123,
					};
					return res(ctx.json(resData));
				},
			),
		);

		const res = await findkitFetch({
			terms: "",
			groups: [],
		});

		expect(res).toEqual({ duration: 123, groups: [] });
		expect(spy).toHaveBeenCalledWith(
			"https://search.findkit.com/c/thetoken/search?p=thetoken",
		);
	});

	test("when no groups are defined add a default that searches everything", async () => {
		const { fetch: findkitFetch } = createFindkitFetcher({
			searchEndpoint: "https://test.invalid/multi-search2",
		});

		server.use(
			rest.post("https://test.invalid/multi-search2", async (req, res, ctx) => {
				const requestBody = await req.json();
				expect(requestBody).toEqual({ q: "test", groups: [{ tagQuery: [] }] });

				const resData: FindkitSearchResponse = {
					groups: [],
					duration: 123,
				};
				return res(ctx.json(resData));
			}),
		);
		const res = await findkitFetch({
			terms: "test",
		});

		expect(res).toEqual({ duration: 123, groups: [] });
	});

	describe("jwt", () => {
		test("calls getJwtToken() and passes the token in the p query string", async () => {
			const spy = vi.fn();

			server.use(
				rest.post("https://test.invalid/multi-search2", (req, res, ctx) => {
					spy(req.url.searchParams.get("p"));

					const resData: FindkitSearchResponse = {
						groups: [],
						duration: 123,
					};
					return res(ctx.json(resData));
				}),
			);

			const { fetch: findkitFetch } = createFindkitFetcher({
				searchEndpoint: "https://test.invalid/multi-search2",
				async getJwtToken() {
					return { jwt };
				},
			});

			const jwt = createJwtToken();

			const res = await findkitFetch({
				terms: "",
				groups: [],
			});

			expect(spy).toHaveBeenCalledTimes(1);
			expect(spy).toHaveBeenCalledWith("jwt:" + jwt);
			expect(res).toEqual({ duration: 123, groups: [] });
		});

		test("calls getJwtToken() only once for multiple fetches", async () => {
			const spy = vi.fn();

			server.use(
				rest.post("https://test.invalid/multi-search2", (req, res, ctx) => {
					const resData: FindkitSearchResponse = {
						groups: [],
						duration: 123,
					};
					return res(ctx.json(resData));
				}),
			);

			const fetcher = createFindkitFetcher({
				searchEndpoint: "https://test.invalid/multi-search2",
				async getJwtToken() {
					spy();
					return { jwt };
				},
			});

			const jwt = createJwtToken();

			for await (const i of Array(5).keys()) {
				await fetcher.fetch({
					terms: i.toString(),
					groups: [],
				});
			}

			expect(spy).toHaveBeenCalledTimes(1);
		});

		test("calls getJwtToken() again when server responds with expired error", async () => {
			let expired = false;

			server.use(
				rest.post("https://test.invalid/multi-search2", (req, res, ctx) => {
					if (expired) {
						expired = false;
						const data: FindkitErrorResponse = {
							code: "jwt-expired",
						};
						return res(ctx.status(403), ctx.json(data));
					}

					const resData: FindkitSearchResponse = {
						groups: [],
						duration: 123,
					};
					return res(ctx.json(resData));
				}),
			);

			const spy = vi.fn();

			const fetcher = createFindkitFetcher({
				searchEndpoint: "https://test.invalid/multi-search2",
				async getJwtToken() {
					spy();
					const jwt = createJwtToken();
					return { jwt };
				},
			});

			await fetcher.fetch({
				terms: "",
				groups: [],
			});

			expired = true;

			await fetcher.fetch({
				terms: "",
				groups: [],
			});

			expect(spy).toBeCalledTimes(2);
		});
	});
});

describe("createSearchEndpoint", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test("uses the default search host", () => {
		expect(createSearchEndpoint("ptoken")).toBe(
			"https://search.findkit.com/c/ptoken/search?p=ptoken",
		);
	});

	test("does not set the default region explicitly", () => {
		expect(createSearchEndpoint("ptoken:eu-north-1")).toBe(
			"https://search.findkit.com/c/ptoken:eu-north-1/search?p=ptoken:eu-north-1",
		);
	});

	test("uses the region of the public token", () => {
		expect(createSearchEndpoint("ptoken:us-east-1")).toBe(
			"https://search-us-east-1.findkit.com/c/ptoken:us-east-1/search?p=ptoken:us-east-1",
		);
	});

	test("accepts a token with an empty region", () => {
		expect(createSearchEndpoint("ptoken:")).toBe(
			"https://search.findkit.com/c/ptoken:/search?p=ptoken:",
		);
	});

	test.each([
		// region
		"ptoken:other.invalid/",
		"ptoken:other.invalid",
		"ptoken:x@127.0.0.1/",
		"ptoken:a/b",
		"ptoken:a?b",
		"ptoken:a#b",
		"ptoken:a\\b",
		"ptoken:a b",
		"ptoken:a%2Fb",
		"ptoken:US-EAST-1",
		"ptoken:us-east-1\n",
		"ptoken:us-east-1:extra",
		"ptoken:us-east-1:@other.invalid/",
		// project id
		"",
		":us-east-1",
		".",
		"..",
		"../../x",
		"..\\..\\x",
		"%2e%2e/%2e%2e/x",
		"ptoken/../x",
		"ptoken?p=other&x=",
		"ptoken&warmup",
		"ptoken#",
		"ptoken=x",
		"ptoken@other.invalid",
		"p token",
		" ptoken",
		"ptoken\t",
		"ptoken.x",
		"ptökén",
	])("rejects the public token %j", (publicToken) => {
		expect(() => createSearchEndpoint(publicToken)).toThrow(
			"[findkit] Invalid public token",
		);
	});

	test.each([
		["ptoken"],
		{ toString: () => "ptoken", split: () => ["x", "other.invalid/"] },
		123,
		null,
		undefined,
	])("rejects the non-string public token %j", (publicToken) => {
		expect(() => createSearchEndpoint(publicToken as any)).toThrow(
			"[findkit] Invalid public token",
		);
	});

	test.each(["ptoken", "pP9OymWOd", "p4324", "p_a-b", "p1:xx-east-1"])(
		"accepts the public token %j",
		(publicToken) => {
			expect(() => createSearchEndpoint(publicToken)).not.toThrow();
		},
	);

	test("rejects an invalid public token when creating a fetcher", () => {
		expect(() =>
			createFindkitFetcher({ publicToken: "ptoken:other.invalid/" }),
		).toThrow("[findkit] Invalid public token");
	});

	test("does not check the token when a search endpoint is given", () => {
		expect(() =>
			createFindkitFetcher({
				publicToken: "ptoken:other.invalid/",
				searchEndpoint: "https://test.invalid/search",
			}),
		).not.toThrow();
	});

	test("is built only from the public token", () => {
		vi.stubGlobal("location", {
			hash: "#__findkit_subdomain=other.invalid/x&__findkit_version=z",
			search: "?__findkit_subdomain=other.invalid/x&__findkit_version=z",
		});

		expect(createSearchEndpoint("ptoken")).toBe(
			"https://search.findkit.com/c/ptoken/search?p=ptoken",
		);
	});
});
