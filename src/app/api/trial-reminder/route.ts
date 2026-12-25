import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin as supabase } from "@/lib/supabase-admin";
import { resend } from "@/lib/resend";
import { isCronAuthorized } from "../../../lib/cron-auth";
import { planById } from "../../../lib/plans";

interface TrialReminderUser {
  email?: string | null;
  name?: string | null;
}

interface TrialReminderRow {
  user_id: string;
  trial_start: string;
  users?: TrialReminderUser | null;
}

// Price shown in reminders is read from src/lib/plans.ts (the QRON
// subscription), never typed in. "$29/mo" and an EARLYBIRD20 code used to be
// hardcoded here; neither existed in the catalogue.
function qronFromPrice(): string {
  const plan = planById("qron_launch");
  return plan ? `$${plan.price}${plan.price_suffix ?? ""}` : "";
}

// Called daily by Vercel cron or n8n
// Sends reminder emails to trial users at day 10 and day 13
export async function GET(req: NextRequest) {
  // isCronAuthorized fails closed: with CRON_SECRET unset, the old string
  // compare accepted the literal header "Bearer undefined".
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const day10Start = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
  const day10End = new Date(day10Start.getTime() + 24 * 60 * 60 * 1000);
  const day13Start = new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000);
  const day13End = new Date(day13Start.getTime() + 24 * 60 * 60 * 1000);

  const { data: day10Users } = await supabase
    .from("subscriptions")
    .select("user_id, trial_start, users(email, name)")
    .eq("status", "trialing")
    .gte("trial_start", day10Start.toISOString())
    .lt("trial_start", day10End.toISOString());

  const { data: day13Users } = await supabase
    .from("subscriptions")
    .select("user_id, trial_start, users(email, name)")
    .eq("status", "trialing")
    .gte("trial_start", day13Start.toISOString())
    .lt("trial_start", day13End.toISOString());

  let sent = 0;

  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const day10Rows = (day10Users ?? []) as TrialReminderRow[];
  const day13Rows = (day13Users ?? []) as TrialReminderRow[];

  for (const user of day10Rows) {
    const email = user.users?.email;
    const name = esc(user.users?.name || "there");
    if (!email) continue;
    await resend.emails
      .send({
        from: "QRON <noreply@qron.space>",
        to: email,
        subject: "4 days left on your QRON Pro trial",
        html: `<h2>Hi ${name},</h2><p>You have <strong>4 days left</strong> on your QRON Pro trial. Here's what you've been able to do so far:</p><ul><li>Create AI-styled QR codes</li><li>Track scan analytics</li><li>Use custom redirect domains</li></ul><p>To keep all these features after your trial ends, <a href="https://authichain.com/pricing">upgrade to Pro now</a> ${qronFromPrice() ? ` — starting at ${qronFromPrice()}` : ""}.</p><p>Questions? Just reply to this email.</p>`,
      })
      .catch(() => {});
    sent++;
  }

  for (const user of day13Rows) {
    const email = user.users?.email;
    const name = esc(user.users?.name || "there");
    if (!email) continue;
    await resend.emails
      .send({
        from: "QRON <noreply@qron.space>",
        to: email,
        subject: "Your QRON trial ends tomorrow — keep your QR codes",
        html: `<h2>Hi ${name},</h2><p>Your QRON Pro trial ends <strong>tomorrow</strong>. After that, you'll lose access to:</p><ul><li>AI-generated QR art styles</li><li>Scan analytics &amp; heatmaps</li><li>Custom redirect domains</li><li>Bulk export</li></ul><p><a href="https://authichain.com/pricing" style="background:#6366f1;color:white;padding:12px 24px;border-radius:6px;text-decoration:none;display:inline-block;">Upgrade Now${qronFromPrice() ? ` — from ${qronFromPrice()}` : ""}</a></p>`,
      })
      .catch(() => {});
    sent++;
  }

  return NextResponse.json({
    success: true,
    day10_reminders: day10Rows.length,
    day13_reminders: day13Rows.length,
    total_sent: sent,
    run_at: now.toISOString(),
  });
}
