"use client";

import { LogOut } from "lucide-react";

import { signOut } from "@/lib/auth/actions";

import { clearAllDraftStorage } from "./new/draft-store";

export function SignOutButton() {
  return (
    <form action={signOut} onSubmit={() => clearAllDraftStorage()}>
      <button
        type="submit"
        aria-label="Sign out"
        title="Sign out"
        className="grid size-[26px] place-items-center rounded-control text-muted hover:bg-hover hover:text-ink"
      >
        <LogOut size={15} aria-hidden="true" />
      </button>
    </form>
  );
}
