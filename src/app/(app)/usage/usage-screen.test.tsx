import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { KeyPreference } from "@/generated/prisma/enums";
import type { UserQuotaOverview } from "@/lib/quotas/types";
import { quotaPolicySchema } from "@/lib/settings";
import { usageFigures } from "@/lib/usage";

import { UsageScreen } from "./usage-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/usage" }));
vi.mock("../actions", () => ({ rememberDashboardPeriod: vi.fn() }));

const figures = usageFigures([
  { task: "tailor-resume", requests: 4, inputRequests: 4, input: 24_000, outputRequests: 4, output: 6_500 },
  { task: "score-posting-jev", requests: 12, inputRequests: 12, input: 30_000, outputRequests: 0, output: 0 },
  { task: "classify-reply", requests: 2, inputRequests: 0, input: 0, outputRequests: 0, output: 0 },
  { task: "draft-reply", requests: 3, inputRequests: 2, input: 1_800, outputRequests: 2, output: 400 },
]);

/** A row's cells after its task: requests, input, output, total. */
const cells = (task: string) =>
  within(screen.getByRole("rowheader", { name: new RegExp(`^${task}`) }).closest("tr")!)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);

describe("UsageScreen (#290)", () => {
  it("lists every task with its requests and tokens, most used first, and the sum", () => {
    render(<UsageScreen figures={figures} period="30d" countingSince={new Date("2026-11-01T09:00:00Z")} timeZone="UTC" />);
    expect(screen.getByRole("heading", { level: 1, name: "Usage" })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Tokens by task, last 30 days" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Last 30 days" })).toBeChecked();
    const tasks = screen.getAllByRole("rowheader").map((header) => header.querySelector("span")?.textContent ?? header.textContent);
    expect(tasks.slice(0, 2)).toEqual(["Writing resumes", "Scoring postings with Jev"]);
    expect(tasks).toHaveLength(21);
    expect(tasks.at(-1)).toBe("All tasks");
    expect(cells("Writing resumes")).toEqual(["4", "24,000", "6,500", "30,500"]);
    expect(cells("Connection checks")).toEqual(["0", "0", "0", "0"]);
    expect(cells("All tasks")).toEqual(["21", "55,8003 requests not reported", "6,90015 requests not reported", "62,700"]);
  });

  it("says Not reported for counts a server didn't send, and how many requests lacked one", () => {
    render(<UsageScreen figures={figures} period="30d" countingSince={new Date("2026-11-01T09:00:00Z")} timeZone="UTC" />);
    expect(cells("Reading replies")).toEqual(["2", "Not reported", "Not reported", "Not reported"]);
    expect(cells("Scoring postings with Jev")).toEqual(["12", "30,000", "Not reported", "30,000"]);
    expect(cells("Drafting answers")).toEqual(["3", "1,8001 request not reported", "4001 request not reported", "2,200"]);
    expect(screen.getByText(/Counting since Sun 1 Nov\. “Not reported” means the server didn't say/)).toBeInTheDocument();
  });

  it("says nothing's counted yet before the first request", () => {
    render(<UsageScreen figures={usageFigures([])} period="all" countingSince={null} />);
    expect(screen.getByText("Nothing counted yet. Every AI request counts from now on.")).toBeInTheDocument();
    expect(cells("All tasks")).toEqual(["0", "0", "0", "0"]);
  });

  it("renders personal BYOK quotas, live snapshots, personal shared allowance, binary global pool badge, and key-source filter without global pool numbers", () => {
    const overview: UserQuotaOverview = {
      allowGlobalKeys: true,
      keyPreference: KeyPreference.USER_FIRST,
      resetsDailyAt: "2026-12-07T00:00:00.000Z",
      resetsMonthlyAt: "2027-01-01T00:00:00.000Z",
      byokCaps: quotaPolicySchema.parse({ aiDailyTokens: 100_000 }),
      byok: {
        ai: {
          usedDaily: 12_500,
          usedMonthly: 45_000,
          dailyCap: 100_000,
          monthlyCap: null,
          openrouter: { remaining: 14.5, limit: 20, unit: "credits", resetsAt: null },
        },
        scoring: {
          scorer: "JEV",
          usedDaily: 4,
          usedMonthly: 18,
          dailyCap: 50,
          monthlyCap: null,
          openrouter: null,
        },
        portals: {
          usedDaily: 2,
          usedMonthly: 11,
          dailyCap: null,
          monthlyCap: 200,
          items: [
            {
              id: "JSEARCH",
              name: "JSearch",
              usedDaily: 2,
              usedMonthly: 11,
              dailyCap: null,
              monthlyCap: 200,
              snapshot: { remaining: 189, limit: 200, unit: "requests", resetsAt: "2026-12-07T00:00:00.000Z" },
              agentUsed24h: 1,
              agentLimit24h: 3,
            },
          ],
        },
      },
      shared: {
        ai: { usedDaily: 8_000, usedMonthly: 20_000, dailyCap: 25_000, monthlyCap: 500_000 },
        scoring: { usedDaily: 1, usedMonthly: 5, dailyCap: 20, monthlyCap: null },
        portals: { usedDaily: 1, usedMonthly: 4, dailyCap: 10, monthlyCap: 100 },
        globalPool: { overall: "available", ai: "available", scoring: "available", portals: "available" },
      },
    };

    const { container } = render(
      <UsageScreen
        figures={figures}
        period="30d"
        keyFilter="GLOBAL"
        quotaOverview={overview}
        countingSince={new Date("2026-11-01T09:00:00Z")}
        timeZone="UTC"
      />,
    );

    expect(screen.getByText("Personal keys (BYOK)")).toBeInTheDocument();
    expect(screen.getByText("12,500 / 100,000 today · 45,000 this month tokens")).toBeInTheDocument();
    expect(screen.getByText("OpenRouter credits: 14.50 / 20.00 remaining")).toBeInTheDocument();
    expect(screen.getByText(/2\/3 Agent 24h slots left/)).toBeInTheDocument();
    expect(screen.getByText(/Live remaining: 189 \/ 200 requests/)).toBeInTheDocument();

    expect(screen.getByText("Global pool: Available")).toBeInTheDocument();
    expect(screen.getByText("8,000 / 25,000 today · 20,000 / 500,000 this month tokens")).toBeInTheDocument();

    const filterNav = screen.getByRole("navigation", { name: "Filter by key source" });
    expect(within(filterNav).getByRole("link", { name: "Shared global key" })).toHaveAttribute("aria-current", "page");
    expect(within(filterNav).getByRole("link", { name: "Personal key" })).toHaveAttribute("href", "/usage?period=30d&source=user");
    expect(container.textContent).not.toContain("globalPoolQuotas");
  });
});
