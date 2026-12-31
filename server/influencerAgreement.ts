/**
 * Influencer agreement: two-step approval.
 *
 *   1. Admin PRE-APPROVES an application (scores the five areas 0-2 and records the evidence).
 *      The applicant gets an email asking them to log in, review and sign the agreement. No credit, code or profile exists yet.
 *   2. The applicant logs in (authenticated), ticks five confirmations and types their name. A fixed copy of the agreement,
 *      the confirmations, the accounts, the time and their IP are stored, they are emailed a copy, and the team is notified.
 *   3. Admin gives FINAL approval. Only now is the profile, code and £100 spend-only credit created (existing approval code in routes.ts).
 *
 * The whole thing stays OFF until an agreement version is saved as "live" in Admin > Influencer Applications. While it is off,
 * approvals work exactly as before. Once it is live, final approval is refused for anyone who has not signed.
 * The agreement text is edited in the admin panel (versioned; every signature keeps the exact text that was signed).
 */
import type { Express, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { sendEmail } from "./email";

const SITE = "https://1strep.com";
const TEAM_EMAIL = "info@1strep.com";
export const AREAS: { key: string; label: string }[] = [
  { key: "audience", label: "Audience relevance" },
  { key: "engagement", label: "Genuine engagement" },
  { key: "storytelling", label: "Original product storytelling" },
  { key: "advertising", label: "Responsible advertising" },
  { key: "reliability", label: "Reliability" },
];
export const PASS_MARK = 7;

export const DEFAULT_CONFIRMATIONS = [
  "I am 18 or over and I live in the United Kingdom.",
  "I own or control every social account I listed in my application, and I have no agreement that conflicts with this one.",
  "I have read this agreement, the privacy notice and the current brand pack, and I agree to them.",
  "I will label every promotion clearly as an advert (for example #ad) and follow the UK advertising rules.",
  "I understand my credit is spend-only on 1stRep products, that cash-outs follow the payout rules in this agreement, and that nothing is released until 1stRep gives final approval.",
];

/** Starting point for the admin to edit with their solicitor. NOT legal advice; items in [square brackets] must be confirmed. */
export const DRAFT_TEMPLATE = `1STREP INFLUENCER PROGRAMME AGREEMENT (DRAFT: needs UK solicitor review before use)

1. Who this agreement is between
This agreement is between [1st Rep Ltd, company number and registered address] ("1stRep") and the person named in the signature ("you").

2. The programme
You are joining the 1stRep Influencer Programme to promote 1stRep products to your own audience. You are an independent creator, not an employee or worker of 1stRep. [Solicitor to confirm status.]

3. Your starter credit
On final approval and once this agreement is signed, 1stRep adds £100 of credit to your 1stRep account. The credit can only be spent on 1stRep products at checkout. It cannot be exchanged for cash. [Confirm: what happens to unused credit if you leave.]

4. Who can join
You must be 18 or over, live in the United Kingdom and own the social accounts you listed. You must tell us about any agreement that competes with this one.

5. What we ask you to do
Every 30 days you will publish at least one post or Reel and two Stories featuring 1stRep products, in your own words and style. We will review your first promotion before it is published.

6. Advertising rules
Every promotion must be clearly labelled as an advert (for example #ad), be honest about the products, and follow the UK advertising rules (ASA and CMA). Do not make claims we have not approved. Keep your content safe and lawful.

7. Your content and our licence
You keep ownership of your content. You give 1stRep a licence to reuse the content you create for 1stRep on its own channels for 12 months from posting. Paid advertising use is only with your separate opt-in.

8. Your personal code
You get one personal discount code. You choose how the 25% pool is split between a discount for your audience and your commission (for example 10% off for your audience and 15% for you).

9. Honest use of the code
Do not use your own code for your own orders, post it on coupon sites, or give it to businesses without our written permission.

10. Commission
1stRep sets aside 25% of the goods value of every sale made with your code [confirm: VAT treatment and how stacking with other offers works]. The part you do not give to your audience is your commission.

11. When commission is paid
Commission is pending for 14 days (the returns window), then becomes available. It is reversed if the order is cancelled or refunded. [Confirm: payout timing and final payments below the cash-out threshold.]

12. Cash-out
Once £100 or more is available you can ask for a cash-out, which 1stRep pays to your chosen account. [Confirm tax responsibilities.]

13. Returns and cancellations
If a customer returns goods or cancels, the related commission is reversed. [Confirm customer cancellation rights wording.]

14. Ending this agreement
Either side can end this agreement by giving 7 days' written notice. If either side breaks the agreement, the other can ask for it to be put right within 7 days, and if it is not, can end the agreement. When it ends we close your code, settle what is owed and remove 1stRep content from your accounts within [a reasonable period to confirm].

15. Your information
We use your information as described in our privacy notice at ${SITE}/privacy-policy.

16. Law
This agreement is governed by the law of England and Wales.`;

const money = (n: any) => `£${Number(n || 0).toFixed(2)}`;
const esc = (s: any) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
const shell = (title: string, body: string) => `<div style="font-family:Arial,sans-serif;background:#0b0b0b;padding:24px"><div style="max-width:600px;margin:0 auto;background:#151515;border:1px solid #2a2a2a;padding:28px;color:#eee;line-height:1.6">
  <div style="color:#fff;font-size:11px;letter-spacing:3px;text-transform:uppercase;font-weight:700">1stRep Influencer Programme</div>
  <h2 style="margin:10px 0 16px;color:#fff">${title}</h2>${body}<p style="color:#777;font-size:12px;margin-top:24px">1stRep &middot; 1strep.com</p></div></div>`;
const button = (text: string, url: string) => `<p style="margin:22px 0"><a href="${url}" style="display:inline-block;background:#fff;color:#000;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:3px">${esc(text)}</a></p>`;
// "José O'Neil-Smith" and "jose oneil smith" are the same signature.
const norm = (s: string) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s'’.\-]/g, "");
/** Notes such as "[confirm: VAT treatment]" still left in the agreement text. */
export const unfinishedNotes = (body: string): string[] => String(body || "").match(/\[[^\]\n]{3,}\]/g) || [];

async function sendSignEmail(appRow: any, v: any, isNewAccount: boolean): Promise<boolean> {
  const email = String(appRow.email).trim();
  const loginUrl = `${SITE}/influencer-login?redirect=${encodeURIComponent("/influencer-agreement")}`;
  const pwUrl = `${SITE}/forgot-password?email=${encodeURIComponent(email)}`;
  const first = esc(String(appRow.full_name || "").trim().split(" ")[0] || "there");
  return sendEmail(email, "You're pre-approved: please review and sign your 1stRep agreement", shell("You're pre-approved", `<p>Hi ${first},</p>
    <p>Thank you for applying to the 1stRep Influencer Programme. We would like to take you forward. There is one more step before your account goes live: please read and sign the agreement.</p>
    ${isNewAccount ? `<p><strong>1. Set your password.</strong> We have created a 1stRep account for <strong>${esc(email)}</strong>.</p>${button("Set my password", pwUrl)}<p><strong>2. Review and sign.</strong> Then come back to this email and press the button below:</p>` : `<p><strong>Review and sign.</strong> Log in with your existing 1stRep account (<strong>${esc(email)}</strong>) and sign:</p>`}
    ${button("Review and sign the agreement", loginUrl)}
    <p>Once you have signed, we will review it and complete your approval. Your £100 credit and your personal code are released after that final approval.</p>
    <p>Questions? Reply to this email or write to <a href="mailto:${esc(v.contact_email)}" style="color:#fff">${esc(v.contact_email)}</a>.</p>`))
    .catch((e) => { console.error("[Agreement] pre-approval email failed:", e?.message || e); return false; });
}

export async function ensureAgreementTables() {
  await db.execute(sql`ALTER TABLE athlete_applications ADD COLUMN IF NOT EXISTS preapproved_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS preapproved_by TEXT, ADD COLUMN IF NOT EXISTS assessment JSONB, ADD COLUMN IF NOT EXISTS agreement_signed_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS date_of_birth DATE`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS influencer_agreement_versions (
    id SERIAL PRIMARY KEY, version_label TEXT NOT NULL, contracting_entity TEXT NOT NULL, contact_email TEXT NOT NULL, body TEXT NOT NULL,
    confirmations JSONB NOT NULL, active BOOLEAN NOT NULL DEFAULT FALSE, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS influencer_agreement_signatures (
    id SERIAL PRIMARY KEY, application_id TEXT NOT NULL, user_id TEXT NOT NULL, version_id INT NOT NULL, version_label TEXT NOT NULL,
    agreement_body TEXT NOT NULL, contracting_entity TEXT, confirmations JSONB NOT NULL, typed_name TEXT NOT NULL, accounts JSONB,
    ip TEXT, user_agent TEXT, signed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS influencer_agreement_sig_app_idx ON influencer_agreement_signatures (application_id)`);
}

async function activeVersion(): Promise<any | null> {
  const r = (await db.execute(sql`SELECT * FROM influencer_agreement_versions WHERE active = TRUE ORDER BY id DESC LIMIT 1`)).rows as any[];
  return r[0] || null;
}

/** required = the agreement is live; signed = this application has a signature on file. */
export async function signingGate(applicationId: string): Promise<{ required: boolean; signed: boolean; preApproved: boolean }> {
  const v = await activeVersion();
  if (!v) return { required: false, signed: false, preApproved: false };
  const s = (await db.execute(sql`SELECT (SELECT count(*) FROM influencer_agreement_signatures WHERE application_id = ${applicationId})::int AS n, status FROM athlete_applications WHERE id = ${applicationId}`)).rows as any[];
  return { required: true, signed: (s[0]?.n || 0) > 0, preApproved: s[0]?.status === "pre_approved" };
}

/** Users who may log in to the agreement page even though they have no influencer profile yet. */
export async function hasPreApprovedApplication(email: string): Promise<boolean> {
  const r = (await db.execute(sql`SELECT 1 FROM athlete_applications WHERE lower(email) = lower(${email}) AND status = 'pre_approved' LIMIT 1`)).rows;
  return r.length > 0;
}

const uid = (req: any): string | null => req.user?.id || req.session?.userId || null;
const clientIp = (req: any) => String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim().slice(0, 64);

async function notifyTeam(subject: string, title: string, bodyHtml: string, message: string, extraTo?: string) {
  try {
    await db.execute(sql`INSERT INTO admin_notifications (type, title, message, link, is_read) VALUES ('athlete_application', ${title}, ${message}, '/admin/athletes', false)`);
  } catch (e: any) { console.warn("[Agreement] admin notification failed:", e?.message || e); }
  const to = Array.from(new Set([TEAM_EMAIL, (extraTo || "").trim()].filter(Boolean)));
  for (const t of to) { try { await sendEmail(t, subject, shell(title, bodyHtml)); } catch (e: any) { console.warn("[Agreement] team email failed:", e?.message || e); } }
}

export function registerInfluencerAgreementRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  // ───────── admin: the agreement text itself ─────────
  app.get("/api/admin/influencer-agreement", auth, admin, async (_req, res) => {
    try {
      const v = await activeVersion();
      const versions = (await db.execute(sql`SELECT id, version_label, active, created_at FROM influencer_agreement_versions ORDER BY id DESC LIMIT 10`)).rows;
      res.json({ active: v, unfinished: unfinishedNotes(v?.body), versions, areas: AREAS, passMark: PASS_MARK, defaults: { body: DRAFT_TEMPLATE, confirmations: DEFAULT_CONFIRMATIONS, contactEmail: TEAM_EMAIL } });
    } catch (e: any) { res.status(500).json({ error: e?.message || "Could not load" }); }
  });

  app.put("/api/admin/influencer-agreement", auth, admin, async (req: any, res) => {
    try {
      const b = req.body || {};
      const label = String(b.versionLabel || "").trim(), entity = String(b.contractingEntity || "").trim(), email = String(b.contactEmail || "").trim(), body = String(b.body || "").trim();
      const conf = (Array.isArray(b.confirmations) ? b.confirmations : []).map((c: any) => String(c || "").trim()).filter(Boolean);
      if (!label || !entity || !/^\S+@\S+\.\S+$/.test(email) || body.length < 200) return res.status(400).json({ error: "Fill in the version name, the contracting business, a contact email and the agreement text." });
      if (conf.length !== 5) return res.status(400).json({ error: "There must be exactly five confirmations." });
      const makeLive = b.makeLive === true;
      if (makeLive) await db.execute(sql`UPDATE influencer_agreement_versions SET active = FALSE WHERE active = TRUE`);
      const r = (await db.execute(sql`INSERT INTO influencer_agreement_versions (version_label, contracting_entity, contact_email, body, confirmations, active, created_by)
        VALUES (${label}, ${entity}, ${email}, ${body}, ${JSON.stringify(conf)}::jsonb, ${makeLive}, ${uid(req)}) RETURNING id`)).rows as any[];
      res.json({ success: true, id: r[0].id, live: makeLive });
    } catch (e: any) { res.status(500).json({ error: e?.message || "Could not save" }); }
  });

  app.post("/api/admin/influencer-agreement/switch-off", auth, admin, async (_req, res) => {
    try { await db.execute(sql`UPDATE influencer_agreement_versions SET active = FALSE WHERE active = TRUE`); res.json({ success: true }); }
    catch (e: any) { res.status(500).json({ error: e?.message || "Failed" }); }
  });

  // ───────── admin: step 1, pre-approve ─────────
  app.post("/api/admin/athlete-applications/:id/pre-approve", auth, admin, async (req: any, res) => {
    try {
      const v = await activeVersion();
      if (!v) return res.status(400).json({ error: "Save the agreement and make it live first (Influencer Applications > Agreement)." });
      const left = unfinishedNotes(v.body);
      if (left.length && req.body?.sendUnfinished !== true) return res.status(409).json({ error: `The agreement still has ${left.length} unfinished note(s): ${left.join(" ")}. Edit the agreement, or tick the box to send it anyway.` });
      const id = req.params.id;
      const appRow = ((await db.execute(sql`SELECT * FROM athlete_applications WHERE id = ${id}`)).rows as any[])[0];
      if (!appRow) return res.status(404).json({ error: "Application not found" });
      if (appRow.status !== "pending") return res.status(400).json({ error: `This application is already ${String(appRow.status).replace("_", "-")}.` });

      const scores = req.body?.scores || {}, evidence = req.body?.evidence || {};
      let total = 0, anyZero = false;
      for (const a of AREAS) {
        const n = Number(scores[a.key]);
        if (![0, 1, 2].includes(n)) return res.status(400).json({ error: `Score "${a.label}" 0, 1 or 2.` });
        total += n; if (n === 0) anyZero = true;
        if (String(evidence[a.key] || "").trim().length < 2) return res.status(400).json({ error: `Add a line of evidence for "${a.label}".` });
      }
      const passes = total >= PASS_MARK && !anyZero;
      const overrideReason = String(req.body?.overrideReason || "").trim();
      if (!passes && overrideReason.length < 5) return res.status(409).json({ error: `Score ${total}/10${anyZero ? " with a zero" : ""} is below the pass mark (${PASS_MARK}/10, no zero). Add a reason to pre-approve anyway.`, needsOverride: true });

      // account: create a login (no profile, no credit yet)
      const email = String(appRow.email).trim();
      const existing = ((await db.execute(sql`SELECT id FROM users WHERE lower(email) = lower(${email})`)).rows as any[])[0];
      let isNewAccount = false;
      if (!existing) {
        const crypto = await import("crypto"); const bcrypt = await import("bcryptjs");
        const hashed = await bcrypt.hash(crypto.randomBytes(18).toString("hex"), 10);
        const parts = String(appRow.full_name || "").trim().split(/\s+/);
        await db.execute(sql`INSERT INTO users (email, first_name, last_name, password, role, is_verified) VALUES (${email}, ${parts[0] || ""}, ${parts.slice(1).join(" ")}, ${hashed}, 'customer', true)`);
        isNewAccount = true;
      }
      const reviewer = ((await db.execute(sql`SELECT trim(coalesce(first_name,'') || ' ' || coalesce(last_name,'')) AS n FROM users WHERE id = ${uid(req)}`)).rows as any[])[0]?.n || "Admin";
      const assessment = { isNewAccount, scores, evidence, total, passMark: PASS_MARK, passes, overrideReason: passes ? null : overrideReason, reviewer, date: new Date().toISOString() };
      await db.execute(sql`UPDATE athlete_applications SET status = 'pre_approved', preapproved_at = NOW(), preapproved_by = ${uid(req)}, assessment = ${JSON.stringify(assessment)}::jsonb,
        notes = ${String(req.body?.notes || "").trim() || null}, reviewed_at = NOW(), reviewed_by = ${uid(req)} WHERE id = ${id}`);

      const emailed = await sendSignEmail(appRow, v, isNewAccount);
      res.json({ success: true, total, passes, isNewAccount, emailed });
    } catch (e: any) { console.error("[Agreement] pre-approve error:", e?.message || e); res.status(500).json({ error: "Could not pre-approve" }); }
  });

  // admin: send the "please sign" email again (lost, or in spam)
  app.post("/api/admin/athlete-applications/:id/resend-agreement-email", auth, admin, async (req, res) => {
    try {
      const v = await activeVersion();
      if (!v) return res.status(400).json({ error: "The agreement is switched off." });
      const appRow = ((await db.execute(sql`SELECT * FROM athlete_applications WHERE id = ${req.params.id}`)).rows as any[])[0];
      if (!appRow || appRow.status !== "pre_approved" || appRow.agreement_signed_at) return res.status(400).json({ error: "This applicant is not waiting to sign." });
      const emailed = await sendSignEmail(appRow, v, appRow.assessment?.isNewAccount === true);
      if (!emailed) return res.status(502).json({ error: "The email could not be sent. Please try again in a few minutes." });
      res.json({ success: true });
    } catch (e: any) { console.error("[Agreement] resend error:", e?.message || e); res.status(500).json({ error: "Could not send the email" }); }
  });

  // admin: the signed copy for one application
  app.get("/api/admin/athlete-applications/:id/agreement", auth, admin, async (req, res) => {
    try {
      const s = ((await db.execute(sql`SELECT version_label, agreement_body, contracting_entity, confirmations, typed_name, accounts, ip, signed_at FROM influencer_agreement_signatures WHERE application_id = ${req.params.id} ORDER BY id DESC LIMIT 1`)).rows as any[])[0];
      if (!s) return res.status(404).json({ error: "Not signed yet" });
      res.json(s);
    } catch (e: any) { res.status(500).json({ error: e?.message || "Failed" }); }
  });

  // ───────── applicant: review and sign (must be logged in) ─────────
  const loadForUser = async (userId: string) => {
    const u = ((await db.execute(sql`SELECT email FROM users WHERE id = ${userId}`)).rows as any[])[0];
    if (!u) return null;
    const a = ((await db.execute(sql`SELECT * FROM athlete_applications WHERE lower(email) = lower(${u.email}) AND status IN ('pre_approved','approved') ORDER BY created_at DESC LIMIT 1`)).rows as any[])[0];
    return a ? { app: a, email: u.email as string } : null;
  };

  app.get("/api/influencer/agreement", auth, async (req: any, res) => {
    try {
      const me = await loadForUser(req.user.id);
      if (!me) return res.json({ state: "none" });
      const sig = ((await db.execute(sql`SELECT version_label, typed_name, signed_at FROM influencer_agreement_signatures WHERE application_id = ${me.app.id} ORDER BY id DESC LIMIT 1`)).rows as any[])[0];
      if (me.app.status === "approved") return res.json({ state: "approved", signature: sig || null });
      if (sig) return res.json({ state: "signed", signature: sig });
      const v = await activeVersion();
      if (!v) return res.json({ state: "unavailable" });
      res.json({
        state: "awaiting",
        application: { fullName: me.app.full_name, email: me.email, accounts: { instagram: me.app.instagram, tiktok: me.app.tiktok, youtube: me.app.youtube } },
        agreement: { id: v.id, label: v.version_label, entity: v.contracting_entity, contactEmail: v.contact_email, body: v.body, confirmations: v.confirmations },
      });
    } catch (e: any) { console.error("[Agreement] load error:", e?.message || e); res.status(500).json({ error: "Could not load the agreement" }); }
  });

  app.post("/api/influencer/agreement/sign", auth, async (req: any, res) => {
    try {
      const me = await loadForUser(req.user.id);
      if (!me || me.app.status !== "pre_approved") return res.status(400).json({ error: "There is no agreement waiting for you to sign." });
      const done = ((await db.execute(sql`SELECT 1 FROM influencer_agreement_signatures WHERE application_id = ${me.app.id} LIMIT 1`)).rows as any[]).length;
      if (done) return res.status(409).json({ error: "You have already signed." });
      const v = await activeVersion();
      if (!v) return res.status(400).json({ error: "The agreement is not available right now. Please try again later." });
      if (Number(req.body?.versionId) !== Number(v.id)) return res.status(409).json({ error: "The agreement was updated. Please refresh the page and read it again." });
      const ticks = Array.isArray(req.body?.confirmations) ? req.body.confirmations : [];
      const required = (v.confirmations as string[]).length;
      if (ticks.length !== required || !ticks.every((t: any) => t === true)) return res.status(400).json({ error: "Please tick all five confirmations." });
      const typed = String(req.body?.typedName || "").trim();
      if (norm(typed) !== norm(me.app.full_name)) return res.status(400).json({ error: `Type your full name exactly as in your application: ${me.app.full_name}` });

      const accounts = { instagram: me.app.instagram || null, tiktok: me.app.tiktok || null, youtube: me.app.youtube || null };
      await db.execute(sql`INSERT INTO influencer_agreement_signatures (application_id, user_id, version_id, version_label, agreement_body, contracting_entity, confirmations, typed_name, accounts, ip, user_agent)
        VALUES (${me.app.id}, ${req.user.id}, ${v.id}, ${v.version_label}, ${v.body}, ${v.contracting_entity}, ${JSON.stringify(v.confirmations.map((c: string) => ({ text: c, confirmed: true })))}::jsonb, ${typed}, ${JSON.stringify(accounts)}::jsonb, ${clientIp(req)}, ${String(req.headers["user-agent"] || "").slice(0, 300)})`);
      await db.execute(sql`UPDATE athlete_applications SET agreement_signed_at = NOW() WHERE id = ${me.app.id}`);
      const when = new Date().toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/London" });

      // a copy for the applicant
      sendEmail(me.email, "Your signed 1stRep agreement", shell("Thank you, we have your signature", `<p>Hi ${esc(String(me.app.full_name).split(" ")[0])},</p>
        <p>We received your signed agreement on ${esc(when)} (UK time). We will review it and email you as soon as your approval is complete. Your £100 credit and personal code are released at that point.</p>
        <p style="color:#aaa;font-size:13px">Signed by ${esc(typed)} &middot; ${esc(v.contracting_entity)} &middot; version ${esc(v.version_label)}</p>
        <hr style="border:0;border-top:1px solid #333;margin:20px 0"><div style="white-space:pre-wrap;font-size:13px;color:#ccc">${esc(v.body)}</div>`))
        .catch((e) => console.error("[Agreement] copy email failed:", e?.message || e));
      // tell the team
      notifyTeam(`Agreement signed: ${me.app.full_name}`, "Influencer agreement signed",
        `<p><strong>${esc(me.app.full_name)}</strong> (${esc(me.email)}) has signed the agreement (version ${esc(v.version_label)}) on ${esc(when)}.</p>${button("Open Influencer Applications", `${SITE}/admin/athletes`)}<p>Approve fully in the admin panel to release their £100 credit and code.</p>`,
        `${me.app.full_name} has signed the influencer agreement. Ready for final approval.`, v.contact_email);
      res.json({ success: true });
    } catch (e: any) { console.error("[Agreement] sign error:", e?.message || e); res.status(500).json({ error: "Could not record your signature. Please try again." }); }
  });
}
