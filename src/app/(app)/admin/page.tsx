import type { Metadata } from "next";

import { verifyAdminSession } from "@/lib/auth/session";

import { AdminScreen } from "./admin-screen";
import { loadAdminDashboardData } from "./data";
import { adminTabFromParam } from "./tabs";

export const metadata: Metadata = { title: "Admin" };

export default async function AdminPage({ searchParams }: PageProps<"/admin">) {
  const session = await verifyAdminSession();
  const params = await searchParams;
  const tabParam = typeof params.tab === "string" ? params.tab : undefined;
  const data = await loadAdminDashboardData();
  return (
    <AdminScreen
      initialUsers={data.users}
      initialGlobal={data.globalSettings}
      initialInstance={data.instanceSettings}
      initialOps={data.operations}
      initialTab={adminTabFromParam(tabParam)}
      currentUserId={session.userId ?? ""}
    />
  );
}
