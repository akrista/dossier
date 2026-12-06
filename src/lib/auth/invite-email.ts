import "server-only";

import nodemailer from "nodemailer";
import { z } from "zod";

import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { requestOrigin } from "@/lib/settings-views";

const TIMEOUT_MS = 15_000;
const emailAddressSchema = z.string().trim().email();

export type InviteEmailResult =
  | { sent: true }
  | { sent: false; reason: "not-configured" | "not-email" | "failed"; error?: string };

/** Whether `identifier` is a deliverable email address rather than a plain username (e.g. `"admin"`). */
export function isInviteEmailAddress(identifier: string): boolean {
  return emailAddressSchema.safeParse(identifier).success;
}

/** Whether instance-wide `DOSSIER_SMTP_*` variables are configured to send invitation emails. */
export function isSmtpConfigured(): boolean {
  return Boolean(env.DOSSIER_SMTP_HOST && (env.DOSSIER_SMTP_FROM || env.DOSSIER_SMTP_USER));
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

/**
 * Emails a one-time `/login/invite?token=...` invitation link to `to` when `DOSSIER_SMTP_*`
 * is configured and `to` is a valid email address. Never throws so user creation/reset still
 * returns the copyable fallback link if delivery fails.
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
  if (!isSmtpConfigured()) {
    return { sent: false, reason: "not-configured" };
  }

  const host = env.DOSSIER_SMTP_HOST!;
  const port = env.DOSSIER_SMTP_PORT ?? 587;
  const user = env.DOSSIER_SMTP_USER;
  const pass = env.DOSSIER_SMTP_PASS ?? "";
  const from = env.DOSSIER_SMTP_FROM ?? user!;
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
