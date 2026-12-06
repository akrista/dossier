import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { KeyPreference } from "@/generated/prisma/enums";
import type { UserQuotaOverview } from "@/lib/quotas/types";
import { quotaPolicySchema } from "@/lib/settings";

import { SettingsQuotaStrip } from "./quota-strip";

const saveByokQuotasMock = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true as const, data: { byokQuotas: quotaPolicySchema.parse({}) } })),
);

vi.mock("./actions", () => ({
  saveByokQuotas: saveByokQuotasMock,
}));

const sampleOverview: UserQuotaOverview = {
  allowGlobalKeys: true,
  keyPreference: KeyPreference.GLOBAL_FIRST,
  resetsDailyAt: "2026-12-07T00:00:00.000Z",
  resetsMonthlyAt: "2027-01-01T00:00:00.000Z",
  byokCaps: quotaPolicySchema.parse({}),
  byok: {
    ai: { usedDaily: 4_000, usedMonthly: 20_000, dailyCap: null, monthlyCap: 250_000, openrouter: null },
    scoring: { scorer: "OPENROUTER", usedDaily: 3, usedMonthly: 12, dailyCap: 40, monthlyCap: null, openrouter: { remaining: 9.25, limit: 15, unit: "credits", resetsAt: null } },
    portals: {
      usedDaily: 1,
      usedMonthly: 9,
      dailyCap: null,
      monthlyCap: null,
      items: [
        {
          id: "JSEARCH",
          name: "JSearch",
          usedDaily: 1,
          usedMonthly: 9,
          dailyCap: null,
          monthlyCap: 200,
          snapshot: { remaining: 191, limit: 200, unit: "requests", resetsAt: null },
          agentUsed24h: 2,
          agentLimit24h: 3,
        },
      ],
    },
  },
  shared: {
    ai: { usedDaily: 15_000, usedMonthly: 80_000, dailyCap: 50_000, monthlyCap: 500_000 },
    scoring: { usedDaily: 2, usedMonthly: 10, dailyCap: 25, monthlyCap: null },
    portals: { usedDaily: 3, usedMonthly: 14, dailyCap: 10, monthlyCap: 100 },
    globalPool: { overall: "exhausted", ai: "exhausted", scoring: "available", portals: "available" },
  },
};

beforeEach(() => {
  saveByokQuotasMock.mockClear();
});

describe("SettingsQuotaStrip", () => {
  it("shows AI quota availability, binary Exhausted badge, and saves BYOK AI token caps", async () => {
    const user = userEvent.setup();
    render(<SettingsQuotaStrip section="ai" overview={sampleOverview} />);

    expect(screen.getByText("Global pool: Exhausted")).toBeInTheDocument();
    expect(screen.getByText(/Priority: Shared global key first/)).toBeInTheDocument();
    expect(screen.getByText(/15,000 \/ 50,000 today/)).toBeInTheDocument();

    const dailyInput = screen.getByLabelText("Daily BYOK AI token cap");
    await user.clear(dailyInput);
    await user.type(dailyInput, "75000");
    await user.click(screen.getByRole("button", { name: "Save plan caps" }));

    expect(saveByokQuotasMock).toHaveBeenCalledWith({
      aiDailyTokens: 75_000,
      aiMonthlyTokens: 250_000,
    });
  });

  it("shows OpenRouter scoring credits and per-portal 24h Agent slots + BYOK caps", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SettingsQuotaStrip section="scoring" overview={sampleOverview} />);

    expect(screen.getByText("Global pool: Available")).toBeInTheDocument();
    expect(screen.getByText("OpenRouter credits: 9.25 / 15.00 remaining")).toBeInTheDocument();

    rerender(<SettingsQuotaStrip section="jobs" overview={sampleOverview} />);
    expect(screen.getByText(/Agent 24h slots: 1\/3 left/)).toBeInTheDocument();

    const jsearchCapInput = screen.getByLabelText("JSearch monthly BYOK cap");
    await user.clear(jsearchCapInput);
    await user.type(jsearchCapInput, "500");
    await user.click(screen.getByRole("button", { name: "Save plan caps" }));

    expect(saveByokQuotasMock).toHaveBeenCalledWith({
      portalDailySearches: null,
      portalMonthlySearches: null,
      portals: { JSEARCH: { dailySearches: null, monthlySearches: 500 } },
    });
  });
});
