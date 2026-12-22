import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

it("returns the CourtFlow API status", async () => {
	const response = await exports.default.fetch("https://example.com/");

	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		service: "courtflow-api",
		status: "running",
	});
});