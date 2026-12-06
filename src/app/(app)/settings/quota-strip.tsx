"use client";

import { useState } from "react";

import { useTrackSave } from "@/components/save-tracker";
import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import type { GlobalPoolStatus, QuotaBucketView, QuotaSnapshotView, UserQuotaOverview } from "@/lib/quotas/types";

import { saveByokQuotas } from "./actions";

const fmt = (n: number) => n.toLocaleString("en-US");

function parseOptionalCap(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "").trim();
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

export function GlobalPoolBadge({ status }: { status: GlobalPoolStatus }) {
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

function formatBucketSummary(bucket: QuotaBucketView, unitLabel: string): string {
  const dayPart =
    bucket.dailyCap !== null
      ? `${fmt(bucket.usedDaily)} / ${fmt(bucket.dailyCap)} today (${fmt(Math.max(0, bucket.dailyCap - bucket.usedDaily))} left)`
      : `${fmt(bucket.usedDaily)} today`;
  const monthPart =
    bucket.monthlyCap !== null
      ? `${fmt(bucket.usedMonthly)} / ${fmt(bucket.monthlyCap)} this month (${fmt(Math.max(0, bucket.monthlyCap - bucket.usedMonthly))} left)`
      : `${fmt(bucket.usedMonthly)} this month`;
  return `${dayPart} · ${monthPart} ${unitLabel}`;
}

function formatSnapshotSummary(snap: QuotaSnapshotView | null): string | null {
  if (!snap) return null;
  if (snap.unit === "credits") {
    if (snap.remaining !== null && snap.limit !== null) {
      return `OpenRouter credits: ${snap.remaining.toFixed(2)} / ${snap.limit.toFixed(2)} remaining`;
    }
    if (typeof snap.usage === "number") {
      return `OpenRouter usage: ${snap.usage.toFixed(2)} credits${snap.isFreeTier ? " (free tier)" : ""}`;
    }
  }
  if (snap.remaining !== null) {
    const base = snap.limit !== null ? `${fmt(snap.remaining)} / ${fmt(snap.limit)} ${snap.unit} remaining` : `${fmt(snap.remaining)} ${snap.unit} remaining`;
    return snap.resetsAt ? `Live upstream: ${base} (resets ${snap.resetsAt.slice(0, 16).replace("T", " ")} UTC)` : `Live upstream: ${base}`;
  }
  return null;
}

export function SettingsQuotaStrip({
  section,
  overview,
}: {
  section: "ai" | "scoring" | "jobs";
  overview: UserQuotaOverview;
}) {
  const track = useTrackSave();
  const [saving, setSaving] = useState(false);

  const [aiDaily, setAiDaily] = useState(overview.byok.ai.dailyCap !== null ? String(overview.byok.ai.dailyCap) : "");
  const [aiMonthly, setAiMonthly] = useState(overview.byok.ai.monthlyCap !== null ? String(overview.byok.ai.monthlyCap) : "");
  const [scoreDaily, setScoreDaily] = useState(overview.byok.scoring.dailyCap !== null ? String(overview.byok.scoring.dailyCap) : "");
  const [scoreMonthly, setScoreMonthly] = useState(overview.byok.scoring.monthlyCap !== null ? String(overview.byok.scoring.monthlyCap) : "");
  const [portalDaily, setPortalDaily] = useState(overview.byok.portals.dailyCap !== null ? String(overview.byok.portals.dailyCap) : "");
  const [portalMonthly, setPortalMonthly] = useState(overview.byok.portals.monthlyCap !== null ? String(overview.byok.portals.monthlyCap) : "");
  const [perPortalMonthly, setPerPortalMonthly] = useState<Record<string, string>>(() =>
    Object.fromEntries(overview.byok.portals.items.map((p) => [p.id, p.monthlyCap !== null ? String(p.monthlyCap) : ""])),
  );

  const poolDomainStatus: GlobalPoolStatus = overview.shared
    ? section === "ai"
      ? overview.shared.globalPool.ai
      : section === "scoring"
        ? overview.shared.globalPool.scoring
        : overview.shared.globalPool.portals
    : "unconfigured";

  const byokBucket =
    section === "ai" ? overview.byok.ai : section === "scoring" ? overview.byok.scoring : overview.byok.portals;
  const sharedBucket = overview.shared
    ? section === "ai"
      ? overview.shared.ai
      : section === "scoring"
        ? overview.shared.scoring
        : overview.shared.portals
    : null;
  const unitLabel = section === "ai" ? "tokens" : section === "scoring" ? "scoring calls" : "searches";

  const upstreamLine =
    section === "ai"
      ? formatSnapshotSummary(overview.byok.ai.openrouter)
      : section === "scoring"
        ? formatSnapshotSummary(overview.byok.scoring.openrouter)
        : null;

  const saveCaps = async () => {
    setSaving(true);
    try {
      if (section === "ai") {
        toastResult(
          await track(
            saveByokQuotas({
              aiDailyTokens: parseOptionalCap(aiDaily),
              aiMonthlyTokens: parseOptionalCap(aiMonthly),
            }),
          ),
        );
      } else if (section === "scoring") {
        toastResult(
          await track(
            saveByokQuotas({
              scoringDailyCalls: parseOptionalCap(scoreDaily),
              scoringMonthlyCalls: parseOptionalCap(scoreMonthly),
            }),
          ),
        );
      } else {
        const portalsPatch = Object.fromEntries(
          overview.byok.portals.items.map((item) => [
            item.id,
            {
              dailySearches: item.dailyCap,
              monthlySearches: parseOptionalCap(perPortalMonthly[item.id] ?? ""),
            },
          ]),
        );
        toastResult(
          await track(
            saveByokQuotas({
              portalDailySearches: parseOptionalCap(portalDaily),
              portalMonthlySearches: parseOptionalCap(portalMonthly),
              portals: portalsPatch,
            }),
          ),
        );
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-medium">Quotas &amp; key availability</h3>
          <p className="text-meta text-muted">
            {!overview.allowGlobalKeys
              ? "Personal key required (BYOK only)."
              : overview.keyPreference === "GLOBAL_FIRST"
                ? "Priority: Shared global key first, with automatic failover to your personal key."
                : "Priority: Personal key first (USER_FIRST), with automatic failover to the shared global key."}
          </p>
        </div>
        {overview.shared && <GlobalPoolBadge status={poolDomainStatus} />}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-control border border-line bg-surface px-3.5 py-2.5 text-meta">
          <p className="font-medium text-ink">Personal key (BYOK)</p>
          <p className="mt-0.5 text-muted">{formatBucketSummary(byokBucket, unitLabel)}</p>
          {upstreamLine && <p className="mt-1 text-xs text-ink">{upstreamLine}</p>}
          {section === "jobs" && overview.byok.portals.items.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-xs text-muted">
              {overview.byok.portals.items.map((item) => {
                const snapText = formatSnapshotSummary(item.snapshot);
                const agentLeft = Math.max(0, item.agentLimit24h - item.agentUsed24h);
                return (
                  <li key={item.id}>
                    <span className="font-medium text-ink">{item.name}:</span> {fmt(item.usedMonthly)}
                    {item.monthlyCap !== null ? ` / ${fmt(item.monthlyCap)}` : ""} this month · Agent 24h slots: {agentLeft}/{item.agentLimit24h} left
                    {snapText ? ` · ${snapText}` : ""}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {sharedBucket && (
          <div className="rounded-control border border-line bg-surface px-3.5 py-2.5 text-meta">
            <p className="font-medium text-ink">Your shared-key allowance</p>
            <p className="mt-0.5 text-muted">{formatBucketSummary(sharedBucket, unitLabel)}</p>
            <p className="mt-1 text-xs text-muted">
              Counts only requests answered using the server&apos;s shared key on your account.
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-3">
        <p className="text-meta font-medium">
          Personal BYOK plan caps <span className="font-normal text-muted">(optional — leave blank for unlimited)</span>
        </p>
        {section === "ai" && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Daily BYOK AI token cap"
              inputMode="numeric"
              placeholder="Unlimited"
              value={aiDaily}
              onChange={(e) => setAiDaily(e.target.value)}
            />
            <Input
              label="Monthly BYOK AI token cap"
              inputMode="numeric"
              placeholder="Unlimited"
              value={aiMonthly}
              onChange={(e) => setAiMonthly(e.target.value)}
            />
          </div>
        )}
        {section === "scoring" && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Daily BYOK scoring calls cap"
              inputMode="numeric"
              placeholder="Unlimited"
              value={scoreDaily}
              onChange={(e) => setScoreDaily(e.target.value)}
            />
            <Input
              label="Monthly BYOK scoring calls cap"
              inputMode="numeric"
              placeholder="Unlimited"
              value={scoreMonthly}
              onChange={(e) => setScoreMonthly(e.target.value)}
            />
          </div>
        )}
        {section === "jobs" && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Daily BYOK portal search cap"
              inputMode="numeric"
              placeholder="Unlimited"
              value={portalDaily}
              onChange={(e) => setPortalDaily(e.target.value)}
            />
            <Input
              label="Monthly BYOK portal search cap"
              inputMode="numeric"
              placeholder="Unlimited"
              value={portalMonthly}
              onChange={(e) => setPortalMonthly(e.target.value)}
            />
            {overview.byok.portals.items.map((item) => (
              <Input
                key={item.id}
                label={`${item.name} monthly BYOK cap`}
                inputMode="numeric"
                placeholder="Unlimited"
                value={perPortalMonthly[item.id] ?? ""}
                onChange={(e) => setPerPortalMonthly((prev) => ({ ...prev, [item.id]: e.target.value }))}
              />
            ))}
          </div>
        )}
        <div>
          <Button variant="secondary" size="sm" onClick={() => void saveCaps()} disabled={saving}>
            {saving ? "Saving…" : "Save plan caps"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
