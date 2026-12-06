import "server-only";

import { jwtVerify, SignJWT } from "jose";

import { currentUserId, isStrictTenantMode, runUnscoped } from "@/lib/auth/user-context";
import { deriveKey } from "@/lib/keys";
import { prisma } from "@/lib/prisma";

// Headless Chromium has no session cookie. It reaches a print page with a
// short-lived token instead, signed with a key derived from DOSSIER_SECRET
// and bound to that one page and userId, sent in a request header so it never
// shows up in a URL or a log.

export const PRINT_TOKEN_HEADER = "x-dossier-print-token";
export const PRINT_TOKEN_LIFETIME_SECONDS = 60;

const AUDIENCE = "dossier-print";

export type PrintTokenOptions = string | { secret?: string; userId?: string; sessionVersion?: number };

async function lookupSessionVersion(uid: string): Promise<number | undefined> {
  if (!uid) return undefined;
  try {
    const userDelegate = (prisma as { user?: { findUnique?: unknown } }).user;
    if (!userDelegate || typeof userDelegate.findUnique !== "function") return undefined;
    const record = await runUnscoped(() =>
      prisma.user.findUnique({ where: { id: uid }, select: { sessionVersion: true } }),
    );
    return record && typeof record.sessionVersion === "number" ? record.sessionVersion : undefined;
  } catch {
    return undefined;
  }
}

/** A token that opens `path` (e.g. "/print/base") for a minute, bound to `userId` and `sessionVersion`. */
export async function signPrintToken(path: string, secretOrOptions?: PrintTokenOptions): Promise<string> {
  const options = typeof secretOrOptions === "string" ? { secret: secretOrOptions } : (secretOrOptions ?? {});
  const uid = options.userId ?? currentUserId();
  if (!uid && isStrictTenantMode()) {
    throw new Error("Refusing to sign a print token without an authenticated userId.");
  }
  const sv = options.sessionVersion ?? (uid ? await lookupSessionVersion(uid) : undefined);
  return new SignJWT({
    path,
    ...(uid ? { uid } : {}),
    ...(typeof sv === "number" ? { sv } : {}),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${PRINT_TOKEN_LIFETIME_SECONDS}s`)
    .sign(deriveKey("print-token", options.secret));
}

/** Decodes a valid, unexpired print token for `path`, returning its bound `userId` (and `sessionVersion` when stamped). */
export async function decodePrintToken(
  token: string | null | undefined,
  path: string,
  { secret, now }: { secret?: string; now?: Date } = {},
): Promise<{ userId: string; sessionVersion?: number } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, deriveKey("print-token", secret), {
      audience: AUDIENCE,
      algorithms: ["HS256"],
      currentDate: now,
    });
    if (payload.path !== path) return null;
    const userId = typeof payload.uid === "string" ? payload.uid : "";
    if (!userId && isStrictTenantMode()) return null;
    return {
      userId,
      ...(typeof payload.sv === "number" ? { sessionVersion: payload.sv } : {}),
    };
  } catch {
    return null;
  }
}

/** Whether `token` is a valid, unexpired print token for exactly `path`. */
export async function verifyPrintToken(
  token: string | null | undefined,
  path: string,
  options: { secret?: string; now?: Date } = {},
): Promise<boolean> {
  return (await decodePrintToken(token, path, options)) !== null;
}
