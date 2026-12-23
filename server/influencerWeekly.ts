/**
 * Weekly influencer email: every Monday morning (UK) each active influencer gets their week: orders made with their code, what they
 * earned, their balance, and a one-click route to cash out. People can stop it with one click (link in the email) or in their dashboard.
 *
 * Who gets one: anyone with activity this week, money pending/available/requested, or who joined in the last 28 days (a nudge to get going).
 * Everyone else is skipped, so nobody is mailed an empty report.
 */
import crypto from "crypto";
import type { Express, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { sendEmail } from "./email";
import { influencerOverview, MIN_CASHOUT } from "./influencerProgram";

const SITE = "https://1strep.com";
const GOLD = "#C9A84C";
const gbp = (n: any) => `£${Number(n || 0).toFixed(2)}`;
const esc = (s: any) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
const dShort = (d: any) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });

const secret = () => (process.env.SESSION_SECRET || "1strep-influencer-weekly") + ":weekly-email";
export const weeklyToken = (profileId: string) => crypto.createHmac("sha256", secret()).update(profileId).digest("base64url").slice(0, 32);
const tokenOk = (profileId: string, t: string) => { try { const a = Buffer.from(weeklyToken(profileId)), b = Buffer.from(String(t || "")); return a.length === b.length && crypto.timingSafeEqual(a, b); } catch { return false; } };
export const stopUrl = (profileId: string) => `${SITE}/api/influencer/weekly-email/stop?p=${encodeURIComponent(profileId)}&t=${weeklyToken(profileId)}`;

const STATE: Record<string, string> = { pending: "Pending", available: "Available", requested: "Cash-out requested", paid: "Paid", reversed: "Cancelled", review: "Under review" };

export interface WeeklyEmail { to: string; subject: string; html: string; text: string; stats: { orders: number; earned: number; sales: number }; skip: boolean; profileId: string }

/** Builds the email for one influencer. `skip` is true when there is nothing worth sending. */
export async function buildWeeklyEmail(profileId: string): Promise<WeeklyEmail | null> {
  const p: any = (await db.execute(sql`SELECT ap.id, ap.user_id, ap.joined_at, u.first_name, u.email FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id WHERE ap.id = ${profileId}`)).rows[0];
  if (!p) return null;
  const o: any = await influencerOverview(p.user_id);
  if (!o) return null;
  const weekAgo = Date.now() - 7 * 864e5;
  const week = o.sales.filter((s: any) => new Date(s.date).getTime() >= weekAgo && s.state !== "reversed" && s.state !== "review");
  const earned = Math.round(week.reduce((n: number, s: any) => n + s.commission, 0) * 100) / 100;
  const sales = Math.round(week.reduce((n: number, s: any) => n + s.orderValue, 0) * 100) / 100;
  const e = o.earnings;
  const hasMoney = e.pending + e.available + e.requested > 0.004;
  const isNew = Date.now() - new Date(p.joined_at).getTime() < 28 * 864e5;
  const skip = week.length === 0 && !hasMoney && !isNew && !(o.payouts || []).some((x: any) => x.processedAt && new Date(x.processedAt).getTime() >= weekAgo);
  const first = esc(p.first_name || "there");
  const range = `${dShort(weekAgo)} to ${dShort(Date.now())}`;
  const pct = Math.min(100, Math.round((e.available / MIN_CASHOUT) * 100));
  const toGo = Math.max(0, MIN_CASHOUT - e.available);
  const dash = `${SITE}/athlete/dashboard`;

  const tile = (label: string, value: string, accent = false) => `<td width="33%" style="padding:6px"><div style="background:#0b0b0b;border:1px solid #2a2a2a;padding:14px 8px;text-align:center"><div style="color:#9a9a9a;font-size:11px;letter-spacing:1px;text-transform:uppercase">${label}</div><div style="color:${accent ? "#34d399" : "#ffffff"};font-size:22px;font-weight:800;margin-top:4px">${value}</div></div></td>`;
  const orderRows = week.slice(0, 12).map((s: any) => {
    const prods = (s.items || []).map((i: any) => `${i.quantity} &times; ${esc(i.name)}${i.size ? ` <span style="color:#9a9a9a">(${esc([i.size, i.color].filter(Boolean).join(", "))})</span>` : ""}`).join("<br>") || "<span style=\"color:#9a9a9a\">Order</span>";
    return `<tr><td style="padding:10px 8px;border-top:1px solid #2a2a2a;color:#cfcfcf;font-size:13px;vertical-align:top;white-space:nowrap">${dShort(s.date)}<br><span style="color:#777;font-size:11px">${esc(s.orderNumber)}</span></td><td style="padding:10px 8px;border-top:1px solid #2a2a2a;color:#eee;font-size:13px;vertical-align:top">${prods}<br><span style="color:#777;font-size:11px">${esc(s.customer)} saved ${gbp(s.discount)}</span></td><td style="padding:10px 8px;border-top:1px solid #2a2a2a;text-align:right;vertical-align:top;font-size:14px;font-weight:700;color:#fff;white-space:nowrap">${gbp(s.commission)}<br><span style="color:#9a9a9a;font-size:11px;font-weight:400">${STATE[s.state] || s.state}</span></td></tr>`;
  }).join("");
  const more = week.length > 12 ? `<tr><td colspan="3" style="padding:10px 8px;border-top:1px solid #2a2a2a;color:#9a9a9a;font-size:12px">...and ${week.length - 12} more. See them all in your dashboard.</td></tr>` : "";

  let cta: string;
  if (o.openPayout) cta = `<p style="color:#7dd3fc;font-size:14px;margin:0 0 4px">Your cash-out of ${gbp(o.openPayout.amount)} is on its way. We will email you when it is paid.</p>`;
  else if (o.canCashOut) cta = `<a href="${dash}?cashout=1" style="display:inline-block;background:${GOLD};color:#0b0b0b;text-decoration:none;font-weight:800;font-size:15px;padding:14px 28px">Cash out ${gbp(e.available)} to PayPal &rarr;</a><p style="color:#9a9a9a;font-size:12px;margin:10px 0 0">One click in your dashboard. We pay by PayPal.</p>`;
  else cta = `<div style="background:#0b0b0b;border:1px solid #2a2a2a;height:10px"><div style="background:${GOLD};height:10px;width:${pct}%"></div></div><p style="color:#cfcfcf;font-size:13px;margin:10px 0 0">${e.available > 0.004 ? `${gbp(toGo)} to go until you can cash out.` : `You can cash out once ${gbp(MIN_CASHOUT)} of your earnings is available.`}${e.nextReleaseAt && e.pending > 0 ? ` Your next earnings unlock on ${dShort(e.nextReleaseAt)}.` : ""}</p>`;

  const intro = week.length ? `Here is your week with 1stRep (${range}).` : isNew && !hasMoney ? `You have not had a sale yet. Share your code <strong style="color:#fff">${esc(o.code.code)}</strong> and your first order will appear here.` : `No new orders this week (${range}), but here is where you stand.`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;background:#0b0b0b;padding:20px 10px"><div style="max-width:600px;margin:0 auto;background:#151515;border:1px solid #2a2a2a">
  <div style="padding:22px 26px;border-bottom:1px solid #2a2a2a"><div style="color:${GOLD};font-size:11px;letter-spacing:3px;text-transform:uppercase;font-weight:700">1stRep &middot; Influencer weekly</div>
  <h1 style="margin:8px 0 0;color:#fff;font-size:24px">Hi ${first}</h1><p style="color:#bdbdbd;font-size:14px;line-height:1.6;margin:8px 0 0">${intro}</p></div>
  <div style="padding:18px 20px 4px"><table width="100%" cellpadding="0" cellspacing="0"><tr>${tile("Orders", String(week.length))}${tile("Sales", gbp(sales))}${tile("You earned", gbp(earned), true)}</tr></table></div>
  ${week.length ? `<div style="padding:8px 26px 4px"><div style="color:${GOLD};font-size:11px;letter-spacing:2px;text-transform:uppercase;font-weight:700;margin:8px 0 4px">This week's orders</div><table width="100%" cellpadding="0" cellspacing="0">${orderRows}${more}</table></div>` : ""}
  <div style="padding:14px 26px"><div style="color:${GOLD};font-size:11px;letter-spacing:2px;text-transform:uppercase;font-weight:700;margin-bottom:8px">Your balance</div>
  <table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;color:#ddd"><tr><td style="padding:5px 0">Available to cash out</td><td align="right" style="font-weight:700;color:#34d399">${gbp(e.available)}</td></tr><tr><td style="padding:5px 0">Pending (confirmed after ${14} days)</td><td align="right">${gbp(e.pending)}</td></tr><tr><td style="padding:5px 0">Already paid to you</td><td align="right">${gbp(e.paid)}</td></tr><tr><td style="padding:5px 0;border-top:1px solid #2a2a2a">1stRep credit to spend</td><td align="right" style="border-top:1px solid #2a2a2a;color:${GOLD};font-weight:700">${gbp(o.credit.balance)}</td></tr></table></div>
  <div style="padding:8px 26px 26px;text-align:center">${cta}<p style="margin:18px 0 0"><a href="${dash}" style="color:${GOLD};font-size:13px">Open my dashboard</a></p>
  <p style="color:#777;font-size:12px;margin:14px 0 0">Your code <strong style="color:#bbb">${esc(o.code.code)}</strong>: your audience gets ${o.code.customerPct}% off and you earn ${o.code.commissionPct}%. You can change the split any time.</p></div>
  <div style="padding:14px 26px;border-top:1px solid #2a2a2a;color:#666;font-size:11px;line-height:1.6">You are getting this because you are part of the 1stRep Influencer Programme. <a href="${stopUrl(profileId)}" style="color:#999">Stop these weekly emails</a>.</div>
  </div></div>`;
  const text = `Hi ${p.first_name || "there"},\n\n${week.length} order(s) this week, ${gbp(sales)} in sales, you earned ${gbp(earned)}.\nAvailable to cash out: ${gbp(e.available)} | Pending: ${gbp(e.pending)} | Paid: ${gbp(e.paid)} | Credit: ${gbp(o.credit.balance)}\n${o.canCashOut ? `Cash out here: ${dash}?cashout=1\n` : `${gbp(toGo)} to go until you can cash out.\n`}Dashboard: ${dash}\nStop these emails: ${stopUrl(profileId)}`;
  const subject = week.length ? `Your 1stRep week: ${week.length} order${week.length === 1 ? "" : "s"}, ${gbp(earned)} earned` : o.canCashOut ? `You can cash out ${gbp(e.available)} from 1stRep` : "Your 1stRep influencer update";
  return { to: p.email, subject, html, text, stats: { orders: week.length, earned, sales }, skip, profileId };
}

export async function sendWeeklyTo(profileId: string, toOverride?: string): Promise<{ sent: boolean; skipped?: boolean; subject?: string }> {
  const m = await buildWeeklyEmail(profileId);
  if (!m) return { sent: false };
  if (m.skip && !toOverride) return { sent: false, skipped: true };
  const ok = await sendEmail(toOverride || m.to, toOverride ? `[Preview] ${m.subject}` : m.subject, m.html, { headers: { "List-Unsubscribe": `<${stopUrl(profileId)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
  return { sent: ok, subject: m.subject };
}

/** Sends this week's emails to everyone due. Each influencer is claimed first, so a restart or a second run never sends twice in a week. */
export async function sendDueWeeklyEmails(): Promise<{ sent: number; skipped: number; failed: number }> {
  const due = (await db.execute(sql`SELECT id FROM athlete_profiles WHERE is_active = TRUE AND NOT weekly_email_optout AND (last_weekly_email_at IS NULL OR last_weekly_email_at < NOW() - INTERVAL '6 days') ORDER BY joined_at`)).rows as any[];
  let sent = 0, skipped = 0, failed = 0;
  for (const d of due) {
    const claimed: any = (await db.execute(sql`UPDATE athlete_profiles SET last_weekly_email_at = NOW() WHERE id = ${d.id} AND NOT weekly_email_optout AND (last_weekly_email_at IS NULL OR last_weekly_email_at < NOW() - INTERVAL '6 days') RETURNING id`)).rows[0];
    if (!claimed) continue;
    try {
      const r = await sendWeeklyTo(d.id);
      if (r.skipped) skipped++; else if (r.sent) sent++; else failed++;
    } catch (e: any) { failed++; console.error("[InfluencerWeekly] failed for", d.id, e?.message || e); }
    await new Promise((x) => setTimeout(x, 1100));
  }
  if (sent || failed) console.log(`📬 Influencer weekly emails: ${sent} sent, ${skipped} skipped, ${failed} failed`);
  return { sent, skipped, failed };
}

const ukParts = () => {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", hour: "2-digit", hour12: false }).formatToParts(new Date());
  return { day: f.find((x) => x.type === "weekday")!.value, hour: Number(f.find((x) => x.type === "hour")!.value) % 24 };
};

export function startInfluencerWeeklyScheduler() {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    const { day, hour } = ukParts();
    if (day !== "Mon" || hour < 8 || hour > 10) return; // Monday 08:00-10:59 UK
    busy = true;
    try { await sendDueWeeklyEmails(); } catch (e: any) { console.error("[InfluencerWeekly] tick failed:", e?.message || e); } finally { busy = false; }
  };
  setInterval(tick, 10 * 60 * 1000);
  setTimeout(tick, 2 * 60 * 1000);
  console.log("📬 Influencer weekly email scheduler started (Mondays, 08:00 UK)");
}

export function registerInfluencerWeeklyRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  // one-click stop from the email (no login needed; the link is signed)
  app.get("/api/influencer/weekly-email/stop", async (req, res) => {
    const p = String(req.query.p || ""), t = String(req.query.t || "");
    const page = (title: string, msg: string) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:Arial,sans-serif;background:#0b0b0b;color:#eee;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="max-width:420px;padding:28px;text-align:center"><h2 style="color:#C9A84C">${title}</h2><p style="line-height:1.6">${msg}</p><p><a style="color:#C9A84C" href="/athlete/dashboard">Open my dashboard</a></p></div></body>`;
    if (!p || !tokenOk(p, t)) return res.status(400).send(page("That link is not valid", "Please use the link in your latest email, or switch the weekly email off in your dashboard."));
    await db.execute(sql`UPDATE athlete_profiles SET weekly_email_optout = TRUE WHERE id = ${p}`);
    res.send(page("No more weekly emails", "You will not get the weekly influencer email any more. You can switch it back on in your dashboard whenever you like. Emails about your cash-outs will still be sent."));
  });
  app.patch("/api/influencer/weekly-email", auth, async (req: any, res) => {
    const on = !!req.body?.enabled;
    const r: any = (await db.execute(sql`UPDATE athlete_profiles SET weekly_email_optout = ${!on} WHERE user_id = ${req.user.id} AND is_active = TRUE RETURNING id`)).rows[0];
    if (!r) return res.status(403).json({ error: "Not an influencer" });
    res.json({ success: true, enabled: on });
  });
  // admin: look at it, or send a preview to yourself (never to the influencer)
  app.get("/api/admin/influencers/:id/weekly-email-preview", auth, admin, async (req, res) => {
    const m = await buildWeeklyEmail(req.params.id);
    if (!m) return res.status(404).send("Not found");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(`<!-- subject: ${esc(m.subject)} | would be sent to ${esc(m.to)} | ${m.skip ? "SKIPPED (nothing to report)" : "would be sent"} -->` + m.html);
  });
  app.post("/api/admin/influencers/:id/weekly-email-test", auth, admin, async (req: any, res) => {
    const to = String(req.user?.email || "");
    if (!to.includes("@")) return res.status(400).json({ error: "Your admin account has no email address" });
    const r = await sendWeeklyTo(req.params.id, to);
    res.status(r.sent ? 200 : 500).json({ ...r, to });
  });
}
