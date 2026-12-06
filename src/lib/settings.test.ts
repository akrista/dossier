import { describe, expect, it } from "vitest";

import { DateFormat } from "@/generated/prisma/enums";

import { DATE_FORMATS, formatDocumentDate, hasAnyQuotaCap, parseQuotaPolicy, settingsFromRows, settingValue, type QuotaPolicy, type SettingsData } from "./settings";

const date = new Date(Date.UTC(2026, 8, 7));

describe("document dates", () => {
  it("formats each style as its label shows", () => {
    const example = new Date(Date.UTC(2026, 8, 27));
    for (const { value, label } of DATE_FORMATS) {
      expect(formatDocumentDate(example, value)).toBe(label);
    }
  });

  it("doesn't pad the day in written styles, but does in the numeric one", () => {
    expect(formatDocumentDate(date, DateFormat.DAY_MONTH_YEAR)).toBe("7 September 2026");
    expect(formatDocumentDate(date, DateFormat.MONTH_DAY_YEAR)).toBe("September 7, 2026");
    expect(formatDocumentDate(date, DateFormat.NUMERIC)).toBe("07-09-2026");
  });

  it("writes month names in the document's language", () => {
    expect(formatDocumentDate(date, DateFormat.DAY_MONTH_YEAR, "nl")).toBe("7 september 2026");
  });
});

describe("stored settings", () => {
  it("reads an empty table as the prototype's defaults", () => {
    expect(settingsFromRows([])).toEqual({
      setupGuide: null,
      openProfileId: null,
      provider: null,
      baseUrl: null,
      model: null,
      apiKeyEnc: null,
      openrouterDataCollection: null,
      keyPreference: "USER_FIRST",
      byokQuotas: null,
      globalPoolQuotas: null,
      defaultUserShareQuotas: null,
      aiTimeoutSeconds: null,
      creativity: "BALANCED",
      strict: true,
      showDiff: true,
      paper: "A4",
      dateFormat: "DAY_MONTH_YEAR",
      defaultTone: "WARM",
      docLanguage: null,
      customLanguages: [],
      dailyNote: null,
      dailyNoteAi: true,
      fileNamePattern: "{name} – {company} – {doc}",
      includeRefs: false,
      documentsToWrite: "both",
      nightlyBackup: true,
      jobRetentionHours: 24,
      applicationsView: "board",
      applicationsFilter: "all",
      applicationsBoardStatuses: [],
      applicationsSort: "updated",
      dashboardPeriod: "all",
      quietDays: 7,
      backupProblem: null,
      portals: null,
      portalKeysEnc: {},
      portalWithdrawalsKept: {},
      archiveAfterDays: 30,
      jobSource: null,
      jsearchKeyEnc: null,
      jsearchHost: "openwebninja",
      adzunaAppId: null,
      adzunaKeyEnc: null,
      arbeitsagenturAcceptedAt: null,
      scorer: null,
      typesafeKeyEnc: null,
      decisionsKeyEnc: null,
      openrouterScoringKeyEnc: null,
      openrouterScoringModel: null,
      openrouterScoringDataCollection: null,
      agentEnabled: false,
      agentHour: 7,
      agentMinScore: 70,
      agentCovers: null,
      agentMaxScores: 15,
      agentMaxDrafts: 3,
      agentAutoDraft: false,
      agentRuns: [],
      startupsViewedAt: null,
      startupsLastRefresh: null,
      updateCheck: true,
      latestVersion: null,
      aiTest: null,
      latestVersionUrl: null,
      updateCheckDay: null,
      updateDismissed: null,
      announcementFeed: null,
      announcementsDismissed: [],
      googleClientId: null,
      googleClientSecretEnc: null,
      smtpHost: null,
      smtpPort: null,
      smtpUser: null,
      smtpPassEnc: null,
      smtpFrom: null,
      gmailRead: true,
      gmailScope: "known",
      gmailInterval: 10,
      calendarAvailability: true,
      calendarEvents: true,
      calendarId: "primary",
      workDays: [1, 2, 3, 4, 5],
      workStart: "09:00",
      workEnd: "17:00",
      workTimeZone: null,
      slotMinutes: 45,
      bufferMinutes: 15,
      usagePingId: null,
      usagePingDay: null,
      usagePingChoice: null,
      usagePingChoiceAt: null,
      usagePingChoiceText: null,
      connectorEnabledAt: null,
      connectorRedirects: [],
      browserTimeZone: null,
      lastOrigin: null,
      portalNotices: {},
      notificationsDay: null,
      notifiedVersion: null,
    });
  });

  it("reads back what it stores", () => {
    const saved = {
      provider: "OPENAI",
      strict: false,
      paper: "LETTER",
      customLanguages: ["Farsi", "Hebrew"],
      docLanguage: "Dutch",
      quietDays: 14,
      jobRetentionHours: 168,
    } satisfies Partial<SettingsData>;
    const rows = Object.entries(saved).map(([key, value]) => ({ key, value: settingValue(value)! }));
    expect(rows).toContainEqual({ key: "strict", value: "false" });
    expect(rows).toContainEqual({ key: "customLanguages", value: '["Farsi","Hebrew"]' });
    expect(rows).toContainEqual({ key: "quietDays", value: "14" });
    expect(settingsFromRows(rows)).toMatchObject(saved);
    expect(settingValue(null)).toBeNull();
  });

  it("reads values that don't fit as the default, and ignores unknown keys", () => {
    const settings = settingsFromRows([
      { key: "provider", value: "GEMINI" },
      { key: "paper", value: "A5" },
      { key: "strict", value: "maybe" },
      { key: "customLanguages", value: "Farsi, Hebrew" },
      { key: "quietDays", value: "0" },
      { key: "jobRetentionHours", value: "5" },
      { key: "theme", value: "dark" },
    ]);
    expect(settings).toMatchObject({ provider: null, paper: "A4", strict: true, customLanguages: [], quietDays: 7, jobRetentionHours: 24 });
    expect(settings).not.toHaveProperty("theme");
  });

});

describe("the job agent's settings (E16)", () => {
  it("reads runs as JSON, ignores legacy queries and defaults out-of-range values", () => {
    const runs = [{ at: "2026-10-20T07:00:00.000Z", manual: false, message: "2 new postings scored." }];
    const rows = Object.entries({ agentRuns: runs, agentEnabled: true, agentHour: 9 }).map(([key, value]) => ({ key, value: settingValue(value)! }));
    expect(settingsFromRows(rows)).toMatchObject({ agentRuns: runs, agentEnabled: true, agentHour: 9 });

    const odd = settingsFromRows([
      { key: "agentQuery", value: "{not json" },
      { key: "agentRuns", value: '[{"at":"yesterday"}]' },
      { key: "agentHour", value: "24" },
      { key: "agentMinScore", value: "101" },
      { key: "agentMaxScores", value: "0" },
      { key: "agentMaxDrafts", value: "11" },
    ]);
    expect(odd).not.toHaveProperty("agentQuery");
    expect(odd).toMatchObject({ agentRuns: [], agentHour: 7, agentMinScore: 70, agentMaxScores: 15, agentMaxDrafts: 3 });
  });
});

describe("quota settings schemas", () => {
  it("parses and round-trips byokQuotas, globalPoolQuotas, and defaultUserShareQuotas", () => {
    const byok: QuotaPolicy = {
      aiDailyTokens: 100_000,
      aiMonthlyTokens: 2_000_000,
      scoringDailyCalls: 50,
      scoringMonthlyCalls: null,
      portalDailySearches: null,
      portalMonthlySearches: null,
      portals: { JSEARCH: { dailySearches: null, monthlySearches: 200 } },
    };
    const globalPool: QuotaPolicy = {
      aiDailyTokens: 500_000,
      aiMonthlyTokens: 10_000_000,
      scoringDailyCalls: 200,
      scoringMonthlyCalls: 5_000,
      portalDailySearches: 100,
      portalMonthlySearches: 2_000,
      portals: {},
    };
    const defaultShare: QuotaPolicy = {
      aiDailyTokens: 25_000,
      aiMonthlyTokens: 500_000,
      scoringDailyCalls: 20,
      scoringMonthlyCalls: 300,
      portalDailySearches: 10,
      portalMonthlySearches: 100,
      portals: {},
    };

    const rows = [
      { key: "byokQuotas", value: settingValue(byok)! },
      { key: "globalPoolQuotas", value: settingValue(globalPool)! },
      { key: "defaultUserShareQuotas", value: settingValue(defaultShare)! },
    ];
    const parsed = settingsFromRows(rows);
    expect(parsed.byokQuotas).toEqual(byok);
    expect(parsed.globalPoolQuotas).toEqual(globalPool);
    expect(parsed.defaultUserShareQuotas).toEqual(defaultShare);

    // Invalid JSON or negative caps sanitize cleanly.
    const invalid = settingsFromRows([
      { key: "byokQuotas", value: "{bad-json" },
      { key: "globalPoolQuotas", value: JSON.stringify({ aiDailyTokens: -5, portalMonthlySearches: 150 }) },
    ]);
    expect(invalid.byokQuotas).toBeNull();
    expect(invalid.globalPoolQuotas?.aiDailyTokens).toBeNull();
    expect(invalid.globalPoolQuotas?.portalMonthlySearches).toBe(150);

    expect(hasAnyQuotaCap(null)).toBe(false);
    expect(parseQuotaPolicy({})).toBeNull();
    expect(parseQuotaPolicy({ aiDailyTokens: 5000 })?.aiDailyTokens).toBe(5000);
  });
});

