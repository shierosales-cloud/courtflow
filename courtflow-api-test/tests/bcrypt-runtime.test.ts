import { describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";

describe("bcrypt compatibility in Cloudflare Workers", () => {
	it("verifies correct passwords and rejects incorrect passwords", async () => {
		const testPassword = "CourtFlow-Local-Test-Only-2026!";
		const hash = await bcrypt.hash(testPassword, 10);

		expect(await bcrypt.compare(testPassword, hash)).toBe(true);
		expect(await bcrypt.compare("Wrong-Test-Password", hash)).toBe(false);
	});
});