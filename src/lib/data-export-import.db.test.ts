import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { runWithUserId } from "@/lib/auth/user-context";
import { buildExport } from "@/lib/data-export";
import { importExport, parseExport } from "@/lib/data-import";
import { EMPTY_QUERY } from "@/lib/job-search/search";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../prisma/seed/built-ins";
import { seedDemo } from "../../prisma/seed/demo";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));

const db = createTestClient();
const now = new Date(2026, 8, 28, 12);

beforeEach(async () => {
  await resetDatabase(db);
  await seedBuiltIns(db);
});
afterAll(() => db.$disconnect());

describe("multi-user export isolation and cross-user import ID remapping", () => {
  it("exports only the active user's postingFinds and agentCandidateSearches and remaps colliding IDs on import", async () => {
    let aliceRawExport = "";

    await runWithUserId("alice", async () => {
      await seedDemo(db, { now });
      const posting = await db.posting.create({ data: { source: "JSEARCH", externalId: "p-1", title: "Alice Posting" } });
      const search = await db.postingSearch.create({ data: { query: { ...EMPTY_QUERY, keywords: "alice" } } });
      await db.postingFind.create({ data: { postingId: posting.id, searchId: search.id, portal: "JSEARCH" } });

      const agentSearch = await db.agentSearch.create({
        data: { name: "Alice Secret Agent", query: { ...EMPTY_QUERY, keywords: "Engineer", country: "us" } },
      });
      const candidate = await db.agentCandidate.create({ data: { source: "JSEARCH", externalId: "p-1", dedupeKey: "dk-1" } });
      await db.agentCandidateSearch.create({
        data: { candidateId: candidate.id, searchId: agentSearch.id, searchName: "Alice Secret Agent" },
      });

      aliceRawExport = JSON.stringify(await buildExport(db, { now }));
    });

    await runWithUserId("bob", async () => {
      await db.profile.create({ data: { name: "Bob Initial" } });
      const bobExport = await buildExport(db, { now });
      expect(bobExport.postingFinds).toEqual([]);
      expect(bobExport.agentCandidateSearches).toEqual([]);

      // Bob imports Alice's exact export file (plus a foreign skillId injection attempt) without PK collisions.
      const parsed = parseExport(aliceRawExport);
      if (!parsed.ok) throw new Error(parsed.error);
      const tampered = {
        ...parsed.data,
        profile: {
          ...parsed.data.profile,
          experience: parsed.data.profile.experience.map((exp, idx) =>
            idx === 0 ? { ...exp, skillIds: [...exp.skillIds, "foreign-skill-id"] } : exp,
          ),
        },
      };
      await importExport(db, tampered);

      expect(await db.application.count()).toBe(parsed.data.applications.length);
      expect(await db.experience.count()).toBe(parsed.data.profile.experience.length);
      expect(await db.postingFind.count()).toBe(2);
      expect(await db.agentCandidateSearch.count()).toBe(1);

      // Also test pre-v13 legacy export ("first" profile ID) imported by two users in sequence.
      const legacyV12 = { ...parsed.data, schemaVersion: 12 as const, profiles: undefined };
      await importExport(db, legacyV12);
      expect(await db.profile.count()).toBe(1);
    });

    // Alice's data remains completely untouched.
    await runWithUserId("alice", async () => {
      const afterAlice = JSON.stringify(await buildExport(db, { now }));
      expect(afterAlice).toBe(aliceRawExport);
    });
  });
});
