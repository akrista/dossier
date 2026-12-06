import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { DocumentKind, KeySource, VersionCause } from "@/generated/prisma/enums";
import { runUnscoped, runWithUserId, TenantContextError, withStrictTenantMode } from "@/lib/auth/user-context";
import { createTestClient, resetDatabase } from "@/test/db";

const db = createTestClient();

beforeEach(() => resetDatabase(db));
afterAll(() => db.$disconnect());

describe("tenant-prisma fail-closed and child-model isolation", () => {
  it("fails closed with TenantContextError when userId is empty outside runUnscoped in strict mode", async () => {
    await withStrictTenantMode(async () => {
      await expect(db.application.findMany()).rejects.toBeInstanceOf(TenantContextError);
      await expect(db.portalUsage.findMany()).rejects.toBeInstanceOf(TenantContextError);
      await expect(db.quotaSnapshot.findMany()).rejects.toBeInstanceOf(TenantContextError);
      await expect(db.document.findMany()).rejects.toBeInstanceOf(TenantContextError);
      await expect(db.theme.findMany()).rejects.toBeInstanceOf(TenantContextError);
      await expect(db.googleAccount.findMany()).rejects.toBeInstanceOf(TenantContextError);

      // Explicit runUnscoped continues to work for administrative/global queries.
      await expect(runUnscoped(() => db.application.count())).resolves.toBe(0);
    });
  });

  it("isolates GoogleAccount across all read and write operations", async () => {
    await runWithUserId("alice", async () => {
      await db.googleAccount.upsert({
        where: { id: "google" },
        create: { email: "alice@example.com", refreshTokenEnc: "enc-alice" },
        update: { email: "alice@example.com" },
      });
    });

    await runWithUserId("bob", async () => {
      expect(await db.googleAccount.findMany()).toEqual([]);
      expect(await db.googleAccount.count()).toBe(0);
      await db.googleAccount.deleteMany();
    });

    await runWithUserId("alice", async () => {
      const accounts = await db.googleAccount.findMany();
      expect(accounts).toHaveLength(1);
      expect(accounts[0]?.email).toBe("alice@example.com");
    });
  });

  it("isolates all child relational models across users on reads, unique lookups, updates, and deletes", async () => {
    let aliceIds!: {
      appId: string;
      docId: string;
      versionId: string;
      noteId: string;
      interviewId: string;
      gapId: string;
      expId: string;
      projId: string;
      skillId: string;
      postingId: string;
      searchId: string;
      candidateId: string;
    };

    await runWithUserId("alice", async () => {
      const profile = await db.profile.create({ data: { name: "Alice" } });
      const skill = await db.skill.create({ data: { profileId: profile.id, name: "TypeScript" } });
      const exp = await db.experience.create({ data: { profileId: profile.id, company: "Acme", role: "Lead" } });
      await db.experienceSkill.create({ data: { experienceId: exp.id, skillId: skill.id } });
      const proj = await db.project.create({ data: { profileId: profile.id, name: "OSS" } });
      await db.projectSkill.create({ data: { projectId: proj.id, skillId: skill.id } });

      const app = await db.application.create({ data: { company: "Acme", role: "Lead" } });
      const doc = await db.document.create({
        data: { applicationId: app.id, kind: DocumentKind.RESUME, units: [{ id: "u1", label: "Summary", text: "Alice summary" }] },
      });
      const version = await db.documentVersion.create({
        data: { documentId: doc.id, units: [], cause: VersionCause.WRITTEN },
      });
      const note = await db.note.create({ data: { applicationId: app.id, body: "Private Alice note" } });
      const interview = await db.interview.create({ data: { applicationId: app.id, round: 1, place: "Zoom" } });
      const gap = await db.knownGap.create({ data: { applicationId: app.id, requirement: "Go" } });

      const posting = await db.posting.create({ data: { source: "JSEARCH", externalId: "ext-1", title: "Role" } });
      const search = await db.postingSearch.create({ data: { query: { query: "lead" } } });
      await db.postingFind.create({ data: { postingId: posting.id, searchId: search.id, portal: "JSEARCH" } });

      const agentSearch = await db.agentSearch.create({ data: { name: "Alice Secret Search", query: {} } });
      const candidate = await db.agentCandidate.create({ data: { source: "JSEARCH", externalId: "ext-1", dedupeKey: "k1" } });
      await db.agentCandidateSearch.create({
        data: { candidateId: candidate.id, searchId: agentSearch.id, searchName: "Alice Secret Search" },
      });

      aliceIds = {
        appId: app.id,
        docId: doc.id,
        versionId: version.id,
        noteId: note.id,
        interviewId: interview.id,
        gapId: gap.id,
        expId: exp.id,
        projId: proj.id,
        skillId: skill.id,
        postingId: posting.id,
        searchId: search.id,
        candidateId: candidate.id,
      };
    });

    await runWithUserId("bob", async () => {
      expect(await db.document.findMany()).toEqual([]);
      expect(await db.document.findUnique({ where: { id: aliceIds.docId } })).toBeNull();
      expect(await db.document.findUnique({ where: { applicationId_kind: { applicationId: aliceIds.appId, kind: DocumentKind.RESUME } } })).toBeNull();
      expect(await db.documentVersion.findUnique({ where: { id: aliceIds.versionId } })).toBeNull();
      expect(await db.note.findMany()).toEqual([]);
      expect(await db.interview.findUnique({ where: { id: aliceIds.interviewId } })).toBeNull();
      expect(await db.knownGap.count()).toBe(0);
      expect(await db.experienceSkill.findMany()).toEqual([]);
      expect(await db.projectSkill.findMany()).toEqual([]);
      expect(await db.postingFind.findMany()).toEqual([]);
      expect(await db.agentCandidateSearch.findMany()).toEqual([]);

      // Bob cannot mutate or delete Alice's child records by ID.
      expect((await db.note.updateMany({ where: { id: aliceIds.noteId }, data: { body: "Pwned" } })).count).toBe(0);
      expect((await db.knownGap.deleteMany({ where: { id: aliceIds.gapId } })).count).toBe(0);
      await expect(db.document.update({ where: { id: aliceIds.docId }, data: { units: [] } })).rejects.toThrow();
      await expect(db.note.delete({ where: { id: aliceIds.noteId } })).rejects.toThrow();
    });

    await runWithUserId("alice", async () => {
      expect((await db.note.findUniqueOrThrow({ where: { id: aliceIds.noteId } })).body).toBe("Private Alice note");
      expect(await db.document.count()).toBe(1);
      expect(await db.postingFind.count()).toBe(1);
      expect(await db.agentCandidateSearch.count()).toBe(1);
    });
  });

  it("isolates PortalUsage and QuotaSnapshot per user while keeping global QuotaSnapshot (userId = '') separate", async () => {
    await runUnscoped(async () => {
      await db.quotaSnapshot.upsert({
        where: { userId_scope: { userId: "", scope: "portal:JSEARCH" } },
        create: { userId: "", scope: "portal:JSEARCH", remaining: 800, limit: 1000, unit: "requests" },
        update: { remaining: 800 },
      });
    });

    await runWithUserId("alice", async () => {
      await db.portalUsage.create({ data: { portal: "JSEARCH", keySource: KeySource.USER } });
      await db.portalUsage.create({ data: { portal: "ADZUNA", keySource: KeySource.GLOBAL } });
      await db.quotaSnapshot.upsert({
        where: { scope: "portal:JSEARCH" } as never,
        create: { scope: "portal:JSEARCH", remaining: 42, limit: 200, unit: "requests" },
        update: { remaining: 42 },
      });
    });

    await runWithUserId("bob", async () => {
      expect(await db.portalUsage.findMany()).toEqual([]);
      expect(await db.quotaSnapshot.findMany()).toEqual([]);
      expect(await db.quotaSnapshot.findUnique({ where: { scope: "portal:JSEARCH" } as never })).toBeNull();
      await db.portalUsage.deleteMany();
      await db.quotaSnapshot.deleteMany();
    });

    await runWithUserId("alice", async () => {
      expect(await db.portalUsage.count()).toBe(2);
      const snap = await db.quotaSnapshot.findUnique({ where: { scope: "portal:JSEARCH" } as never });
      expect(snap?.remaining).toBe(42);
    });

    await runUnscoped(async () => {
      const globalSnap = await db.quotaSnapshot.findUnique({
        where: { userId_scope: { userId: "", scope: "portal:JSEARCH" } },
      });
      expect(globalSnap?.remaining).toBe(800);
    });
  });
});
