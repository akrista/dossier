import "server-only";

import nodemailer from "nodemailer";
import { z } from "zod";

import { env, type Env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { decryptSecret, SecretUnreadable, SMTP_KEY } from "@/lib/secrets";
import type { SettingsData } from "@/lib/settings";
import { loadGlobalSettings } from "@/lib/settings-data";
import { requestOrigin } from "@/lib/settings-views";

const TIMEOUT_MS = 15_000;
const emailAddressSchema = z.string().trim().email();

export type InviteEmailResult =
  | { sent: true }
  | { sent: false; reason: "not-configured" | "not-email" | "failed"; error?: string };

export type InviteSmtpPassState = "set" | "env" | "none" | "unreadable";

export type InviteSmtpView = {
  host: string;
  port: number;
  user: string;
  from: string;
  source: "app" | "env" | "none";
  passState: InviteSmtpPassState;
};

export type InviteSmtpConfig = {
  host: string;
  port: number;
  user?: string;
  pass: string;
  from: string;
};

type SavedSmtp = Pick<SettingsData, "smtpHost" | "smtpPort" | "smtpUser" | "smtpPassEnc" | "smtpFrom">;
type SmtpEnv = Pick<Env, "DOSSIER_SMTP_HOST" | "DOSSIER_SMTP_PORT" | "DOSSIER_SMTP_USER" | "DOSSIER_SMTP_PASS" | "DOSSIER_SMTP_FROM">;

/** Resolves saved global SMTP settings first, falling back to `DOSSIER_SMTP_*` environment variables. */
export function resolveInviteSmtp(
  saved: SavedSmtp | null,
  source: SmtpEnv,
  secret?: string,
): { config: InviteSmtpConfig | null; view: InviteSmtpView } {
  if (saved?.smtpHost) {
    const host = saved.smtpHost;
    const port = saved.smtpPort ?? source.DOSSIER_SMTP_PORT ?? 587;
    const user = saved.smtpUser ?? undefined;
    const from = saved.smtpFrom ?? user ?? "";
    let pass = "";
    let passState: InviteSmtpPassState = "none";
    if (saved.smtpPassEnc) {
      try {
        pass = decryptSecret(SMTP_KEY, saved.smtpPassEnc, secret);
        passState = "set";
      } catch (error) {
        if (!(error instanceof SecretUnreadable)) throw error;
        passState = "unreadable";
      }
    }
    const config = host && from && passState !== "unreadable" ? { host, port, user, pass, from } : null;
    return {
      config,
      view: { host, port, user: user ?? "", from, source: "app", passState },
    };
  }

  if (source.DOSSIER_SMTP_HOST) {
    const host = source.DOSSIER_SMTP_HOST;
    const port = source.DOSSIER_SMTP_PORT ?? 587;
    const user = source.DOSSIER_SMTP_USER;
    const pass = source.DOSSIER_SMTP_PASS ?? "";
    const from = source.DOSSIER_SMTP_FROM ?? user ?? "";
    const passState: InviteSmtpPassState = source.DOSSIER_SMTP_PASS ? "env" : "none";
    const config = host && from ? { host, port, user, pass, from } : null;
    return {
      config,
      view: { host, port, user: user ?? "", from, source: "env", passState },
    };
  }

  return {
    config: null,
    view: { host: "", port: 587, user: "", from: "", source: "none", passState: "none" },
  };
}

/** Loads the active invite SMTP configuration and safe metadata view (`userId = ""` first, then `env`). */
export async function loadInviteSmtpConfig(): Promise<{ config: InviteSmtpConfig | null; view: InviteSmtpView }> {
  let saved: SavedSmtp | null = null;
  try {
    if ((prisma as { setting?: unknown }).setting) {
      saved = await loadGlobalSettings();
    }
  } catch {
    saved = null;
  }
  return resolveInviteSmtp(saved, env);
}

/** Whether `identifier` is a deliverable email address rather than a plain username (e.g. `"admin"`). */
export function isInviteEmailAddress(identifier: string): boolean {
  return emailAddressSchema.safeParse(identifier).success;
}

/** Whether instance-wide `DOSSIER_SMTP_*` environment variables are configured synchronously. */
export function isSmtpConfigured(): boolean {
  return Boolean(env.DOSSIER_SMTP_HOST && (env.DOSSIER_SMTP_FROM || env.DOSSIER_SMTP_USER));
}

/** Whether invite/password-reset SMTP is configured in either global Settings or `DOSSIER_SMTP_*`. */
export async function isInviteSmtpConfigured(): Promise<boolean> {
  return Boolean((await loadInviteSmtpConfig()).config);
}

async function resolvePublicOrigin(): Promise<string> {
  if (env.DOSSIER_PUBLIC_URL) return env.DOSSIER_PUBLIC_URL;
  try {
    return await requestOrigin();
  } catch {
    return "http://localhost:3000";
  }
}

function readableSmtpError(error: unknown): string {
  const code = (error as { code?: string }).code;
  const responseCode = (error as { responseCode?: number }).responseCode;
  if (code === "EAUTH" || responseCode === 535) return "The SMTP server rejected the configured username or password.";
  if (code === "ETIMEDOUT" || code === "ECONNECTION" || code === "ESOCKET" || code === "EDNS") {
    return "Couldn't reach the configured SMTP server.";
  }
  if (code === "EENVELOPE") return "The SMTP server rejected the sender or recipient address.";
  return `The SMTP server refused the invitation email${responseCode ? ` (${responseCode})` : ""}.`;
}

const UNREADABLE_SMTP_ERROR =
  "The saved SMTP password can't be read, probably because DOSSIER_SECRET changed. Enter it again in Admin → Instance Settings.";

/**
 * Emails a one-time `/login/invite?token=...` invitation or reset link to `to` when
 * global SMTP settings or `DOSSIER_SMTP_*` are configured and `to` is a valid email address.
 * Never throws so user creation/reset still returns the copyable fallback link if delivery fails.
 */
export async function sendInviteEmail({
  to,
  name,
  invitePath,
  expiresAt,
  kind = "invite",
  transportFactory = nodemailer.createTransport,
}: {
  to: string;
  name?: string | null;
  invitePath: string;
  expiresAt: Date;
  kind?: "invite" | "reset";
  transportFactory?: typeof nodemailer.createTransport;
}): Promise<InviteEmailResult> {
  const recipient = to.trim();
  if (!isInviteEmailAddress(recipient)) {
    return { sent: false, reason: "not-email" };
  }
  const { config, view } = await loadInviteSmtpConfig();
  if (!config) {
    if (view.passState === "unreadable") {
      return { sent: false, reason: "failed", error: UNREADABLE_SMTP_ERROR };
    }
    return { sent: false, reason: "not-configured" };
  }

  const { host, port, user, pass, from } = config;
  const origin = await resolvePublicOrigin();
  const inviteUrl = `${origin.replace(/\/+$/, "")}${invitePath}`;
  const greetingName = name?.trim() && name.trim().toLowerCase() !== recipient.toLowerCase() ? name.trim() : "";
  const greeting = greetingName ? `Hi ${greetingName},` : "Hi,";
  const isReset = kind === "reset";
  const expiresLabel = isReset ? "in 1 hour" : `on ${expiresAt.toISOString().slice(0, 10)}`;
  const subject = isReset ? "Reset your Dossier password" : "Your Dossier invitation";
  const leadText = isReset
    ? "Someone requested a password reset for your Dossier account."
    : "You have been invited to Dossier.";
  const actionPrompt = isReset
    ? "Open the one-time link below to choose a new password and sign in:"
    : "Open the one-time link below to set your password and sign in:";
  const buttonLabel = isReset ? "Reset password" : "Accept invitation &amp; set password";

  const text = [
    greeting,
    "",
    leadText,
    actionPrompt,
    "",
    inviteUrl,
    "",
    `This one-time link expires ${expiresLabel}. If you didn't expect this email, you can safely ignore it.`,
  ].join("\n");

  const escapedUrl = inviteUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const escapedGreeting = greeting.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const html = [
    `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1c1917; max-width: 520px; line-height: 1.6;">`,
    `<p>${escapedGreeting}</p>`,
    `<p>${leadText} ${actionPrompt}</p>`,
    `<p style="margin: 24px 0;"><a href="${escapedUrl}" style="background: #1c1917; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 6px; display: inline-block; font-weight: 500;">${buttonLabel}</a></p>`,
    `<p style="font-size: 13px; color: #57534e;">Or copy and paste this link into your browser:<br><a href="${escapedUrl}" style="color: #1c1917; word-break: break-all;">${escapedUrl}</a></p>`,
    `<p style="font-size: 12px; color: #78716c;">This one-time link expires ${expiresLabel}. If you didn't request this, ignore this message.</p>`,
    `</div>`,
  ].join("");

  const transport = transportFactory({
    host,
    port,
    secure: port === 465,
    auth: user ? { user, pass } : undefined,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  });

  try {
    await transport.sendMail({
      from,
      to: recipient,
      subject,
      text,
      html,
      headers: { "X-Dossier-Event": isReset ? "user.password-reset" : "user.invite" },
    });
    return { sent: true };
  } catch (error) {
    logServerError("invite email", error);
    return { sent: false, reason: "failed", error: readableSmtpError(error) };
  } finally {
    transport.close();
  }
}

/** Sends a test email using the active invite/password-reset SMTP configuration. */
export async function sendTestInviteEmail({
  to,
  transportFactory = nodemailer.createTransport,
}: {
  to: string;
  transportFactory?: typeof nodemailer.createTransport;
}): Promise<InviteEmailResult> {
  const recipient = to.trim();
  if (!isInviteEmailAddress(recipient)) {
    return { sent: false, reason: "not-email" };
  }
  const { config, view } = await loadInviteSmtpConfig();
  if (!config) {
    if (view.passState === "unreadable") {
      return { sent: false, reason: "failed", error: UNREADABLE_SMTP_ERROR };
    }
    return { sent: false, reason: "not-configured" };
  }

  const { host, port, user, pass, from } = config;
  const origin = await resolvePublicOrigin();
  const transport = transportFactory({
    host,
    port,
    secure: port === 465,
    auth: user ? { user, pass } : undefined,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  });

  try {
    await transport.sendMail({
      from,
      to: recipient,
      subject: "Dossier SMTP test",
      text: `Invite and password-reset emails are working for your Dossier server (${origin}).`,
      headers: { "X-Dossier-Event": "admin.smtp-test" },
    });
    return { sent: true };
  } catch (error) {
    logServerError("invite smtp test", error);
    return { sent: false, reason: "failed", error: readableSmtpError(error) };
  } finally {
    transport.close();
  }
}
