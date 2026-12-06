export type AdminTab = "users" | "keys" | "instance" | "ops";

export function adminTabFromParam(raw: string | null | undefined): AdminTab {
  if (raw === "keys" || raw === "instance" || raw === "ops") return raw;
  return "users";
}
