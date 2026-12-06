"use client";

import { useRouter } from "next/navigation";
import { useActionState, useRef, useState, useTransition, type FormEvent } from "react";

import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { controlClassName } from "@/components/ui/field";
import { cn } from "@/lib/cn";

import { requestPasswordReset, signIn, signInWithForm } from "./actions";
import { loginMessages } from "./messages";

/**
 * The sign-in form (PRD AUTH-1, AUTH-4). Supports optional email/username
 * identifier for multi-user accounts while keeping password-first sign-in
 * ergonomic for the default administrator, plus optional self-service email reset.
 */
export function LoginForm({
  next,
  keepsSession = false,
  canResetByEmail = false,
}: {
  next?: string;
  /** In the desktop app's window, which keeps its sign-in anyway (#359). */
  keepsSession?: boolean;
  /** True when `DOSSIER_SMTP_*` is configured so email users can request a one-time reset link. */
  canResetByEmail?: boolean;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [remember, setRemember] = useState(false);
  const [posted, formAction] = useActionState(signInWithForm, null);
  const [error, setError] = useState<string | null>(posted?.error ?? null);
  const [pending, startTransition] = useTransition();
  const [resetMode, setResetMode] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  function fail(message: string) {
    setError(message);
    input.current?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (!password) return fail(loginMessages.empty);

    startTransition(async () => {
      const trimmedId = identifier.trim();
      const result = await signIn({
        ...(trimmedId ? { identifier: trimmedId } : {}),
        password,
        remember,
        next,
      });
      if (!result.ok) return fail(result.error);
      toastResult(result);
      router.replace(result.data.redirectTo);
    });
  }

  function submitReset(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const trimmed = resetEmail.trim();
    if (!trimmed) {
      setResetError("Enter your email address.");
      return;
    }

    startTransition(async () => {
      const result = await requestPasswordReset({ email: trimmed });
      if (!result.ok) {
        setResetError(result.error);
        return;
      }
      setResetError(null);
      setResetMessage(result.data.message);
    });
  }

  if (resetMode) {
    return (
      <form onSubmit={submitReset} noValidate className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-serif text-[28px] leading-[1.15] tracking-[-0.01em]">Reset your password</h1>
          <p className="text-sm text-muted">
            Enter your account email address and we&apos;ll send you a one-time link to choose a new password.
          </p>
        </div>

        {resetMessage ? (
          <p role="status" className="rounded-control border border-line bg-paper px-3 py-2.5 text-sm leading-[1.5]">
            {resetMessage}
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-[7px]">
              <label htmlFor="reset-email" className="text-label text-muted">
                Email address
              </label>
              <input
                id="reset-email"
                name="email"
                type="email"
                autoComplete="email"
                autoFocus
                placeholder="you@example.com"
                value={resetEmail}
                onChange={(event) => {
                  setResetEmail(event.target.value);
                  setResetError(null);
                }}
                aria-invalid={resetError ? true : undefined}
                aria-describedby={resetError ? "reset-error" : undefined}
                className={cn(controlClassName, "h-10 px-3")}
              />
              {resetError && (
                <p id="reset-error" role="alert" className="text-meta text-error">
                  {resetError}
                </p>
              )}
            </div>

            <Button type="submit" size="lg" disabled={pending}>
              {pending ? "Sending reset link…" : "Send reset link"}
            </Button>
          </>
        )}

        <button
          type="button"
          onClick={() => {
            setResetMode(false);
            setResetMessage(null);
            setResetError(null);
          }}
          className="self-start text-sm text-muted underline underline-offset-3 hover:text-ink"
        >
          Back to sign in
        </button>
      </form>
    );
  }

  return (
    <form
      action={formAction}
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-5"
    >
      {next && <input type="hidden" name="next" value={next} />}
      <div className="flex flex-col gap-1.5">
        <h1 className="font-serif text-[28px] leading-[1.15] tracking-[-0.01em]">Welcome back</h1>
        <p className="text-sm text-muted">Sign in to pick up where you left off.</p>
      </div>

      <div className="flex flex-col gap-[7px]">
        <label htmlFor="identifier" className="text-label text-muted">
          Email or username
        </label>
        <input
          id="identifier"
          name="identifier"
          type="text"
          autoComplete="username"
          placeholder="admin"
          value={identifier}
          onChange={(event) => {
            setIdentifier(event.target.value);
            setError(null);
          }}
          className={cn(controlClassName, "h-10 px-3")}
        />
      </div>

      <div className="flex flex-col gap-[7px]">
        <div className="flex justify-between text-label text-muted">
          <label htmlFor="password">Password</label>
          <button
            type="button"
            aria-label={visible ? "Hide password" : "Show password"}
            aria-controls="password"
            onClick={() => setVisible((shown) => !shown)}
            className="underline underline-offset-3 hover:text-ink"
          >
            {visible ? "Hide" : "Show"}
          </button>
        </div>
        <input
          ref={input}
          id="password"
          name="password"
          type={visible ? "text" : "password"}
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "password-error" : undefined}
          className={cn(controlClassName, "h-10 px-3")}
        />
        {error && (
          <p id="password-error" role="alert" className="text-meta text-error">
            {error}
          </p>
        )}
      </div>

      {!keepsSession && (
        <Checkbox
          label="Keep me signed in for 30 days"
          name="remember"
          checked={remember}
          onChange={(event) => setRemember(event.target.checked)}
        />
      )}

      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>

      {canResetByEmail && (
        <button
          type="button"
          onClick={() => {
            if (identifier.includes("@")) setResetEmail(identifier.trim());
            setResetMode(true);
            setResetError(null);
            setResetMessage(null);
          }}
          className="self-center text-sm text-muted underline underline-offset-3 hover:text-ink"
        >
          Forgot password?
        </button>
      )}
    </form>
  );
}
