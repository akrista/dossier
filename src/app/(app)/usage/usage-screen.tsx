import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/cn";
import { DASHBOARD_PERIODS, type DashboardPeriod } from "@/lib/dashboard";
import { formatDay } from "@/lib/dates";
import type { GlobalPoolStatus, QuotaBucketView, QuotaSnapshotView, UserQuotaOverview } from "@/lib/quotas/types";
import type { TokenSum, UsageFigures, UsageTotals } from "@/lib/usage";
import type { UsageKeyFilter } from "@/lib/usage-data";

import { PeriodFilter, PeriodScoped } from "../period-filter";

const number = (value: number) => value.toLocaleString("en-US");
const head = "py-3 pr-5 text-label font-normal text-muted";

function PoolBadge({ status }: { status: GlobalPoolStatus }) {
  const label =
    status === "available"
      ? "Global pool: Available"
      : status === "exhausted"
        ? "Global pool: Exhausted"
        : "Global pool: Not configured";
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
        status === "available" && "border-success/30 bg-success/10 text-success",
        status === "exhausted" && "border-error/30 bg-error/10 text-error",
        status === "unconfigured" && "border-line bg-surface text-muted",
      )}
    >
      {label}
    </span>
  );
}

function formatQuotaLine(bucket: QuotaBucketView, unit: string): string {
  const dayText = bucket.dailyCap !== null ? `${number(bucket.usedDaily)} / ${number(bucket.dailyCap)} today` : `${number(bucket.usedDaily)} today`;
  const monthText = bucket.monthlyCap !== null ? `${number(bucket.usedMonthly)} / ${number(bucket.monthlyCap)} this month` : `${number(bucket.usedMonthly)} this month`;
  return `${dayText} · ${monthText} ${unit}`;
}

function formatSnap(snap: QuotaSnapshotView | null): string | null {
  if (!snap) return null;
  if (snap.unit === "credits") {
    if (snap.remaining !== null && snap.limit !== null) {
      return `OpenRouter credits: ${snap.remaining.toFixed(2)} / ${snap.limit.toFixed(2)} remaining`;
    }
    if (typeof snap.usage === "number") {
      return `OpenRouter usage: ${snap.usage.toFixed(2)} credits`;
    }
  }
  if (snap.remaining !== null) {
    return snap.limit !== null ? `Live remaining: ${number(snap.remaining)} / ${number(snap.limit)} ${snap.unit}` : `Live remaining: ${number(snap.remaining)} ${snap.unit}`;
  }
  return null;
}

/** The Usage screen (#290): the tokens each kind of AI request used, as the servers counted them. */
export function UsageScreen({
  figures,
  period,
  keyFilter = "all",
  quotaOverview,
  countingSince,
  timeZone,
}: {
  figures: UsageFigures;
  period: DashboardPeriod;
  keyFilter?: UsageKeyFilter;
  quotaOverview?: UserQuotaOverview;
  /** The first request counted, ever; null before there was one. */
  countingSince: Date | null;
  timeZone?: string;
}) {
  const within = DASHBOARD_PERIODS.find((entry) => entry.value === period)?.label.toLowerCase();
  const unreported = figures.total.input.unreported + figures.total.output.unreported > 0;
  const filterOptions: Array<{ value: UsageKeyFilter; param: string; label: string }> = [
    { value: "all", param: "all", label: "All keys" },
    { value: "USER", param: "user", label: "Personal key" },
    { value: "GLOBAL", param: "global", label: "Shared global key" },
  ];

  return (
    <>
      <PageHeader
        title="Usage"
        description="The tokens each kind of AI request used, as your AI provider and Jev counted them. Input is what Dossier sent, output what came back, thinking included."
      />
      <PeriodFilter period={period} path="/usage" remember={false}>
        <PeriodScoped className="flex max-w-[960px] flex-col gap-3 px-10 pb-[72px]">
          {quotaOverview && (
            <section aria-label="Available quotas" className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="flex flex-col gap-2 rounded-panel border border-line-card bg-card p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-field font-medium">Personal keys (BYOK)</h2>
                  <Link href="/settings?section=ai" className="text-xs text-muted underline underline-offset-2 hover:text-ink">
                    Edit caps
                  </Link>
                </div>
                <dl className="space-y-1.5 text-meta">
                  <div>
                    <dt className="font-medium text-ink">AI tokens</dt>
                    <dd className="text-muted">{formatQuotaLine(quotaOverview.byok.ai, "tokens")}</dd>
                    {formatSnap(quotaOverview.byok.ai.openrouter) && (
                      <dd className="text-xs text-ink">{formatSnap(quotaOverview.byok.ai.openrouter)}</dd>
                    )}
                  </div>
                  <div>
                    <dt className="font-medium text-ink">Dedicated scoring ({quotaOverview.byok.scoring.scorer})</dt>
                    <dd className="text-muted">{formatQuotaLine(quotaOverview.byok.scoring, "calls")}</dd>
                    {formatSnap(quotaOverview.byok.scoring.openrouter) && (
                      <dd className="text-xs text-ink">{formatSnap(quotaOverview.byok.scoring.openrouter)}</dd>
                    )}
                  </div>
                  <div>
                    <dt className="font-medium text-ink">Portal searches</dt>
                    <dd className="text-muted">{formatQuotaLine(quotaOverview.byok.portals, "searches")}</dd>
                    {quotaOverview.byok.portals.items.length > 0 && (
                      <dd className="mt-1 space-y-0.5 text-xs text-muted">
                        {quotaOverview.byok.portals.items.map((item) => (
                          <div key={item.id}>
                            <span className="font-medium text-ink">{item.name}:</span>{" "}
                            {Math.max(0, item.agentLimit24h - item.agentUsed24h)}/{item.agentLimit24h} Agent 24h slots left
                            {formatSnap(item.snapshot) ? ` · ${formatSnap(item.snapshot)}` : ""}
                          </div>
                        ))}
                      </dd>
                    )}
                  </div>
                </dl>
              </div>

              <div className="flex flex-col gap-2 rounded-panel border border-line-card bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-field font-medium">Shared global keys</h2>
                  {quotaOverview.shared ? (
                    <PoolBadge status={quotaOverview.shared.globalPool.overall} />
                  ) : (
                    <span className="text-xs text-muted">BYOK required</span>
                  )}
                </div>
                {quotaOverview.shared ? (
                  <dl className="space-y-1.5 text-meta">
                    <div>
                      <dt className="font-medium text-ink">Your AI token share</dt>
                      <dd className="text-muted">{formatQuotaLine(quotaOverview.shared.ai, "tokens")}</dd>
                    </div>
                    <div>
                      <dt className="font-medium text-ink">Your scoring share</dt>
                      <dd className="text-muted">{formatQuotaLine(quotaOverview.shared.scoring, "calls")}</dd>
                    </div>
                    <div>
                      <dt className="font-medium text-ink">Your portal search share</dt>
                      <dd className="text-muted">{formatQuotaLine(quotaOverview.shared.portals, "searches")}</dd>
                    </div>
                  </dl>
                ) : (
                  <p className="text-meta text-muted">
                    Shared global keys are disabled on your account. Configure your own keys in Settings.
                  </p>
                )}
              </div>
            </section>
          )}

          {quotaOverview && (
            <nav aria-label="Filter by key source" className="flex flex-wrap items-center gap-1.5">
              {filterOptions.map((opt) => {
                const active = keyFilter === opt.value;
                const href = `/usage?period=${period}${opt.param === "all" ? "" : `&source=${opt.param}`}`;
                return (
                  <Link
                    key={opt.value}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "rounded-control border px-3 py-1 text-xs font-medium transition-colors",
                      active ? "border-primary bg-primary/10 text-ink" : "border-line bg-card text-muted hover:text-ink",
                    )}
                  >
                    {opt.label}
                  </Link>
                );
              })}
            </nav>
          )}

          <div className="relative overflow-x-auto rounded-panel border border-line-card bg-card">
            <table className="w-full min-w-[640px] border-collapse text-left">
              <caption className="sr-only">Tokens by task, {within}</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className={cn(head, "pl-5")}>
                    Task
                  </th>
                  {["Requests", "Input", "Output", "Total"].map((label) => (
                    <th key={label} scope="col" className={cn(head, "w-[124px] text-right")}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {figures.rows.map((row) => (
                  <tr key={row.task} className="border-b border-line">
                    <th scope="row" className="py-3 pr-5 pl-5 text-left align-top font-normal">
                      <span className="block text-field font-medium">{row.label}</span>
                      <span className="block text-meta text-muted">{row.hint}</span>
                    </th>
                    <Figures totals={row} />
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" className="py-3 pr-5 pl-5 text-left align-top text-field font-medium">
                    All tasks
                  </th>
                  <Figures totals={figures.total} strong />
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="text-meta text-muted">
            {countingSince ? `Counting since ${formatDay(countingSince, timeZone)}.` : "Nothing counted yet. Every AI request counts from now on."}
            {unreported && " “Not reported” means the server didn't say how many tokens a request used."}
          </p>
        </PeriodScoped>
      </PeriodFilter>
    </>
  );
}

/** Requests, input, output and total, for a task or all of them. */
function Figures({ totals, strong }: { totals: UsageTotals; strong?: boolean }) {
  const cell = cn("py-3 pr-5 text-right align-top text-sm tabular-nums", totals.requests === 0 && "text-muted", strong && "font-medium");
  return (
    <>
      <td className={cell}>{number(totals.requests)}</td>
      <td className={cell}>
        <Tokens sum={totals.input} />
      </td>
      <td className={cell}>
        <Tokens sum={totals.output} />
      </td>
      <td className={cell}>{totals.total === null ? <NotReported /> : number(totals.total)}</td>
    </>
  );
}

function Tokens({ sum }: { sum: TokenSum }) {
  if (sum.tokens === null) return <NotReported />;
  return (
    <>
      {number(sum.tokens)}
      {sum.unreported > 0 && (
        <span className="block text-meta font-normal text-muted">
          {number(sum.unreported)} {sum.unreported === 1 ? "request" : "requests"} not reported
        </span>
      )}
    </>
  );
}

function NotReported() {
  return <span className="font-normal text-muted">Not reported</span>;
}
