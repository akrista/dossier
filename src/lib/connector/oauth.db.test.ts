import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { checkAuthorizeRequest } from "@/app/oauth/authorize/request";
import { POST as registerRoute } from "@/app/api/oauth/register/route";
import { UserRole } from "@/generated/prisma/enums";
import { runWithUserId, withStrictTenantMode } from "@/lib/auth/user-context";
import {
  anyUserConnectorEnabled,
  challengeOf,
  connectorSince,
  exchangeCode,
  issueCode,
  refresh,
  verifyAccessToken,
} from "@/lib/connector/oauth";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32), DOSSIER_PASSWORD: "root-password" } }));
const prisma = () => db.client!;

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("Multi-user MCP OAuth discovery, per-user redirect validation, and uid-bound tokens", () => {
  it("allows non-admin MCP OAuth flow while admin's connector is off and isolates redirects and tokens per user", async () => {
    await prisma().user.createMany({
      data: [
        { id: "u-admin", email: "admin", passwordHash: "hash-admin", role: UserRole.ADMIN, allowGlobalKeys: true },
        { id: "u-carlos", email: "carlos@example.com", passwordHash: "hash-carlos", role: UserRole.USER, allowGlobalKeys: false },
      ],
    });

    await withStrictTenantMode(async () => {
      // Initially no user has enabled the connector -> discovery is off (404).
      expect(await anyUserConnectorEnabled()).toBe(false);
      expect(await connectorSince()).toBeNull();

      // Carlos enables his connector and adds a custom redirect URI; Admin leaves theirs off.
      await runWithUserId("u-carlos", () =>
        saveSettings({
          connectorEnabledAt: "2026-12-04T00:00:00.000Z",
          connectorRedirects: ["https://mcp.carlos.example/callback"],
        }),
      );

      // Unauthenticated discovery and registration now succeed for Carlos's redirect!
      expect(await anyUserConnectorEnabled()).toBe(true);
      const regRes = await registerRoute(
        new Request("https://dossier.example/api/oauth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: "Carlos MCP Client",
            redirect_uris: ["https://mcp.carlos.example/callback"],
          }),
        }),
      );
      expect(regRes.status).toBe(201);
      const { client_id: clientId } = (await regRes.json()) as { client_id: string };

      const verifier = "v".repeat(48);
      const challenge = challengeOf(verifier);
      const authParams = {
        client_id: clientId,
        redirect_uri: "https://mcp.carlos.example/callback",
        response_type: "code",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "xyz",
        resource: "https://dossier.example/api/mcp",
      };

      // Admin has connector off -> rejected at /oauth/authorize.
      const adminOff = await runWithUserId("u-admin", () => checkAuthorizeRequest(authParams));
      expect("error" in adminOff && adminOff.error).toContain("off");

      // Even if Admin turns their own connector on, Admin hasn't added Carlos's custom redirect URI -> rejected!
      await runWithUserId("u-admin", () =>
        saveSettings({ connectorEnabledAt: "2026-12-04T00:01:00.000Z", connectorRedirects: [] }),
      );
      const adminWrongUri = await runWithUserId("u-admin", () => checkAuthorizeRequest(authParams));
      expect("error" in adminWrongUri && adminWrongUri.error).toContain("doesn't know");

      // Carlos authorizes his own request, gets a uid-bound code, exchanges it unauthenticated, and verifies token context.
      const carlosChecked = await runWithUserId("u-carlos", () => checkAuthorizeRequest(authParams));
      expect("error" in carlosChecked).toBe(false);
      if ("error" in carlosChecked) throw new Error(carlosChecked.error);

      const code = await runWithUserId("u-carlos", () => issueCode(carlosChecked));
      const pair = await exchangeCode({
        code,
        clientId,
        redirectUri: "https://mcp.carlos.example/callback",
        verifier,
      });

      const verified = await verifyAccessToken(pair.access_token);
      expect(verified).toMatchObject({
        clientId,
        userId: "u-carlos",
        context: {
          userId: "u-carlos",
          role: UserRole.USER,
          allowGlobalKeys: false,
        },
      });

      const refreshed = await refresh({ refreshToken: pair.refresh_token, clientId });
      expect((await verifyAccessToken(refreshed.access_token))?.userId).toBe("u-carlos");

      // Issuing a code without a bound userId fails closed in strict mode.
      await expect(issueCode(carlosChecked)).rejects.toThrow("The MCP connector is off.");

      // Incrementing sessionVersion (Force sign-out) immediately revokes MCP access and refresh tokens even while password and account stay active.
      await prisma().user.update({ where: { id: "u-carlos" }, data: { sessionVersion: { increment: 1 } } });
      expect(await verifyAccessToken(refreshed.access_token)).toBeNull();
      await expect(refresh({ refreshToken: refreshed.refresh_token, clientId })).rejects.toThrow("invalid or has expired");

      // Re-authorizing at the new sessionVersion issues valid tokens again until disabled.
      const codeAfterRevoke = await runWithUserId("u-carlos", () => issueCode(carlosChecked));
      const pairAfterRevoke = await exchangeCode({
        code: codeAfterRevoke,
        clientId,
        redirectUri: "https://mcp.carlos.example/callback",
        verifier,
      });
      expect((await verifyAccessToken(pairAfterRevoke.access_token))?.userId).toBe("u-carlos");

      // Disabling Carlos immediately revokes his access and refresh tokens without affecting Admin.
      await prisma().user.update({ where: { id: "u-carlos" }, data: { disabledAt: new Date() } });
      expect(await verifyAccessToken(pairAfterRevoke.access_token)).toBeNull();
      await expect(refresh({ refreshToken: pairAfterRevoke.refresh_token, clientId })).rejects.toThrow("invalid or has expired");
    });
  });
});
