import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { verifySession } from "@/lib/auth/session";
import { ensureUserContextBox, enterUserContext, isStrictTenantMode, runUnscoped, type UserContext } from "@/lib/auth/user-context";
import { prisma } from "@/lib/prisma";

import { decodePrintToken, PRINT_TOKEN_HEADER } from "./print-token";

/**
 * Lets the PDF renderer in with its user-bound print token, and anyone signed in
 * (handy for checking a print page in the browser); sends everyone else to /login.
 */
export async function verifyPrintAccess(path: string): Promise<void> {
  const box = ensureUserContextBox();
  const token = (await headers()).get(PRINT_TOKEN_HEADER);
  const decoded = await decodePrintToken(token, path);
  if (decoded) {
    if (decoded.userId) {
      const user = await runUnscoped(() => prisma.user.findUnique({ where: { id: decoded.userId } }));
      if (!user || user.disabledAt !== null) redirect("/login");
      if ((user.sessionVersion ?? 0) !== (decoded.sessionVersion ?? 0)) redirect("/login");
      const ctx: UserContext = {
        userId: user.id,
        role: user.role,
        allowGlobalKeys: user.allowGlobalKeys,
        keyPreference: user.keyPreference,
      };
      box.context = ctx;
      enterUserContext(ctx);
      return;
    }
    if (!isStrictTenantMode()) return;
  }
  await verifySession();
}
