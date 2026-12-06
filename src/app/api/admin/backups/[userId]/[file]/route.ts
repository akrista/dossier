import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import { NextResponse } from "next/server";

import { UserRole } from "@/generated/prisma/enums";
import { isStrictTenantMode } from "@/lib/auth/user-context";
import { backupsRootDir, isSafeBackupFileName, isSafeBackupSegment } from "@/lib/backups";
import { contentDisposition } from "@/lib/file-name";
import { messages } from "@/lib/messages";
import { route } from "@/lib/route";

type BackupRouteContext = {
  params: Promise<{ userId: string; file: string }>;
};

/** Streams an existing JSON backup archive to authenticated `ADMIN` callers only. */
export const GET = route<BackupRouteContext>(async (_request, { params }, session) => {
  const isAdmin = isStrictTenantMode()
    ? session.role === UserRole.ADMIN
    : (session.role ?? UserRole.ADMIN) === UserRole.ADMIN;
  if (!isAdmin) {
    return NextResponse.json({ error: messages.forbidden }, { status: 403 });
  }

  const { userId, file } = await params;
  if (!isSafeBackupSegment(userId) || !isSafeBackupFileName(file)) {
    return NextResponse.json({ error: "Invalid backup archive path." }, { status: 400 });
  }

  const root = path.resolve(backupsRootDir());
  const fullPath = userId === "_root" ? path.resolve(root, file) : path.resolve(root, userId, file);
  if (!fullPath.startsWith(root + path.sep)) {
    return NextResponse.json({ error: "Invalid backup archive path." }, { status: 400 });
  }

  const info = await stat(fullPath).catch(() => null);
  if (!info || !info.isFile()) {
    return NextResponse.json({ error: "Backup archive not found." }, { status: 404 });
  }

  const stream = Readable.toWeb(createReadStream(fullPath)) as ReadableStream;
  return new Response(stream, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(info.size),
      "content-disposition": contentDisposition(file),
    },
  });
});
