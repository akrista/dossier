"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { adminAction } from "@/lib/action";
import { saveGlobalSettings } from "@/lib/settings-data";

/** "Not now" on the sidebar's update notice: hidden until a newer release than this one comes out. */
export const dismissUpdate = adminAction(z.object({ version: z.string().trim().min(1).max(40) }), async ({ version }) => {
  await saveGlobalSettings({ updateDismissed: version });
  revalidatePath("/", "layout");
  return null;
});
