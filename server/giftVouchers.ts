/**
 * Gift vouchers (e-vouchers) for the website.
 *
 *  BUY    /gift-vouchers page -> POST /api/vouchers/start creates a PENDING voucher and a Square payment link for a fixed
 *         amount chosen on the SERVER (never from the browser). When Square says it is paid (checked when the buyer comes back
 *         AND by a background check every minute, so a closed browser tab never loses a sale) the voucher becomes ACTIVE,
 *         the buyer gets a receipt and the recipient gets the voucher email (now, or on the date the buyer picked).
 *  SPEND  The code is typed into the normal discount-code box at checkout (/api/coupons/validate understands it). It
 *         takes off up to the whole balance; what is left stays on the code. If it covers the whole order no card payment
 *         is needed (create-confirmed accepts paymentMethod "voucher" only when the server agrees the total is zero).
 *  ADMIN  list / resend / void / issue a free voucher (e.g. a prize or goodwill), in Marketing & CRM > Gift vouchers.
 */
import type { Express, RequestHandler } from "express";
import crypto from "crypto";
import { SquareClient, SquareEnvironment } from "square";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { sendEmail } from "./email";
import { ukLocalToUtcIso } from "./klaviyo";

export const VOUCHER_AMOUNTS = [10, 25, 50, 100];
export const VOUCHER_MIN = 10;
export const VOUCHER_MAX = 250;
export const VOUCHER_EXPIRY_MONTHS = 12;
const SITE = "https://1strep.com";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I

const square = () => new SquareClient({ token: process.env.SQUARE_ACCESS_TOKEN, environment: SquareEnvironment.Production });
const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const esc = (s: any) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e || "");

export async function ensureVoucherTables() {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS gift_vouchers (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, code TEXT NOT NULL UNIQUE,
    initial_amount NUMERIC(10,2) NOT NULL, balance NUMERIC(10,2) NOT NULL, status TEXT NOT NULL DEFAULT 'pending_payment',
    purchaser_name TEXT, purchaser_email TEXT, recipient_name TEXT, recipient_email TEXT, message TEXT,
    send_at TIMESTAMPTZ, sent_at TIMESTAMPTZ, receipt_sent_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, paid_at TIMESTAMPTZ,
    payment_link_id TEXT, square_order_id TEXT, source TEXT NOT NULL DEFAULT 'web', note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS gift_voucher_redemptions (
    id SERIAL PRIMARY KEY, voucher_id TEXT NOT NULL, order_id TEXT, amount NUMERIC(10,2) NOT NULL, balance_after NUMERIC(10,2) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
}

/** 1R-ABCD-EFGH */
export function newVoucherCode(): string {
  const pick = () => Array.from(crypto.randomBytes(4)).map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `1R-${pick()}-${pick()}`;
}
/** Accepts "1r abcd efgh", "1RABCDEFGH" etc. */
export function normaliseVoucherCode(input: string): string | null {
  const c = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = /^1R([A-Z0-9]{8})$/.exec(c);
  return m ? `1R-${m[1].slice(0, 4)}-${m[1].slice(4)}` : null;
}
export const isVoucherCode = (input: string) => normaliseVoucherCode(input) !== null;

async function uniqueCode(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const c = newVoucherCode();
    const hit: any = (await db.execute(sql`SELECT 1 FROM gift_vouchers WHERE code = ${c}`)).rows[0];
    if (!hit) return c;
  }
  throw new Error("Could not make a unique voucher code");
}

// ───────────────────────────── emails ─────────────────────────────

const SHELL = (inner: string) => `<!doctype html><html><body style="margin:0;background:#ececec;font-family:Arial,Helvetica,sans-serif;color:#111"><table width="100%" cellpadding="0" cellspacing="0" style="background:#ececec"><tr><td align="center" style="padding:24px 12px"><table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff">${inner}</table></td></tr></table></body></html>`;

function cardHtml(v: { initial_amount: any; code: string; expires_at: any }) {
  const exp = v.expires_at ? new Date(v.expires_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }) : "";
  return `<table width="100%" cellpadding="0" cellspacing="0" style="background:#111;border-radius:6px"><tr><td style="padding:28px 24px;text-align:center">
    <div style="color:#bbb;font-size:12px;letter-spacing:3px">1STREP</div>
    <div style="color:#fff;font-size:15px;letter-spacing:4px;margin-top:6px">GIFT VOUCHER</div>
    <div style="color:#fff;font-size:54px;font-weight:bold;margin:14px 0 4px">&pound;${money(Number(v.initial_amount))}</div>
    <div style="display:inline-block;background:#fff;color:#111;font-size:22px;font-weight:bold;letter-spacing:3px;padding:10px 18px;border-radius:4px;margin-top:8px">${esc(v.code)}</div>
    ${exp ? `<div style="color:#999;font-size:12px;margin-top:14px">Valid until ${esc(exp)}</div>` : ""}
  </td></tr></table>`;
}

export function recipientEmail(v: any): { subject: string; html: string } {
  const from = v.purchaser_name ? esc(v.purchaser_name) : "Someone";
  const subject = v.source === "admin" ? "Your 1stRep gift voucher" : `${v.purchaser_name || "Someone"} sent you a 1stRep gift voucher`;
  const msg = v.message ? `<tr><td style="padding:0 32px 8px"><div style="background:#f4f4f4;border-left:4px solid #111;padding:14px 16px;font-size:15px;line-height:1.5;white-space:pre-wrap">${esc(v.message)}</div></td></tr>` : "";
  return { subject, html: SHELL(`
    <tr><td><img src="${SITE}/vouchers/email-header.jpg" width="600" alt="1stRep Gift Voucher" style="display:block;width:100%;height:auto"></td></tr>
    <tr><td style="padding:28px 32px 8px"><div style="font-size:22px;font-weight:bold">Hi ${esc(v.recipient_name || "there")},</div>
      <div style="font-size:15px;line-height:1.5;margin-top:8px">${v.source === "admin" ? "Here is a gift voucher from 1stRep." : `${from} has sent you a 1stRep gift voucher.`}</div></td></tr>
    ${msg}
    <tr><td style="padding:16px 32px">${cardHtml(v)}</td></tr>
    <tr><td align="center" style="padding:4px 32px 20px"><a href="${SITE}/shop-clean" style="display:inline-block;background:#111;color:#fff;text-decoration:none;font-weight:bold;letter-spacing:2px;padding:14px 34px;border-radius:4px">SHOP NOW</a></td></tr>
    <tr><td style="padding:0 32px 24px;font-size:14px;line-height:1.6;color:#333"><b>How to use it</b><br>1. Choose your items at 1strep.com<br>2. At checkout, type the code above into the discount code box and press Apply<br>3. If you spend less than the full amount, the rest stays on your code for next time</td></tr>
    <tr><td style="padding:0 32px 28px;font-size:12px;line-height:1.5;color:#777;border-top:1px solid #eee"><div style="padding-top:14px">Can be used online at 1strep.com, in one or more orders, until the balance is used up or the voucher expires. It cannot be exchanged for cash or used to buy another voucher. Keep your code safe: anyone who has it can spend it. Questions? Reply to this email.</div></td></tr>`) };
}

export function receiptEmail(v: any): { subject: string; html: string } {
  const when = v.send_at && new Date(v.send_at) > new Date(Date.now() + 5 * 60 * 1000)
    ? `It will be emailed to ${esc(v.recipient_name || v.recipient_email)} on <b>${new Date(v.send_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" })}</b>.`
    : `It has been emailed to ${esc(v.recipient_name || v.recipient_email)} (${esc(v.recipient_email)}).`;
  return { subject: `Your 1stRep gift voucher (£${money(Number(v.initial_amount))})`, html: SHELL(`
    <tr><td><img src="${SITE}/vouchers/email-header.jpg" width="600" alt="1stRep" style="display:block;width:100%;height:auto"></td></tr>
    <tr><td style="padding:28px 32px 8px"><div style="font-size:22px;font-weight:bold">Thank you, ${esc(v.purchaser_name || "")}</div>
      <div style="font-size:15px;line-height:1.6;margin-top:10px">Your payment of <b>&pound;${money(Number(v.initial_amount))}</b> for a 1stRep gift voucher has been received.<br>${when}</div></td></tr>
    <tr><td style="padding:12px 32px 28px;font-size:13px;line-height:1.6;color:#555">Voucher for: ${esc(v.recipient_name || "")} &lt;${esc(v.recipient_email)}&gt;<br>Valid for ${VOUCHER_EXPIRY_MONTHS} months. If anything looks wrong just reply to this email.</td></tr>`) };
}

async function sendRecipient(id: string): Promise<boolean> {
  const v: any = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v || v.status !== "active" || !emailOk(v.recipient_email)) return false;
  const { subject, html } = recipientEmail(v);
  const ok = await sendEmail(v.recipient_email, subject, html);
  if (ok) await db.execute(sql`UPDATE gift_vouchers SET sent_at = NOW() WHERE id = ${id}`);
  return ok;
}
async function sendReceipt(id: string): Promise<boolean> {
  const v: any = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v || !emailOk(v.purchaser_email) || v.source === "admin") return false;
  const { subject, html } = receiptEmail(v);
  const ok = await sendEmail(v.purchaser_email, subject, html);
  if (ok) await db.execute(sql`UPDATE gift_vouchers SET receipt_sent_at = NOW() WHERE id = ${id}`);
  return ok;
}

// ───────────────────────────── buying ─────────────────────────────

export interface StartInput { amount: number; purchaserName: string; purchaserEmail: string; recipientName: string; recipientEmail: string; message?: string; sendOn?: string | null; origin: string }

export async function startVoucherPurchase(p: StartInput): Promise<{ ok: boolean; status: number; error?: string; voucherId?: string; checkoutUrl?: string }> {
  const amount = Math.round(Number(p.amount) * 100) / 100;
  if (!(amount >= VOUCHER_MIN && amount <= VOUCHER_MAX)) return { ok: false, status: 400, error: `Choose an amount between £${VOUCHER_MIN} and £${VOUCHER_MAX}` };
  if (!VOUCHER_AMOUNTS.includes(amount) && amount !== Math.floor(amount)) return { ok: false, status: 400, error: "Please use a whole number of pounds" };
  const purchaserName = String(p.purchaserName || "").trim().slice(0, 80), recipientName = String(p.recipientName || "").trim().slice(0, 80);
  const purchaserEmail = String(p.purchaserEmail || "").trim().toLowerCase(), recipientEmailAddr = String(p.recipientEmail || "").trim().toLowerCase();
  if (purchaserName.length < 2) return { ok: false, status: 400, error: "Please enter your name" };
  if (recipientName.length < 2) return { ok: false, status: 400, error: "Please enter the name of the person receiving it" };
  if (!emailOk(purchaserEmail)) return { ok: false, status: 400, error: "Please enter a valid email address for you" };
  if (!emailOk(recipientEmailAddr)) return { ok: false, status: 400, error: "Please enter a valid email address for the person receiving it" };
  const message = String(p.message || "").trim().slice(0, 400);
  let sendAt: string | null = null;
  if (p.sendOn) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.sendOn)) return { ok: false, status: 400, error: "Invalid delivery date" };
    const iso = ukLocalToUtcIso(`${p.sendOn}T08:00`);
    if (new Date(iso).getTime() > Date.now() + 5 * 60 * 1000) {
      if (new Date(iso).getTime() > Date.now() + 366 * 86400 * 1000) return { ok: false, status: 400, error: "Pick a delivery date within the next year" };
      sendAt = iso;
    }
  }
  const locationId = process.env.SQUARE_LOCATION_ID;
  if (!locationId || !process.env.SQUARE_ACCESS_TOKEN) return { ok: false, status: 500, error: "Card payments are not available right now" };

  const code = await uniqueCode();
  const row: any = (await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, purchaser_name, purchaser_email, recipient_name, recipient_email, message, send_at, source)
    VALUES (${code}, ${amount}, ${amount}, 'pending_payment', ${purchaserName}, ${purchaserEmail}, ${recipientName}, ${recipientEmailAddr}, ${message || null}, ${sendAt}, 'web') RETURNING id`)).rows[0];
  const id: string = row.id;
  try {
    const link = await square().checkout.paymentLinks.create({
      idempotencyKey: crypto.randomUUID(),
      order: { locationId, referenceId: id, lineItems: [{ name: `1stRep Gift Voucher £${amount}`, quantity: "1", basePriceMoney: { amount: BigInt(Math.round(amount * 100)), currency: "GBP" } }] },
      checkoutOptions: { redirectUrl: `${p.origin}/gift-vouchers/thanks?v=${id}`, askForShippingAddress: false, acceptedPaymentMethods: { applePay: true, googlePay: true, cashAppPay: false, afterpayClearpay: false } },
      prePopulatedData: { buyerEmail: purchaserEmail },
    } as any);
    const url = link.paymentLink?.url;
    if (!url) throw new Error("no payment link");
    await db.execute(sql`UPDATE gift_vouchers SET payment_link_id = ${link.paymentLink?.id || null}, square_order_id = ${link.paymentLink?.orderId || null} WHERE id = ${id}`);
    return { ok: true, status: 200, voucherId: id, checkoutUrl: url };
  } catch (e: any) {
    console.error("[Voucher] could not create the payment link:", e?.message || e);
    await db.execute(sql`DELETE FROM gift_vouchers WHERE id = ${id} AND status = 'pending_payment'`);
    return { ok: false, status: 502, error: "We could not start the payment. Please try again in a moment." };
  }
}

/** Is the Square order behind this voucher paid? Safe to call as often as you like. */
export async function confirmVoucherPayment(id: string): Promise<"active" | "pending" | "missing" | "void"> {
  const v: any = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v) return "missing";
  if (v.status === "active") return "active";
  if (v.status !== "pending_payment") return "void";
  if (!v.square_order_id) return "pending";
  try {
    const o: any = (await square().orders.get({ orderId: v.square_order_id })).order;
    const paidAmount = Number(o?.totalMoney?.amount ?? 0) / 100;
    const isPaid = o && (o.state === "COMPLETED" || (o.tenders || []).some((t: any) => t.cardDetails?.status === "CAPTURED" || t.type === "WALLET"));
    if (!isPaid || paidAmount + 0.001 < Number(v.initial_amount)) return "pending";
  } catch (e: any) { console.warn("[Voucher] could not check Square:", e?.message || e); return "pending"; }

  const claimed: any = (await db.execute(sql`UPDATE gift_vouchers SET status = 'active', paid_at = NOW(),
      expires_at = NOW() + (${VOUCHER_EXPIRY_MONTHS} || ' months')::interval WHERE id = ${id} AND status = 'pending_payment' RETURNING id, send_at, initial_amount, purchaser_name`)).rows[0];
  if (!claimed) return "active"; // someone else just did it
  console.log(`[Voucher] ${id} paid: £${money(Number(claimed.initial_amount))}`);
  await db.execute(sql`INSERT INTO admin_notifications (type, title, message, link, is_read) VALUES ('system', 'Gift voucher sold', ${`${claimed.purchaser_name || "A customer"} bought a £${money(Number(claimed.initial_amount))} gift voucher.`}, '/admin/marketing', false)`).catch(() => {});
  sendReceipt(id).catch((e) => console.error("[Voucher] receipt failed:", e));
  if (!claimed.send_at || new Date(claimed.send_at) <= new Date()) sendRecipient(id).catch((e) => console.error("[Voucher] recipient email failed:", e));
  return "active";
}

export async function voucherPublicStatus(id: string) {
  const state = await confirmVoucherPayment(id);
  const v: any = (await db.execute(sql`SELECT initial_amount, recipient_name, send_at, sent_at FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v) return { state: "missing" };
  return { state, amount: Number(v.initial_amount), recipientName: v.recipient_name, sendAt: v.send_at, sent: !!v.sent_at };
}

// ───────────────────────────── spending ─────────────────────────────

const attempts = new Map<string, { n: number; t: number }>();
function tooManyTries(key: string): boolean {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now - a.t > 10 * 60 * 1000) { attempts.set(key, { n: 1, t: now }); return false; }
  a.n++;
  return a.n > 12;
}

export interface VoucherOk { id: string; code: string; balance: number; amount: number }

/** How much of this order the voucher would cover (server-side truth). */
export async function priceVoucher(codeInput: string, subtotal: number): Promise<VoucherOk | { error: string }> {
  const code = normaliseVoucherCode(codeInput);
  if (!code) return { error: "That is not a valid voucher code" };
  const v: any = (await db.execute(sql`SELECT id, code, balance, status, expires_at FROM gift_vouchers WHERE code = ${code}`)).rows[0];
  if (!v || v.status !== "active") return { error: "This voucher code was not found or is not active" };
  if (v.expires_at && new Date(v.expires_at) < new Date()) return { error: "This voucher has expired" };
  const balance = Number(v.balance);
  if (balance <= 0.004) return { error: "This voucher has no balance left" };
  const amount = Math.round(Math.min(balance, Math.max(0, subtotal)) * 100) / 100;
  if (amount <= 0) return { error: "Add something to your basket first" };
  return { id: v.id, code: v.code, balance, amount };
}

export async function validateVoucherForCheckout(codeInput: string, subtotal: number, ip: string) {
  if (tooManyTries(ip || "?")) return { valid: false, error: "Too many attempts. Please try again in a few minutes." };
  const r = await priceVoucher(codeInput, subtotal);
  if ("error" in r) return { valid: false, error: r.error };
  return {
    valid: true, isVoucher: true, balance: r.balance, discountAmount: r.amount, shippingDiscountAmount: 0,
    coupon: { id: `voucher:${r.id}`, code: r.code, type: "gift_voucher", value: String(r.balance), isActive: true },
  };
}

/** Takes the money off the voucher, once and only if it is still there. Returns the balance left, or null if it failed. */
export async function redeemVoucher(voucherId: string, amount: number, orderId: string): Promise<number | null> {
  const r: any = (await db.execute(sql`UPDATE gift_vouchers SET balance = balance - ${amount}
    WHERE id = ${voucherId} AND status = 'active' AND balance >= ${amount} AND (expires_at IS NULL OR expires_at > NOW()) RETURNING balance`)).rows[0];
  if (!r) return null;
  await db.execute(sql`INSERT INTO gift_voucher_redemptions (voucher_id, order_id, amount, balance_after) VALUES (${voucherId}, ${orderId}, ${amount}, ${r.balance})`);
  return Number(r.balance);
}

// ───────────────────────────── background + routes ─────────────────────────────

export async function runVoucherTick() {
  // paid but the buyer closed the page? check the ones from the last 3 days
  const pending = (await db.execute(sql`SELECT id FROM gift_vouchers WHERE status = 'pending_payment' AND square_order_id IS NOT NULL
    AND created_at < NOW() - INTERVAL '90 seconds' AND created_at > NOW() - INTERVAL '3 days' LIMIT 30`)).rows as any[];
  for (const p of pending) await confirmVoucherPayment(p.id);
  // scheduled gifts that are due
  const due = (await db.execute(sql`SELECT id FROM gift_vouchers WHERE status = 'active' AND sent_at IS NULL AND (send_at IS NULL OR send_at <= NOW()) AND paid_at < NOW() - INTERVAL '20 seconds' LIMIT 20`)).rows as any[];
  for (const d of due) await sendRecipient(d.id);
}

export function startVoucherScheduler() {
  let running = false;
  const tick = async () => { if (running) return; running = true; try { await runVoucherTick(); } catch (e: any) { console.error("[Voucher] tick failed:", e?.message || e); } finally { running = false; } };
  setTimeout(tick, 30 * 1000);
  setInterval(tick, 60 * 1000);
  console.log("🎁 Gift voucher scheduler started");
}

export function registerVoucherRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  app.get("/api/vouchers/config", (_req, res) => res.json({ amounts: VOUCHER_AMOUNTS, min: VOUCHER_MIN, max: VOUCHER_MAX, expiryMonths: VOUCHER_EXPIRY_MONTHS }));

  app.post("/api/vouchers/start", async (req, res) => {
    try {
      const b = req.body || {};
      const origin = `${req.protocol === "http" && req.get("host")?.includes("1strep.com") ? "https" : req.protocol}://${req.get("host")}`;
      const r = await startVoucherPurchase({ amount: Number(b.amount), purchaserName: b.purchaserName, purchaserEmail: b.purchaserEmail, recipientName: b.recipientName, recipientEmail: b.recipientEmail, message: b.message, sendOn: b.sendOn || null, origin });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      res.json({ checkoutUrl: r.checkoutUrl, voucherId: r.voucherId });
    } catch (e: any) { console.error("[Voucher] start error:", e); res.status(500).json({ error: "Something went wrong. Please try again." }); }
  });

  app.get("/api/vouchers/status/:id", async (req, res) => {
    try { res.json(await voucherPublicStatus(req.params.id)); } catch { res.json({ state: "pending" }); }
  });

  app.get("/api/admin/vouchers", auth, admin, async (_req, res) => {
    const rows = (await db.execute(sql`SELECT id, code, initial_amount AS "initialAmount", balance, status, purchaser_name AS "purchaserName", purchaser_email AS "purchaserEmail",
      recipient_name AS "recipientName", recipient_email AS "recipientEmail", send_at AS "sendAt", sent_at AS "sentAt", expires_at AS "expiresAt", paid_at AS "paidAt", source, note, created_at AS "createdAt"
      FROM gift_vouchers WHERE status <> 'pending_payment' OR created_at > NOW() - INTERVAL '2 days' ORDER BY created_at DESC LIMIT 300`)).rows;
    const t: any = (await db.execute(sql`SELECT COALESCE(SUM(initial_amount) FILTER (WHERE status IN ('active','void','expired') AND source = 'web'),0) AS sold,
      COALESCE(SUM(balance) FILTER (WHERE status = 'active' AND (expires_at IS NULL OR expires_at > NOW())),0) AS outstanding,
      COUNT(*) FILTER (WHERE status = 'active') AS active FROM gift_vouchers`)).rows[0];
    res.json({ vouchers: rows, totals: { sold: Number(t.sold), outstanding: Number(t.outstanding), active: Number(t.active) } });
  });

  app.post("/api/admin/vouchers/:id/resend", auth, admin, async (req, res) => {
    const ok = await sendRecipient(req.params.id);
    if (!ok) return res.status(409).json({ error: "Could not send. Check the voucher is active and has a valid email." });
    res.json({ success: true });
  });

  app.post("/api/admin/vouchers/:id/void", auth, admin, async (req, res) => {
    const r: any = await db.execute(sql`UPDATE gift_vouchers SET status = 'void', note = COALESCE(note || ' | ', '') || ${"Voided " + new Date().toISOString().slice(0, 10)} WHERE id = ${req.params.id} AND status = 'active'`);
    if (!r.rowCount) return res.status(409).json({ error: "Only an active voucher can be voided" });
    res.json({ success: true });
  });

  app.post("/api/admin/vouchers/issue", auth, admin, async (req, res) => {
    try {
      const b = req.body || {};
      const amount = Math.round(Number(b.amount) * 100) / 100;
      if (!(amount >= 1 && amount <= 500)) return res.status(400).json({ error: "Amount must be between £1 and £500" });
      const email = String(b.recipientEmail || "").trim().toLowerCase();
      if (!emailOk(email)) return res.status(400).json({ error: "Enter a valid email address" });
      const code = await uniqueCode();
      const row: any = (await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, purchaser_name, recipient_name, recipient_email, message, paid_at, expires_at, source, note)
        VALUES (${code}, ${amount}, ${amount}, 'active', '1stRep', ${String(b.recipientName || "").trim().slice(0, 80) || null}, ${email}, ${String(b.message || "").trim().slice(0, 400) || null}, NOW(),
        NOW() + (${VOUCHER_EXPIRY_MONTHS} || ' months')::interval, 'admin', ${String(b.note || "").trim().slice(0, 200) || "Issued by admin"}) RETURNING id`)).rows[0];
      const sent = b.sendEmail === false ? false : await sendRecipient(row.id);
      res.json({ success: true, id: row.id, code, emailed: sent });
    } catch (e: any) { console.error("[Voucher] issue error:", e); res.status(500).json({ error: "Could not issue the voucher" }); }
  });
}
