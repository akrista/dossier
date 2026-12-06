import { describe, expect, it, vi } from "vitest";

import { runWithUserId, withStrictTenantMode } from "@/lib/auth/user-context";

import { decodePrintToken, PRINT_TOKEN_LIFETIME_SECONDS, signPrintToken, verifyPrintToken } from "./print-token";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));

describe("print tokens", () => {
  it("open the page they were made for", async () => {
    const token = await signPrintToken("/print/base");
    expect(await verifyPrintToken(token, "/print/base")).toBe(true);
  });

  it("don't open any other page", async () => {
    const token = await signPrintToken("/print/base");
    expect(await verifyPrintToken(token, "/print/resume/1")).toBe(false);
    expect(await verifyPrintToken(token, "/print/base/")).toBe(false);
  });

  it("expire after a minute", async () => {
    const token = await signPrintToken("/print/base");
    const later = new Date(Date.now() + (PRINT_TOKEN_LIFETIME_SECONDS + 1) * 1000);
    expect(await verifyPrintToken(token, "/print/base", { now: later })).toBe(false);
  });

  it("need the server's secret", async () => {
    const forged = await signPrintToken("/print/base", "b".repeat(32));
    expect(await verifyPrintToken(forged, "/print/base")).toBe(false);
    expect(await verifyPrintToken("garbage", "/print/base")).toBe(false);
    expect(await verifyPrintToken(null, "/print/base")).toBe(false);
  });

  it("embeds uid and enforces userId presence in strict mode", async () => {
    await withStrictTenantMode(async () => {
      await expect(signPrintToken("/print/base")).rejects.toThrow(/without an authenticated userId/);
      const token = await runWithUserId("alice", () => signPrintToken("/print/base"));
      await expect(decodePrintToken(token, "/print/base")).resolves.toEqual({ userId: "alice" });
    });
  });
});
