import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { LanguageLevel, UserRole } from "@/generated/prisma/enums";
import { ensureInitialAdmin, reconcileOrphanedRootData } from "@/lib/auth/bootstrap";
import { hashPassword, verifyPassword } from "@/lib/auth/password-hash";
import { runUnscoped, runWithUserId } from "@/lib/auth/user-context";
import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

const db = createTestClient();

beforeEach(() => resetDatabase(db));
afterAll(() => db.$disconnect());

describe("ensureInitialAdmin", () => {
  it("creates an initial ADMIN user when the User table is empty and claims legacy unscoped rows", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");

    await runUnscoped(async () => {
      await db.profileField.create({ data: { userId: "", key: "name", value: "Jane Doe" } });
      await db.skill.create({ data: { userId: "", profileId: TEST_PROFILE_ID, name: "TypeScript" } });
      await db.application.create({ data: { userId: "", company: "Acme", role: "Engineer" } });
      await db.theme.create({
        data: { name: "Custom Theme", builtIn: false, userId: "", headFont: "GEIST", bodyFont: "GEIST", accent: "#123456" },
      });
      await db.theme.create({
        data: { id: "editorial", name: "Editorial", builtIn: true, userId: "", headFont: "GEIST", bodyFont: "GEIST", accent: "#000000" },
      });
      await db.setting.createMany({
        data: [
          { userId: "", key: "paper", value: "LETTER" },
          { userId: "", key: "apiKeyEnc", value: "v1.global-key" },
        ],
      });
    });

    const admin = await ensureInitialAdmin(db, { email: "Admin@Example.com", passwordHash: hash });
    expect(admin).not.toBeNull();
    expect(admin?.email).toBe("admin@example.com");
    expect(admin?.role).toBe(UserRole.ADMIN);
    expect(admin?.disabledAt).toBeNull();
    expect(admin?.allowGlobalKeys).toBe(true);
    expect(await verifyPassword("correct-horse-battery-staple", admin!.passwordHash)).toBe(true);

    // Scoped to the newly created admin: legacy profile, skills, applications, personal settings, and custom themes belong to them.
    await runWithUserId(admin!.id, async () => {
      expect(await db.profileField.findUnique({ where: { userId_key: { userId: "", key: "name" } } })).toMatchObject({
        userId: admin!.id,
        value: "Jane Doe",
      });
      expect(await db.skill.count()).toBe(1);
      expect(await db.application.count()).toBe(1);
      expect(await db.setting.findUnique({ where: { userId_key: { userId: "", key: "paper" } } })).toMatchObject({
        userId: admin!.id,
        value: "LETTER",
      });
      const themes = await db.theme.findMany({ orderBy: { name: "asc" } });
      expect(themes.map((t) => ({ name: t.name, userId: t.userId, builtIn: t.builtIn }))).toEqual([
        { name: "Custom Theme", userId: admin!.id, builtIn: false },
        { name: "Editorial", userId: "", builtIn: true },
      ]);
    });

    // Global settings remain at userId = "".
    await runUnscoped(async () => {
      expect(await db.setting.findUnique({ where: { userId_key: { userId: "", key: "apiKeyEnc" } } })).toMatchObject({
        userId: "",
        value: "v1.global-key",
      });
    });

    // Running a second time is a no-op.
    expect(await ensureInitialAdmin(db, { email: "other@example.com", passwordHash: hash })).toBeNull();
    expect(await db.user.count()).toBe(1);
  });
});

describe("reconcileOrphanedRootData", () => {
  it("matches orphaned userId = '' rows by email, merges and deduplicates Carlos's split data, preserves Admin isolation and global settings, and is idempotent", async () => {
    await runUnscoped(async () => {
      // Remove default TEST_PROFILE_ID first so we control exact Profile rows like live Postgres after migration.
      await db.profile.deleteMany({});

      await db.user.createMany({
        data: [
          { id: "u-admin", email: "admin", name: "Jorge Thomas", passwordHash: "h1", role: UserRole.ADMIN },
          { id: "u-carlos", email: "carlosandersonnaranjo@gmail.com", name: "Carlos Anderson", passwordHash: "h2", role: UserRole.USER },
        ],
      });

      // Three profiles created by 20261117100000_profiles migration: Admin's, Carlos's partial, and root 'first' with Carlos's summary/headline:
      await db.profile.createMany({
        data: [
          { id: "first-u-admin", userId: "u-admin", name: "Principal Architect", headline: "Principal Architect", summary: "Jorge summary" },
          { id: "first-u-carlos", userId: "u-carlos", name: "My profile", headline: "", summary: "" },
          { id: "first", userId: "", name: "Fullstack Engineer", headline: "Fullstack Engineer", summary: "Carlos orphaned summary", settings: { baseThemeId: "modern" } },
        ],
      });

      // Admin's isolated records:
      await db.profileField.createMany({
        data: [
          { userId: "u-admin", key: "name", value: "Jorge Thomas" },
          { userId: "u-admin", key: "email", value: "jorge@example.com" },
        ],
      });
      await db.application.create({ data: { id: "app-jorge", userId: "u-admin", profileId: "first-u-admin", company: "AdminCorp", role: "CTO" } });

      // Carlos's partial scoped records + overlapping orphaned userId = "" records:
      await db.profileField.createMany({
        data: [
          { userId: "u-carlos", key: "name", value: "Carlos Anderson" },
          { userId: "u-carlos", key: "email", value: "carlosandersonnaranjo@gmail.com" },
          { userId: "", key: "name", value: "Carlos Anderson" },
          { userId: "", key: "email", value: "CarlosAndersonNaranjo@gmail.com" },
          { userId: "", key: "linkedin", value: "https://linkedin.com/in/carlos" },
        ],
      });

      const carlosTs = await db.skill.create({ data: { userId: "u-carlos", profileId: "first-u-carlos", name: "TypeScript" } });
      const orphanTs = await db.skill.create({ data: { userId: "", profileId: "first", name: "typescript" } });
      const orphanGo = await db.skill.create({ data: { userId: "", profileId: "first", name: "Go" } });

      await db.experience.create({
        data: { id: "exp-carlos-1", userId: "u-carlos", profileId: "first-u-carlos", company: "Contabo", role: "Developer", startYear: 2024, startMonth: 1 },
      });
      const orphanExpDup = await db.experience.create({
        data: { id: "exp-orphan-dup", userId: "", profileId: "first", company: "Contabo", role: "Developer", startYear: 2024, startMonth: 1 },
      });
      const orphanExpUnique = await db.experience.create({
        data: { id: "exp-orphan-2", userId: "", profileId: "first", company: "StartupX", role: "Engineer", startYear: 2022, startMonth: 6 },
      });
      await db.experienceSkill.createMany({
        data: [
          { experienceId: "exp-carlos-1", skillId: carlosTs.id },
          { experienceId: orphanExpDup.id, skillId: orphanGo.id },
          { experienceId: orphanExpUnique.id, skillId: orphanTs.id },
        ],
      });

      await db.language.createMany({
        data: [
          { userId: "u-carlos", name: "Spanish", level: LanguageLevel.NATIVE },
          { userId: "", name: "spanish", level: LanguageLevel.NATIVE },
          { userId: "", name: "English", level: LanguageLevel.C1 },
        ],
      });

      await db.education.createMany({
        data: [
          { userId: "u-carlos", profileId: "first-u-carlos", school: "UNI", degree: "BSc CS", startYear: 2018 },
          { userId: "", profileId: "first", school: "UNI", degree: "BSc CS", startYear: 2018 },
        ],
      });

      await db.application.createMany({
        data: [
          { id: "app-carlos-1", userId: "", profileId: "first", company: "Stripe", role: "Backend Engineer" },
          { id: "app-carlos-2", userId: "", profileId: "first", company: "Vercel", role: "Platform Engineer" },
        ],
      });

      await db.posting.create({ data: { id: "post-orphan", userId: "", source: "FREEHIRE", externalId: "fh-1", title: "Go Dev", company: "Acme" } });
      await db.postingScore.create({
        data: { userId: "", source: "FREEHIRE", externalId: "fh-1", profileId: "first", score: 88, reasons: ["Go"], redFlags: [], scoredWith: "score@1" },
      });
      await db.theme.create({
        data: { id: "editorial", name: "Editorial", builtIn: true, userId: "", headFont: "GEIST", bodyFont: "GEIST", accent: "#000000" },
      });
      await db.setting.createMany({
        data: [
          { userId: "", key: "googleClientId", value: JSON.stringify("global-oauth-id") },
          { userId: "", key: "paper", value: JSON.stringify("LETTER") },
        ],
      });
    });

    const res = await reconcileOrphanedRootData(db);
    expect(res).toEqual({ targetUserId: "u-carlos", reconciled: true });

    // Running again is a clean idempotent no-op:
    expect(await reconcileOrphanedRootData(db)).toEqual({ targetUserId: null, reconciled: false });

    // Zero non-global tenant rows remain at userId = "":
    await runUnscoped(async () => {
      expect(await db.profile.count({ where: { userId: "" } })).toBe(0);
      expect(await db.profileField.count({ where: { userId: "" } })).toBe(0);
      expect(await db.application.count({ where: { userId: "" } })).toBe(0);
      expect(await db.skill.count({ where: { userId: "" } })).toBe(0);
      expect(await db.language.count({ where: { userId: "" } })).toBe(0);
      expect(await db.experience.count({ where: { userId: "" } })).toBe(0);
      expect(await db.education.count({ where: { userId: "" } })).toBe(0);
      expect(await db.posting.count({ where: { userId: "" } })).toBe(0);
      expect(await db.postingScore.count({ where: { userId: "" } })).toBe(0);
      // Global settings and built-in themes remain at userId = "":
      expect(await db.setting.findUnique({ where: { userId_key: { userId: "", key: "googleClientId" } } })).not.toBeNull();
      expect(await db.setting.findUnique({ where: { userId_key: { userId: "", key: "paper" } } })).toBeNull();
      expect(await db.theme.count({ where: { userId: "", builtIn: true } })).toBe(1);
    });

    // Admin sees ONLY Jorge's own profile and 1 application:
    await runWithUserId("u-admin", async () => {
      const fields = await db.profileField.findMany();
      expect(Object.fromEntries(fields.map((f) => [f.key, f.value]))).toEqual({ name: "Jorge Thomas", email: "jorge@example.com" });
      expect(await db.application.count()).toBe(1);
      expect((await db.application.findFirst())?.company).toBe("AdminCorp");
    });

    // Carlos has his merged single profile (with summary/headline/linkedin), deduplicated skills/langs/roles/degrees, and 2 applications:
    await runWithUserId("u-carlos", async () => {
      const profiles = await db.profile.findMany();
      expect(profiles).toHaveLength(1);
      expect(profiles[0]).toMatchObject({
        id: "first-u-carlos",
        name: "Fullstack Engineer",
        headline: "Fullstack Engineer",
        summary: "Carlos orphaned summary",
      });
      const fields = await db.profileField.findMany();
      expect(Object.fromEntries(fields.map((f) => [f.key, f.value]))).toMatchObject({
        name: "Carlos Anderson",
        email: "carlosandersonnaranjo@gmail.com",
        linkedin: "https://linkedin.com/in/carlos",
      });
      expect((await db.skill.findMany({ orderBy: { name: "asc" } })).map((s) => s.name)).toEqual(["Go", "TypeScript"]);
      expect((await db.language.findMany({ orderBy: { name: "asc" } })).map((l) => l.name)).toEqual(["English", "Spanish"]);
      expect(await db.experience.count()).toBe(2);
      expect(await db.education.count()).toBe(1);
      expect(await db.application.count()).toBe(2);
      expect(await db.posting.count()).toBe(1);
      expect(await db.postingScore.count()).toBe(1);
    });
  });
});
