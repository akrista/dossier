import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AiProvider, KeyPreference, UserRole } from "@/generated/prisma/enums";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/admin" }));
vi.mock("./actions", () => ({
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  resetUserCredentials: vi.fn(),
  saveGlobalKeySettings: vi.fn(),
  setUserApiKeys: vi.fn(),
  updateUserAccess: vi.fn(),
}));

import { AdminScreen } from "./admin-screen";

describe("AdminScreen", () => {
  it("renders user list, invite form, and global key settings without exposing secret keys", () => {
    render(
      <AdminScreen
        currentUserId="admin-1"
        initialUsers={[
          {
            id: "admin-1",
            email: "admin@example.com",
            name: "Admin User",
            role: UserRole.ADMIN,
            allowGlobalKeys: true,
            keyPreference: null,
            disabled: false,
            hasPassword: true,
            invitePending: false,
            aiProvider: AiProvider.OPENAI,
            aiKeyState: "set",
            jsearchKeyState: "none",
            adzunaAppId: "",
            adzunaKeyState: "none",
            lastSignInAt: "2026-10-31T10:00:00.000Z",
            applicationCount: 7,
            createdAt: "2026-10-30T00:00:00.000Z",
          },
          {
            id: "user-1",
            email: "member@example.com",
            name: "Member User",
            role: UserRole.USER,
            allowGlobalKeys: false,
            keyPreference: KeyPreference.USER_FIRST,
            disabled: false,
            hasPassword: false,
            invitePending: true,
            aiProvider: null,
            aiKeyState: "none",
            jsearchKeyState: "set",
            adzunaAppId: "",
            adzunaKeyState: "none",
            lastSignInAt: null,
            applicationCount: 0,
            createdAt: "2026-10-31T00:00:00.000Z",
          },
        ]}
        initialGlobal={{
          keyPreference: KeyPreference.USER_FIRST,
          ai: {
            provider: AiProvider.ANTHROPIC,
            baseUrl: "https://api.anthropic.com",
            model: "claude-sonnet-5",
            keyState: "set",
          },
          jobSearch: {
            source: "JSEARCH",
            jsearch: { host: "openwebninja", keyState: "set" },
            adzuna: { appId: "", keyState: "none" },
            arbeitsagentur: { offered: true, acceptedAt: null },
            freehire: { host: "freehire.me" },
          },
          scoring: {
            scorer: "JEV",
            keys: { JEV: "set", DECISIONS: "none", OPENROUTER: "none" },
            openrouterModel: "openai/gpt-6-luna",
          },
        }}
      />,
    );

    expect(screen.getByRole("heading", { name: "Administration" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Invite or create user" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Users (2)" })).toBeInTheDocument();
    expect(screen.getByText("Admin User")).toBeInTheDocument();
    expect(screen.getByText("Member User")).toBeInTheDocument();
    expect(screen.getByText("Invite pending")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText("Never")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revoke invite" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear global AI key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear global JSearch key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear global TypeSafe key" })).toBeInTheDocument();
    expect(screen.getByLabelText("Global scoring model")).toHaveValue("JEV");
    expect(screen.getByRole("heading", { name: "Global keys & failover policy" })).toBeInTheDocument();

    // Unified per-user Key policy selects (no separate Allow global keys toggle or Inherit option)
    expect(screen.queryByText("Allow global keys")).not.toBeInTheDocument();
    expect(screen.queryByText(/Inherit global default/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Default key priority policy")).not.toBeInTheDocument();

    const keyPolicySelects = screen.getAllByLabelText("Key policy") as HTMLSelectElement[];
    // 1 in Create user form + 2 on user cards
    expect(keyPolicySelects).toHaveLength(3);
    expect(keyPolicySelects[0].value).toBe("BYOK_ONLY");
    // admin-1 has allowGlobalKeys: true, keyPreference: null -> defaults to USER_FIRST
    expect(keyPolicySelects[1].value).toBe("USER_FIRST");
    // user-1 has allowGlobalKeys: false -> BYOK_ONLY
    expect(keyPolicySelects[2].value).toBe("BYOK_ONLY");
  });
});
