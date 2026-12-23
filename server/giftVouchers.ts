/**
 * Gift vouchers (e-vouchers) for the website.
 *
 *  BUY    /gift-vouchers: pick a design + amount, add a message, send now or on a date (or to yourself). POST /api/vouchers/start
 *         creates a PENDING voucher and a Square payment link for an amount chosen on the SERVER (never the browser). When Square
 *         says it is paid (checked when the buyer comes back AND by a background check every minute, so a closed tab never loses a
 *         sale) the voucher becomes ACTIVE; the buyer gets a receipt, the recipient gets the voucher email (now, or 08:00 UK on the day).
 *  SPEND  A "Gift voucher" box at checkout (several vouchers can be used together, and together with a discount code). The server works
 *         out how much each one covers; what is left stays on the code. If vouchers cover the whole order no card payment is needed.
 *  CHECK  /gift-vouchers/balance: anyone with a code can see its balance and expiry.
 *  CARE   expiry reminder 30 days before, "your balance" email after each use, "your gift was used" note to the buyer, resend/forward,
 *         extend, adjust, void, redeem in the shop, bulk issue, CSV export, full history. All in Marketing & CRM > Gift vouchers.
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
export const DESIGNS = [
  { key: "christmas", label: "Christmas", accent: "#b3202a" },
  { key: "birthday", label: "Birthday", accent: "#c9971c" },
  { key: "thanks", label: "Thank you", accent: "#2f7d5b" },
  { key: "congrats", label: "Congratulations", accent: "#6b4bd6" },
  { key: "classic", label: "Just because", accent: "#111111" },
];
const designOf = (key: any) => DESIGNS.find((d) => d.key === key) || DESIGNS[0];
const SITE = "https://1strep.com";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I

const square = () => new SquareClient({ token: process.env.SQUARE_ACCESS_TOKEN, environment: SquareEnvironment.Production });
const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const esc = (s: any) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e || "");
const dateUk = (d: any) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });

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
  await db.execute(sql`ALTER TABLE gift_vouchers ADD COLUMN IF NOT EXISTS design TEXT NOT NULL DEFAULT 'christmas'`);
  await db.execute(sql`ALTER TABLE gift_vouchers ADD COLUMN IF NOT EXISTS for_self BOOLEAN NOT NULL DEFAULT FALSE`);
  await db.execute(sql`ALTER TABLE gift_vouchers ADD COLUMN IF NOT EXISTS expiry_reminded_at TIMESTAMPTZ`);
  await db.execute(sql`ALTER TABLE gift_vouchers ADD COLUMN IF NOT EXISTS first_use_notified_at TIMESTAMPTZ`);
  await db.execute(sql`ALTER TABLE gift_voucher_redemptions ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'order'`);
  await db.execute(sql`ALTER TABLE gift_voucher_redemptions ADD COLUMN IF NOT EXISTS note TEXT`);
  for (const col of [
    "send_attempts INT NOT NULL DEFAULT 0", "last_send_try_at TIMESTAMPTZ", "send_alerted_at TIMESTAMPTZ",
    "receipt_attempts INT NOT NULL DEFAULT 0", "last_receipt_try_at TIMESTAMPTZ", "no_auto_send BOOLEAN NOT NULL DEFAULT FALSE",
    "last_checked_at TIMESTAMPTZ", "buyer_ip TEXT",
  ]) await db.execute(sql.raw(`ALTER TABLE gift_vouchers ADD COLUMN IF NOT EXISTS ${col}`));
  await db.execute(sql`CREATE INDEX IF NOT EXISTS gift_vouchers_status_idx ON gift_vouchers (status)`);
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
const header = (design: string) => `<tr><td><img src="${SITE}/vouchers/design-${designOf(design).key}.jpg" width="600" alt="1stRep Gift Voucher" style="display:block;width:100%;height:auto"></td></tr>`;
const button = (href: string, label: string) => `<a href="${href}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;font-weight:bold;letter-spacing:2px;padding:14px 34px;border-radius:4px">${label}</a>`;
const FOOT = `<tr><td style="padding:0 32px 28px;font-size:12px;line-height:1.5;color:#777;border-top:1px solid #eee"><div style="padding-top:14px">Can be used online at 1strep.com, in one or more orders, until the balance is used up or the voucher expires. It cannot be exchanged for cash or used to buy another voucher. Keep your code safe: anyone who has it can spend it. Check your balance any time at ${SITE}/gift-vouchers/balance. Questions? Reply to this email.</div></td></tr>`;

function cardHtml(v: { initial_amount: any; balance?: any; code: string; expires_at: any; design?: string }, showBalance = false) {
  const accent = designOf(v.design).accent;
  return `<table width="100%" cellpadding="0" cellspacing="0" style="background:#111;border-radius:6px;border-top:5px solid ${accent}"><tr><td style="padding:26px 24px;text-align:center">
    <div style="color:#bbb;font-size:12px;letter-spacing:3px">1STREP</div>
    <div style="color:#fff;font-size:15px;letter-spacing:4px;margin-top:6px">GIFT VOUCHER</div>
    <div style="color:#fff;font-size:54px;font-weight:bold;margin:14px 0 4px">&pound;${money(Number(showBalance ? v.balance : v.initial_amount))}</div>
    ${showBalance ? `<div style="color:#999;font-size:12px">remaining of &pound;${money(Number(v.initial_amount))}</div>` : ""}
    <div style="display:inline-block;background:#fff;color:#111;font-size:22px;font-weight:bold;letter-spacing:3px;padding:10px 18px;border-radius:4px;margin-top:8px">${esc(v.code)}</div>
    ${v.expires_at ? `<div style="color:#999;font-size:12px;margin-top:14px">Valid until ${esc(dateUk(v.expires_at))}</div>` : ""}
  </td></tr></table>`;
}

export function recipientEmail(v: any): { subject: string; html: string } {
  const from = v.purchaser_name ? esc(v.purchaser_name) : "Someone";
  const mine = !!v.for_self;
  const subject = v.source === "admin" ? "Your 1stRep gift voucher" : mine ? "Your 1stRep gift voucher" : `${v.purchaser_name || "Someone"} sent you a 1stRep gift voucher`;
  const msg = v.message ? `<tr><td style="padding:0 32px 8px"><div style="background:#f4f4f4;border-left:4px solid ${designOf(v.design).accent};padding:14px 16px;font-size:15px;line-height:1.5;white-space:pre-wrap">${esc(v.message)}</div>${!mine && v.purchaser_name ? `<div style="font-size:13px;color:#666;margin-top:6px">From ${from}</div>` : ""}</td></tr>` : "";
  return { subject, html: SHELL(`
    ${header(v.design)}
    <tr><td style="padding:28px 32px 8px"><div style="font-size:22px;font-weight:bold">Hi ${esc(v.recipient_name || "there")},</div>
      <div style="font-size:15px;line-height:1.5;margin-top:8px">${v.source === "admin" ? "Here is a gift voucher from 1stRep." : mine ? "Here is your gift voucher. Keep this email safe." : `${from} has sent you a 1stRep gift voucher.`}</div></td></tr>
    ${msg}
    <tr><td style="padding:16px 32px">${cardHtml(v)}</td></tr>
    <tr><td align="center" style="padding:4px 32px 8px">${button(`${SITE}/shop-clean`, "SHOP NOW")}</td></tr>
    ${v.id ? `<tr><td align="center" style="padding:0 32px 20px;font-size:13px"><a href="${SITE}/api/vouchers/pdf/${esc(v.id)}" style="color:#555">Download a printable PDF of this voucher</a></td></tr>` : ""}
    <tr><td style="padding:0 32px 24px;font-size:14px;line-height:1.6;color:#333"><b>How to use it</b><br>1. Choose your items at 1strep.com<br>2. At checkout, type the code above into the <b>Gift voucher</b> box and press Apply<br>3. If you spend less than the full amount, the rest stays on your code for next time</td></tr>
    ${FOOT}`) };
}

export function receiptEmail(v: any): { subject: string; html: string } {
  const when = v.send_at && new Date(v.send_at) > new Date(Date.now() + 5 * 60 * 1000)
    ? `It will be emailed to ${esc(v.recipient_name || v.recipient_email)} on <b>${dateUk(v.send_at)}</b>.`
    : `It has been emailed to ${esc(v.recipient_name || v.recipient_email)} (${esc(v.recipient_email)}).`;
  return { subject: `Your 1stRep gift voucher (£${money(Number(v.initial_amount))})`, html: SHELL(`
    ${header(v.design)}
    <tr><td style="padding:28px 32px 8px"><div style="font-size:22px;font-weight:bold">Thank you, ${esc(v.purchaser_name || "")}</div>
      <div style="font-size:15px;line-height:1.6;margin-top:10px">Your payment of <b>&pound;${money(Number(v.initial_amount))}</b> for a 1stRep gift voucher has been received.<br>${when}</div></td></tr>
    <tr><td style="padding:12px 32px 28px;font-size:13px;line-height:1.6;color:#555">Voucher for: ${esc(v.recipient_name || "")} &lt;${esc(v.recipient_email)}&gt;<br>Valid for ${VOUCHER_EXPIRY_MONTHS} months. We will let you know when it is first used. If anything looks wrong just reply to this email.</td></tr>`) };
}

export function balanceEmail(v: any, used: number): { subject: string; html: string } {
  return { subject: `You used £${money(used)} of your gift voucher`, html: SHELL(`
    ${header(v.design)}
    <tr><td style="padding:28px 32px 8px"><div style="font-size:20px;font-weight:bold">Thanks for your order</div>
      <div style="font-size:15px;line-height:1.6;margin-top:10px">You used <b>&pound;${money(used)}</b> of your 1stRep gift voucher.${Number(v.balance) > 0.004 ? ` There is <b>&pound;${money(Number(v.balance))}</b> left on it for next time.` : " The voucher is now fully used."}</div></td></tr>
    ${Number(v.balance) > 0.004 ? `<tr><td style="padding:16px 32px">${cardHtml(v, true)}</td></tr><tr><td align="center" style="padding:4px 32px 24px">${button(`${SITE}/shop-clean`, "KEEP SHOPPING")}</td></tr>` : `<tr><td style="padding:12px 32px 28px;font-size:13px;color:#555">We hope you love your kit.</td></tr>`}`) };
}

export function expiryEmail(v: any): { subject: string; html: string } {
  return { subject: `Your 1stRep gift voucher expires on ${dateUk(v.expires_at)}`, html: SHELL(`
    ${header(v.design)}
    <tr><td style="padding:28px 32px 8px"><div style="font-size:20px;font-weight:bold">Don't let it go to waste, ${esc(v.recipient_name || "")}</div>
      <div style="font-size:15px;line-height:1.6;margin-top:10px">You still have <b>&pound;${money(Number(v.balance))}</b> to spend on your 1stRep gift voucher. It expires on <b>${dateUk(v.expires_at)}</b>.</div></td></tr>
    <tr><td style="padding:16px 32px">${cardHtml(v, true)}</td></tr>
    <tr><td align="center" style="padding:4px 32px 24px">${button(`${SITE}/shop-clean`, "SHOP NOW")}</td></tr>`) };
}

export function usedNoteEmail(v: any, used: number): { subject: string; html: string } {
  return { subject: `${v.recipient_name || "Your gift recipient"} has used your 1stRep gift voucher`, html: SHELL(`
    ${header(v.design)}
    <tr><td style="padding:28px 32px 28px"><div style="font-size:20px;font-weight:bold">Your gift has been opened</div>
      <div style="font-size:15px;line-height:1.6;margin-top:10px">${esc(v.recipient_name || "The person you gave it to")} has just used <b>&pound;${money(used)}</b> of the gift voucher you bought. We thought you'd like to know.</div></td></tr>`) };
}

/** Tell the team (bell + dashboard) that a voucher email could not be delivered. Once per voucher. */
async function alertEmailProblem(id: string, what: string) {
  const c: any = (await db.execute(sql`UPDATE gift_vouchers SET send_alerted_at = NOW() WHERE id = ${id} AND send_alerted_at IS NULL RETURNING code, recipient_name, recipient_email`)).rows[0];
  if (!c) return;
  await db.execute(sql`INSERT INTO admin_notifications (type, title, message, link, is_read) VALUES ('system', '🎁 Gift voucher email NOT delivered', ${`Voucher ${c.code} for ${c.recipient_name || "the recipient"} (${c.recipient_email}): ${what}. Open Marketing > Gift vouchers and use "Change email & resend".`}, '/admin/marketing', false)`).catch(() => {});
}

export function restoredEmail(v: any, amount: number): { subject: string; html: string } {
  return { subject: `£${money(amount)} has been put back on your gift voucher`, html: SHELL(`
    ${header(v.design)}
    <tr><td style="padding:28px 32px 8px"><div style="font-size:20px;font-weight:bold">Your voucher balance is back</div>
      <div style="font-size:15px;line-height:1.6;margin-top:10px">Because your order was cancelled, we have put <b>&pound;${money(amount)}</b> back on your gift voucher. You can use it any time before ${esc(dateUk(v.expires_at))}.</div></td></tr>
    <tr><td style="padding:16px 32px">${cardHtml(v, true)}</td></tr>
    <tr><td align="center" style="padding:4px 32px 24px">${button(`${SITE}/shop-clean`, "SHOP NOW")}</td></tr>`) };
}

async function sendRecipient(id: string): Promise<boolean> {
  const v: any = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v || v.status !== "active") return false;
  if (!emailOk(v.recipient_email)) {
    await db.execute(sql`UPDATE gift_vouchers SET send_attempts = 10, last_send_try_at = NOW() WHERE id = ${id}`);
    await alertEmailProblem(id, "the recipient's email address is not valid");
    return false;
  }
  const { subject, html } = recipientEmail(v);
  const ok = await sendEmail(v.recipient_email, subject, html);
  if (ok) await db.execute(sql`UPDATE gift_vouchers SET sent_at = NOW(), send_attempts = 0 WHERE id = ${id}`);
  else {
    const r: any = (await db.execute(sql`UPDATE gift_vouchers SET send_attempts = send_attempts + 1, last_send_try_at = NOW() WHERE id = ${id} RETURNING send_attempts`)).rows[0];
    if (r && r.send_attempts >= 10) await alertEmailProblem(id, "the email system could not send it after 10 tries");
  }
  return ok;
}
async function sendReceipt(id: string): Promise<boolean> {
  const v: any = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v || v.source === "admin") return false;
  // buying it for yourself: the voucher email already is the receipt
  if (v.for_self || String(v.purchaser_email).toLowerCase() === String(v.recipient_email).toLowerCase()) return false;
  if (!emailOk(v.purchaser_email)) { await db.execute(sql`UPDATE gift_vouchers SET receipt_attempts = 6 WHERE id = ${id}`); return false; }
  const { subject, html } = receiptEmail(v);
  const ok = await sendEmail(v.purchaser_email, subject, html);
  if (ok) await db.execute(sql`UPDATE gift_vouchers SET receipt_sent_at = NOW() WHERE id = ${id}`);
  else await db.execute(sql`UPDATE gift_vouchers SET receipt_attempts = receipt_attempts + 1, last_receipt_try_at = NOW() WHERE id = ${id}`);
  return ok;
}

// ───────────────────────────── buying ─────────────────────────────

const startTries = new Map<string, { n: number; t: number }>();
function tooManyStarts(ip: string): boolean {
  const now = Date.now(), a = startTries.get(ip);
  if (!a || now - a.t > 10 * 60 * 1000) { startTries.set(ip, { n: 1, t: now }); return false; }
  return ++a.n > 8;
}

export interface StartInput { amount: number; purchaserName: string; purchaserEmail: string; recipientName: string; recipientEmail: string; message?: string; sendOn?: string | null; sendTime?: string | null; design?: string; forSelf?: boolean; origin: string; ip?: string }

export async function startVoucherPurchase(p: StartInput): Promise<{ ok: boolean; status: number; error?: string; voucherId?: string; checkoutUrl?: string; paymentLinkId?: string }> {
  if (p.ip && tooManyStarts(p.ip)) return { ok: false, status: 429, error: "Too many attempts. Please try again in a few minutes." };
  const amount = Math.round(Number(p.amount) * 100) / 100;
  if (!(amount >= VOUCHER_MIN && amount <= VOUCHER_MAX)) return { ok: false, status: 400, error: `Choose an amount between £${VOUCHER_MIN} and £${VOUCHER_MAX}` };
  if (amount !== Math.floor(amount)) return { ok: false, status: 400, error: "Please use a whole number of pounds" };
  const forSelf = !!p.forSelf;
  const purchaserName = String(p.purchaserName || "").trim().slice(0, 80);
  const purchaserEmail = String(p.purchaserEmail || "").trim().toLowerCase();
  const recipientName = forSelf ? purchaserName : String(p.recipientName || "").trim().slice(0, 80);
  const recipientEmailAddr = forSelf ? purchaserEmail : String(p.recipientEmail || "").trim().toLowerCase();
  if (purchaserName.length < 2) return { ok: false, status: 400, error: "Please enter your name" };
  if (!emailOk(purchaserEmail)) return { ok: false, status: 400, error: "Please enter a valid email address for you" };
  if (recipientName.length < 2) return { ok: false, status: 400, error: "Please enter the name of the person receiving it" };
  if (!emailOk(recipientEmailAddr)) return { ok: false, status: 400, error: "Please enter a valid email address for the person receiving it" };
  const message = String(p.message || "").trim().slice(0, 400);
  const design = designOf(p.design).key;
  let sendAt: string | null = null;
  if (p.sendOn) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.sendOn) || isNaN(Date.parse(p.sendOn))) return { ok: false, status: 400, error: "Invalid delivery date" };
    const time = /^(0[6-9]|1\d|2[0-2]):00$/.test(String(p.sendTime || "")) ? String(p.sendTime) : "08:00";
    const iso = ukLocalToUtcIso(`${p.sendOn}T${time}`);
    if (new Date(iso).getTime() > Date.now() + 5 * 60 * 1000) {
      if (new Date(iso).getTime() > Date.now() + 366 * 86400 * 1000) return { ok: false, status: 400, error: "Pick a delivery date within the next year" };
      sendAt = iso;
    }
  }
  const locationId = process.env.SQUARE_LOCATION_ID;
  if (!locationId || !process.env.SQUARE_ACCESS_TOKEN) return { ok: false, status: 500, error: "Card payments are not available right now" };

  // Fraud brake: stolen cards are often used to buy vouchers. Per person (email) and per connection (IP) in any 24 hours.
  const ipKey = p.ip || "";
  const lim: any = (await db.execute(sql`SELECT
      COUNT(*) FILTER (WHERE lower(purchaser_email) = ${purchaserEmail}) AS ne, COALESCE(SUM(initial_amount) FILTER (WHERE lower(purchaser_email) = ${purchaserEmail}), 0) AS se,
      COUNT(*) FILTER (WHERE buyer_ip = ${ipKey}) AS ni, COALESCE(SUM(initial_amount) FILTER (WHERE buyer_ip = ${ipKey}), 0) AS si
    FROM gift_vouchers WHERE source = 'web' AND ((status = 'active' AND paid_at > NOW() - INTERVAL '24 hours') OR (status = 'pending_payment' AND created_at > NOW() - INTERVAL '30 minutes'))`)).rows[0];
  if (Number(lim.ne) >= 5 || Number(lim.se) + amount > 500 || (ipKey && (Number(lim.ni) >= 8 || Number(lim.si) + amount > 800)))
    return { ok: false, status: 429, error: "To protect against fraud we limit gift vouchers to £500 per person per day. If you need more, please email info@1strep.com." };

  const code = await uniqueCode();
  const row: any = (await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, purchaser_name, purchaser_email, recipient_name, recipient_email, message, send_at, source, design, for_self, buyer_ip)
    VALUES (${code}, ${amount}, ${amount}, 'pending_payment', ${purchaserName}, ${purchaserEmail}, ${recipientName}, ${recipientEmailAddr}, ${message || null}, ${sendAt}, 'web', ${design}, ${forSelf}, ${ipKey || null}) RETURNING id`)).rows[0];
  const id: string = row.id;
  try {
    const makeLink = (withEmail: boolean) => square().checkout.paymentLinks.create({
      idempotencyKey: crypto.randomUUID(),
      order: { locationId, referenceId: id, lineItems: [{ name: `1stRep Gift Voucher £${amount}`, quantity: "1", basePriceMoney: { amount: BigInt(Math.round(amount * 100)), currency: "GBP" } }] },
      // the voucher id travels in the PATH so it survives however Square adds its own parameters
      checkoutOptions: { redirectUrl: `${p.origin}/gift-vouchers/thanks/${id}`, askForShippingAddress: false, acceptedPaymentMethods: { applePay: true, googlePay: true, cashAppPay: false, afterpayClearpay: false } },
      ...(withEmail ? { prePopulatedData: { buyerEmail: purchaserEmail } } : {}),
    } as any);
    // Square refuses a few addresses it considers invalid when pre-filling the form: never let that stop a sale, just don't pre-fill
    let link;
    try { link = await makeLink(true); }
    catch (e1: any) {
      if (!/buyer_email|INVALID_EMAIL/i.test(JSON.stringify(e1?.body ?? e1?.errors ?? e1?.message ?? ""))) throw e1;
      console.warn("[Voucher] Square did not accept the email for pre-filling, retrying without it");
      link = await makeLink(false);
    }
    const url = link.paymentLink?.url;
    if (!url) throw new Error("no payment link");
    await db.execute(sql`UPDATE gift_vouchers SET payment_link_id = ${link.paymentLink?.id || null}, square_order_id = ${link.paymentLink?.orderId || null} WHERE id = ${id}`);
    return { ok: true, status: 200, voucherId: id, checkoutUrl: url, paymentLinkId: link.paymentLink?.id };
  } catch (e: any) {
    console.error("[Voucher] could not create the payment link:", e?.message || e);
    await db.execute(sql`DELETE FROM gift_vouchers WHERE id = ${id} AND status = 'pending_payment'`);
    return { ok: false, status: 502, error: "We could not start the payment. Please try again in a moment." };
  }
}

export type OrderLookup = (squareOrderId: string) => Promise<any>;
const defaultLookup: OrderLookup = async (orderId) => (await square().orders.get({ orderId })).order;

/** Is the Square order behind this voucher paid? Safe to call as often as you like (the lookup can be swapped in tests). */
export async function confirmVoucherPayment(id: string, lookup: OrderLookup = defaultLookup): Promise<"active" | "pending" | "missing" | "void"> {
  const v: any = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v) return "missing";
  if (v.status === "active") return "active";
  if (v.status !== "pending_payment") return "void";
  if (!v.square_order_id) return "pending";
  try {
    const o: any = await lookup(v.square_order_id);
    const paidAmount = Number(o?.totalMoney?.amount ?? 0) / 100;
    const isPaid = o && (o.state === "COMPLETED" || (o.tenders || []).some((t: any) => t.cardDetails?.status === "CAPTURED" || t.type === "WALLET"));
    if (!isPaid || paidAmount + 0.001 < Number(v.initial_amount)) return "pending";
  } catch (e: any) { console.warn("[Voucher] could not check Square:", e?.message || e); return "pending"; }

  const claimed: any = (await db.execute(sql`UPDATE gift_vouchers SET status = 'active', paid_at = NOW(),
      expires_at = NOW() + (${VOUCHER_EXPIRY_MONTHS} || ' months')::interval WHERE id = ${id} AND status = 'pending_payment' RETURNING id, send_at, initial_amount, purchaser_name, purchaser_email`)).rows[0];
  if (!claimed) return "active"; // someone else just did it
  console.log(`[Voucher] ${id} paid: £${money(Number(claimed.initial_amount))}`);
  await db.execute(sql`INSERT INTO admin_notifications (type, title, message, link, is_read) VALUES ('system', 'Gift voucher sold', ${`${claimed.purchaser_name || "A customer"} bought a £${money(Number(claimed.initial_amount))} gift voucher.`}, '/admin/marketing', false)`).catch(() => {});
  try {
    const rec: any = (await db.execute(sql`SELECT COUNT(*) AS n, COALESCE(SUM(initial_amount),0) AS s FROM gift_vouchers WHERE lower(purchaser_email) = lower(${claimed.purchaser_email}) AND source = 'web' AND status = 'active' AND paid_at > NOW() - INTERVAL '24 hours'`)).rows[0];
    if (Number(claimed.initial_amount) >= 150 || Number(rec.n) >= 3) {
      await db.execute(sql`INSERT INTO admin_notifications (type, title, message, link, is_read) VALUES ('system', '⚠️ Check this gift voucher purchase', ${`${claimed.purchaser_name || "A customer"} (${claimed.purchaser_email}) has bought ${rec.n} voucher(s) worth £${money(Number(rec.s))} in 24 hours (this one £${money(Number(claimed.initial_amount))}). Large or repeated voucher buys are a common card-fraud pattern: have a quick look in Square.`}, '/admin/marketing', false)`);
    }
  } catch { /* never let an alert stop a sale */ }
  sendReceipt(id).catch((e) => console.error("[Voucher] receipt failed:", e));
  if (!claimed.send_at || new Date(claimed.send_at) <= new Date()) sendRecipient(id).catch((e) => console.error("[Voucher] recipient email failed:", e));
  return "active";
}

export async function voucherPublicStatus(id: string) {
  const state = await confirmVoucherPayment(id);
  const v: any = (await db.execute(sql`SELECT initial_amount, recipient_name, send_at, sent_at, for_self FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v) return { state: "missing" };
  return { state, amount: Number(v.initial_amount), recipientName: v.recipient_name, sendAt: v.send_at, sent: !!v.sent_at, forSelf: !!v.for_self };
}

// ───────────────────────────── spending ─────────────────────────────

const attempts = new Map<string, { n: number; t: number }>();
function tooManyTries(key: string): boolean {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now - a.t > 10 * 60 * 1000) { attempts.set(key, { n: 1, t: now }); return false; }
  a.n++;
  return a.n > 20;
}
/** Test hook: forget the guessing counters. */
export const _resetVoucherRateLimits = () => { attempts.clear(); startTries.clear(); };

export interface VoucherOk { id: string; code: string; balance: number; amount: number }
export interface VoucherLine extends VoucherOk {}

/** One voucher against what is still to pay: how much would it cover? */
export async function priceVoucher(codeInput: string, remaining: number, userId?: string | null): Promise<VoucherOk | { error: string }> {
  const code = normaliseVoucherCode(codeInput);
  if (!code) return { error: "That is not a valid voucher code" };
  const v: any = (await db.execute(sql`SELECT id, code, balance, status, expires_at, owner_user_id, kind FROM gift_vouchers WHERE code = ${code}`)).rows[0];
  if (!v || v.status !== "active") return { error: "This voucher code was not found or is not active" };
  if (v.owner_user_id && v.owner_user_id !== (userId || "")) return { error: userId ? "This credit belongs to a different account" : "This is influencer credit. Please log in to your own account to use it." };
  if (v.expires_at && new Date(v.expires_at) < new Date()) return { error: "This voucher has expired" };
  const balance = Number(v.balance);
  if (balance <= 0.004) return { error: "This voucher has no balance left" };
  const amount = Math.round(Math.min(balance, Math.max(0, remaining)) * 100) / 100;
  if (amount <= 0) return { error: "There is nothing left to pay on this order" };
  return { id: v.id, code: v.code, balance, amount };
}

/** Several vouchers in the order given: each covers what is left after the one before. */
export async function priceVouchers(codes: string[], remaining: number, userId?: string | null): Promise<{ lines: VoucherLine[]; problems: { code: string; error: string }[]; total: number }> {
  const lines: VoucherLine[] = [], problems: { code: string; error: string }[] = [];
  const seen = new Set<string>();
  let left = Math.max(0, remaining);
  for (const raw of codes) {
    const norm = normaliseVoucherCode(raw);
    if (norm && seen.has(norm)) continue;
    if (norm) seen.add(norm);
    const r = await priceVoucher(raw, left, userId);
    if ("error" in r) { problems.push({ code: String(raw), error: r.error }); continue; }
    lines.push(r);
    left = Math.round((left - r.amount) * 100) / 100;
  }
  return { lines, problems, total: Math.round(lines.reduce((n, l) => n + l.amount, 0) * 100) / 100 };
}

/** The checkout "Gift voucher" box. `remaining` is what is still to pay on the goods after discount codes and vouchers already added. */
export async function checkVoucherForCheckout(codeInput: string, remaining: number, ip: string, userId?: string | null) {
  if (tooManyTries(ip || "?")) return { valid: false, error: "Too many attempts. Please try again in a few minutes." };
  const r = await priceVoucher(codeInput, remaining, userId);
  if ("error" in r) return { valid: false, error: r.error };
  return { valid: true, code: r.code, balance: r.balance, amount: r.amount };
}

/** Old single-voucher shape used by the discount-code box (kept so older open checkouts still work). */
export async function validateVoucherForCheckout(codeInput: string, subtotal: number, ip: string, userId?: string | null) {
  if (tooManyTries(ip || "?")) return { valid: false, error: "Too many attempts. Please try again in a few minutes." };
  const r = await priceVoucher(codeInput, subtotal, userId);
  if ("error" in r) return { valid: false, error: r.error };
  return {
    valid: true, isVoucher: true, balance: r.balance, discountAmount: r.amount, shippingDiscountAmount: 0,
    coupon: { id: `voucher:${r.id}`, code: r.code, type: "gift_voucher", value: String(r.balance), isActive: true },
  };
}

export async function voucherBalanceLookup(codeInput: string, ip: string) {
  if (tooManyTries("bal:" + (ip || "?"))) return { valid: false, error: "Too many attempts. Please try again in a few minutes." };
  const code = normaliseVoucherCode(codeInput);
  const v: any = code ? (await db.execute(sql`SELECT code, initial_amount, balance, status, expires_at FROM gift_vouchers WHERE code = ${code} AND kind = 'gift'`)).rows[0] : null;
  if (!v || !["active", "void"].includes(v.status)) return { valid: false, error: "We could not find that voucher. Please check the code and try again." };
  const expired = v.expires_at && new Date(v.expires_at) < new Date();
  if (v.status === "void") return { valid: false, error: "This voucher is no longer valid. Please contact info@1strep.com." };
  return { valid: true, code: v.code, balance: expired ? 0 : Number(v.balance), initialAmount: Number(v.initial_amount), expiresAt: v.expires_at, expired: !!expired };
}

/** Takes the money off the voucher, once and only if it is still there. Returns the balance left, or null if it failed. */
export async function redeemVoucher(voucherId: string, amount: number, orderId: string | null, opts: { kind?: string; note?: string } = {}): Promise<number | null> {
  const r: any = (await db.execute(sql`UPDATE gift_vouchers SET balance = balance - ${amount}
    WHERE id = ${voucherId} AND status = 'active' AND balance >= ${amount} AND (expires_at IS NULL OR expires_at > NOW()) RETURNING balance`)).rows[0];
  if (!r) return null;
  await db.execute(sql`INSERT INTO gift_voucher_redemptions (voucher_id, order_id, amount, balance_after, kind, note) VALUES (${voucherId}, ${orderId}, ${amount}, ${r.balance}, ${opts.kind || "order"}, ${opts.note || null})`);
  return Number(r.balance);
}

/** After an online order: tell the shopper what is left, and tell the buyer their gift was opened (first use only). Never throws. */
export async function notifyAfterRedemption(voucherId: string, used: number, shopperEmail?: string | null) {
  try {
    const v: any = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${voucherId}`)).rows[0];
    if (!v || v.kind === "influencer") return;
    if (shopperEmail && emailOk(shopperEmail)) { const m = balanceEmail(v, used); await sendEmail(shopperEmail, m.subject, m.html); }
    const claimed: any = (await db.execute(sql`UPDATE gift_vouchers SET first_use_notified_at = NOW() WHERE id = ${voucherId} AND first_use_notified_at IS NULL RETURNING id`)).rows[0];
    if (claimed && v.source === "web" && !v.for_self && emailOk(v.purchaser_email) && String(v.purchaser_email).toLowerCase() !== String(shopperEmail || "").toLowerCase()) {
      const m = usedNoteEmail(v, used); await sendEmail(v.purchaser_email, m.subject, m.html);
    }
  } catch (e) { console.error("[Voucher] after-use notification failed:", e); }
}

// ───────────────────────────── admin actions ─────────────────────────────

export async function adminAdjustBalance(id: string, newBalance: number, reason: string, who: string): Promise<{ ok: boolean; error?: string }> {
  if (!(newBalance >= 0 && newBalance <= 1000)) return { ok: false, error: "Balance must be between £0 and £1,000" };
  if (!reason.trim()) return { ok: false, error: "Please give a reason" };
  const v: any = (await db.execute(sql`SELECT balance, status FROM gift_vouchers WHERE id = ${id}`)).rows[0];
  if (!v || v.status !== "active") return { ok: false, error: "Only an active voucher can be adjusted" };
  const delta = Math.round((Number(v.balance) - newBalance) * 100) / 100; // positive = taken off
  await db.execute(sql`UPDATE gift_vouchers SET balance = ${newBalance} WHERE id = ${id}`);
  await db.execute(sql`INSERT INTO gift_voucher_redemptions (voucher_id, order_id, amount, balance_after, kind, note) VALUES (${id}, NULL, ${delta}, ${newBalance}, 'adjust', ${`${who}: ${reason.trim().slice(0, 200)}`})`);
  return { ok: true };
}
export async function adminExtend(id: string, months: number, who: string): Promise<{ ok: boolean; error?: string }> {
  if (!(months >= 1 && months <= 24)) return { ok: false, error: "Extend by 1 to 24 months" };
  const r: any = await db.execute(sql`UPDATE gift_vouchers SET expires_at = GREATEST(COALESCE(expires_at, NOW()), NOW()) + (${months} || ' months')::interval, expiry_reminded_at = NULL,
    note = COALESCE(note || ' | ', '') || ${`Extended ${months}m by ${who}`} WHERE id = ${id} AND status = 'active'`);
  return r.rowCount ? { ok: true } : { ok: false, error: "Only an active voucher can be extended" };
}
export async function adminChangeRecipient(id: string, email: string, name: string | null): Promise<{ ok: boolean; error?: string; emailed?: boolean }> {
  email = String(email || "").trim().toLowerCase();
  if (!emailOk(email)) return { ok: false, error: "Enter a valid email address" };
  const r: any = await db.execute(sql`UPDATE gift_vouchers SET recipient_email = ${email}, recipient_name = COALESCE(${name?.trim() || null}, recipient_name), sent_at = NULL, send_at = NULL, send_attempts = 0, send_alerted_at = NULL, no_auto_send = FALSE WHERE id = ${id} AND status = 'active'`);
  if (!r.rowCount) return { ok: false, error: "Only an active voucher can be changed" };
  return { ok: true, emailed: await sendRecipient(id) };
}
/** Staff took the voucher in the shop: take the amount off the code. */
export async function adminRedeemInShop(codeInput: string, amount: number, note: string, who: string): Promise<{ ok: boolean; error?: string; balanceLeft?: number }> {
  const p = await priceVoucher(codeInput, amount);
  if ("error" in p) return { ok: false, error: p.error };
  if (amount > p.balance + 0.004) return { ok: false, error: `Only £${money(p.balance)} is left on this voucher` };
  const left = await redeemVoucher(p.id, Math.round(amount * 100) / 100, null, { kind: "shop", note: `${who}${note ? ": " + note.slice(0, 150) : ""}` });
  return left === null ? { ok: false, error: "Could not take the amount off (balance changed). Please try again." } : { ok: true, balanceLeft: left };
}
/** Creates the vouchers straight away. Emails (if wanted) are sent by the background job, about 20 a minute, so the screen never waits. */
export async function adminBulkIssue(rows: { email: string; name?: string; amount: number }[], opts: { message?: string; note?: string; design?: string; sendEmails: boolean }) {
  const results: { email: string; ok: boolean; code?: string; error?: string }[] = [];
  if (rows.length > 100) return { error: "Please do up to 100 at a time" as const, results };
  for (const r of rows) {
    const email = String(r.email || "").trim().toLowerCase(), amount = Math.round(Number(r.amount) * 100) / 100;
    if (!emailOk(email) || !(amount >= 1 && amount <= 500)) { results.push({ email, ok: false, error: !emailOk(email) ? "bad email" : "amount must be £1-£500" }); continue; }
    try {
      const code = await uniqueCode();
      await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, purchaser_name, recipient_name, recipient_email, message, paid_at, expires_at, source, note, design, no_auto_send)
        VALUES (${code}, ${amount}, ${amount}, 'active', '1stRep', ${String(r.name || "").trim().slice(0, 80) || null}, ${email}, ${String(opts.message || "").trim().slice(0, 400) || null}, NOW(),
        NOW() + (${VOUCHER_EXPIRY_MONTHS} || ' months')::interval, 'admin', ${String(opts.note || "").trim().slice(0, 200) || "Bulk issue"}, ${designOf(opts.design).key}, ${!opts.sendEmails})`);
      results.push({ email, ok: true, code });
    } catch (e: any) { results.push({ email, ok: false, error: "could not create" }); }
  }
  return { results };
}

/** Puts voucher money back when the order it paid for was cancelled or refunded. Safe to run again and again. */
export async function restoreCancelledOrderVouchers(): Promise<number> {
  const rows = (await db.execute(sql`SELECT r.order_id, r.voucher_id, o.order_number, o.customer_email,
      COALESCE(SUM(r.amount) FILTER (WHERE r.kind = 'order'), 0) AS used,
      COALESCE(SUM(r.amount) FILTER (WHERE r.kind IN ('restore', 'restore_skipped')), 0) AS back
    FROM gift_voucher_redemptions r JOIN customer_orders o ON o.id = r.order_id
    WHERE o.status IN ('cancelled', 'refunded') AND r.kind IN ('order', 'restore', 'restore_skipped')
    GROUP BY r.order_id, r.voucher_id, o.order_number, o.customer_email
    HAVING COALESCE(SUM(r.amount) FILTER (WHERE r.kind = 'order'), 0) - COALESCE(SUM(r.amount) FILTER (WHERE r.kind IN ('restore', 'restore_skipped')), 0) > 0.004 LIMIT 20`)).rows as any[];
  let n = 0;
  for (const r of rows) {
    const amt = Math.round((Number(r.used) - Number(r.back)) * 100) / 100;
    const upd: any = (await db.execute(sql`UPDATE gift_vouchers SET balance = balance + ${amt}, expires_at = CASE WHEN kind = 'influencer' THEN NULL ELSE GREATEST(COALESCE(expires_at, NOW()), NOW() + INTERVAL '30 days') END
      WHERE id = ${r.voucher_id} AND status = 'active' RETURNING balance, code, design, initial_amount, recipient_name, expires_at, kind`)).rows[0];
    if (!upd) {
      await db.execute(sql`INSERT INTO gift_voucher_redemptions (voucher_id, order_id, amount, balance_after, kind, note) VALUES (${r.voucher_id}, ${r.order_id}, ${amt}, 0, 'restore_skipped', ${`order ${r.order_number} was cancelled but the voucher is void, so nothing was put back`})`);
      continue;
    }
    await db.execute(sql`INSERT INTO gift_voucher_redemptions (voucher_id, order_id, amount, balance_after, kind, note) VALUES (${r.voucher_id}, ${r.order_id}, ${amt}, ${upd.balance}, 'restore', ${`order ${r.order_number} was cancelled/refunded: money put back`})`);
    if (upd.kind === "influencer") { n++; continue; } // influencer credit: put back quietly, no gift-voucher email or alert
    await db.execute(sql`INSERT INTO admin_notifications (type, title, message, link, is_read) VALUES ('system', 'Gift voucher money put back', ${`Order ${r.order_number} was cancelled/refunded, so £${money(amt)} went back onto voucher ${upd.code}. Remember to refund only the card part to the customer.`}, '/admin/marketing', false)`).catch(() => {});
    if (emailOk(r.customer_email)) {
      const m = restoredEmail({ ...upd, balance: upd.balance }, amt);
      await sendEmail(r.customer_email, m.subject, m.html).catch(() => {});
    }
    n++;
  }
  return n;
}

/** Month-by-month sold / spent / put back, and what is still owed. */
export async function voucherAccounting() {
  const months = (await db.execute(sql`WITH s AS (
      SELECT date_trunc('month', paid_at) m, COALESCE(SUM(initial_amount) FILTER (WHERE source = 'web'), 0) sold, COALESCE(SUM(initial_amount) FILTER (WHERE source = 'admin'), 0) issued
      FROM gift_vouchers WHERE paid_at IS NOT NULL AND kind = 'gift' AND status IN ('active', 'void') GROUP BY 1),
    r AS (SELECT date_trunc('month', created_at) m, COALESCE(SUM(amount) FILTER (WHERE kind = 'order'), 0) online, COALESCE(SUM(amount) FILTER (WHERE kind = 'shop'), 0) shop, COALESCE(SUM(amount) FILTER (WHERE kind = 'restore'), 0) restored
      FROM gift_voucher_redemptions WHERE voucher_id IN (SELECT id FROM gift_vouchers WHERE kind = 'gift') GROUP BY 1)
    SELECT to_char(COALESCE(s.m, r.m), 'YYYY-MM') AS month, COALESCE(s.sold, 0) AS sold, COALESCE(s.issued, 0) AS issued, COALESCE(r.online, 0) AS online, COALESCE(r.shop, 0) AS shop, COALESCE(r.restored, 0) AS restored
    FROM s FULL JOIN r ON s.m = r.m ORDER BY 1 DESC LIMIT 24`)).rows;
  const t: any = (await db.execute(sql`SELECT
      COALESCE(SUM(balance) FILTER (WHERE status = 'active' AND source = 'web' AND (expires_at IS NULL OR expires_at > NOW())), 0) AS owed_paid,
      COALESCE(SUM(balance) FILTER (WHERE status = 'active' AND source = 'admin' AND (expires_at IS NULL OR expires_at > NOW())), 0) AS owed_free,
      COALESCE(SUM(balance) FILTER (WHERE status = 'active' AND source = 'web' AND expires_at <= NOW()), 0) AS expired_paid
    FROM gift_vouchers WHERE kind = 'gift'`)).rows[0];
  return { months, owedPaid: Number(t.owed_paid), owedFree: Number(t.owed_free), expiredUnspentPaid: Number(t.expired_paid) };
}

// ───────────────────────────── background + routes ─────────────────────────────

export async function runVoucherTick() {
  // 1. Paid but the buyer closed the page? Ask Square. Often while it is fresh, then less and less.
  const pending = (await db.execute(sql`SELECT id FROM gift_vouchers WHERE status = 'pending_payment' AND square_order_id IS NOT NULL AND created_at < NOW() - INTERVAL '90 seconds' AND created_at > NOW() - INTERVAL '14 days'
    AND (last_checked_at IS NULL OR last_checked_at < NOW() - (CASE WHEN created_at > NOW() - INTERVAL '1 hour' THEN INTERVAL '1 minute' WHEN created_at > NOW() - INTERVAL '3 days' THEN INTERVAL '15 minutes' ELSE INTERVAL '6 hours' END))
    ORDER BY created_at LIMIT 30`)).rows as any[];
  for (const p of pending) { await db.execute(sql`UPDATE gift_vouchers SET last_checked_at = NOW() WHERE id = ${p.id}`); await confirmVoucherPayment(p.id); }

  // 2. Abandoned for two weeks: one last look at Square, then close the payment link so nobody can pay for a voucher we have deleted
  const stale = (await db.execute(sql`SELECT id, payment_link_id FROM gift_vouchers WHERE status = 'pending_payment' AND created_at < NOW() - INTERVAL '14 days' LIMIT 20`)).rows as any[];
  for (const st of stale) {
    const state = await confirmVoucherPayment(st.id);
    if (state !== "pending") continue;
    if (st.payment_link_id) { try { await square().checkout.paymentLinks.delete({ id: st.payment_link_id }); } catch (e: any) { if (e?.statusCode !== 404) { console.warn("[Voucher] could not close payment link, keeping the row:", e?.message || e); continue; } } }
    await db.execute(sql`DELETE FROM gift_vouchers WHERE id = ${st.id} AND status = 'pending_payment'`);
  }
  await db.execute(sql`DELETE FROM gift_vouchers WHERE status = 'pending_payment' AND square_order_id IS NULL AND created_at < NOW() - INTERVAL '1 day'`);

  // 3. Scheduled gifts that are due, and any whose email failed before (retried less and less often, then the team is alerted)
  const due = (await db.execute(sql`SELECT id FROM gift_vouchers WHERE status = 'active' AND sent_at IS NULL AND NOT no_auto_send AND (send_at IS NULL OR send_at <= NOW()) AND paid_at < NOW() - INTERVAL '20 seconds'
    AND send_attempts < 10 AND (last_send_try_at IS NULL OR last_send_try_at < NOW() - (send_attempts * INTERVAL '2 minutes')) ORDER BY paid_at LIMIT 20`)).rows as any[];
  for (const d of due) { await sendRecipient(d.id); await new Promise((x) => setTimeout(x, 1100)); }
  // receipts that failed
  const rcpt = (await db.execute(sql`SELECT id FROM gift_vouchers WHERE status = 'active' AND source = 'web' AND NOT for_self AND receipt_sent_at IS NULL AND lower(purchaser_email) <> lower(recipient_email)
    AND paid_at > NOW() - INTERVAL '3 days' AND paid_at < NOW() - INTERVAL '2 minutes' AND receipt_attempts < 6
    AND (last_receipt_try_at IS NULL OR last_receipt_try_at < NOW() - ((receipt_attempts + 1) * INTERVAL '3 minutes')) LIMIT 10`)).rows as any[];
  for (const r of rcpt) { await sendReceipt(r.id); await new Promise((x) => setTimeout(x, 1100)); }

  // 4. Money back onto vouchers for cancelled / refunded orders
  await restoreCancelledOrderVouchers();

  // 5. 30-day expiry reminder, once, only if there is money left
  const soon = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE status = 'active' AND balance > 0 AND sent_at IS NOT NULL AND expiry_reminded_at IS NULL
    AND expires_at > NOW() AND expires_at < NOW() + INTERVAL '30 days' LIMIT 15`)).rows as any[];
  for (const v of soon) {
    const claimed: any = (await db.execute(sql`UPDATE gift_vouchers SET expiry_reminded_at = NOW() WHERE id = ${v.id} AND expiry_reminded_at IS NULL RETURNING id`)).rows[0];
    if (claimed && emailOk(v.recipient_email)) { const m = expiryEmail(v); await sendEmail(v.recipient_email, m.subject, m.html); await new Promise((x) => setTimeout(x, 1100)); }
  }
}

export function startVoucherScheduler() {
  let running = false;
  const tick = async () => { if (running) return; running = true; try { await runVoucherTick(); } catch (e: any) { console.error("[Voucher] tick failed:", e?.message || e); } finally { running = false; } };
  setTimeout(tick, 30 * 1000);
  setInterval(tick, 60 * 1000);
  console.log("🎁 Gift voucher scheduler started");
}

const csvCell = (x: any) => { const s = String(x ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function registerVoucherRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  app.get("/api/vouchers/config", (_req, res) => res.json({ amounts: VOUCHER_AMOUNTS, min: VOUCHER_MIN, max: VOUCHER_MAX, expiryMonths: VOUCHER_EXPIRY_MONTHS, designs: DESIGNS }));

  app.post("/api/vouchers/start", async (req, res) => {
    try {
      const b = req.body || {};
      const origin = `${req.get("host")?.includes("1strep.com") ? "https" : req.protocol}://${req.get("host")}`;
      const r = await startVoucherPurchase({ amount: Number(b.amount), purchaserName: b.purchaserName, purchaserEmail: b.purchaserEmail, recipientName: b.recipientName, recipientEmail: b.recipientEmail, message: b.message, sendOn: b.sendOn || null, sendTime: b.sendTime || null, design: b.design, forSelf: !!b.forSelf, origin, ip: req.ip });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      res.json({ checkoutUrl: r.checkoutUrl, voucherId: r.voucherId });
    } catch (e: any) { console.error("[Voucher] start error:", e); res.status(500).json({ error: "Something went wrong. Please try again." }); }
  });

  app.get("/api/vouchers/status/:id", async (req, res) => {
    try { res.json(await voucherPublicStatus(req.params.id)); } catch { res.json({ state: "pending" }); }
  });
  app.post("/api/vouchers/check", async (req, res) => {
    try { res.json(await checkVoucherForCheckout(String(req.body?.code || ""), Number(req.body?.remaining) || 0, req.ip || "", (req as any).user?.id || (req as any).session?.userId || null)); } catch { res.status(500).json({ valid: false, error: "Could not check that code. Please try again." }); }
  });
  app.post("/api/vouchers/balance", async (req, res) => {
    try { res.json(await voucherBalanceLookup(String(req.body?.code || ""), req.ip || "")); } catch { res.status(500).json({ valid: false, error: "Could not check that code. Please try again." }); }
  });

  app.get("/api/admin/vouchers", auth, admin, async (_req, res) => {
    const rows = (await db.execute(sql`SELECT id, code, initial_amount AS "initialAmount", balance, status, purchaser_name AS "purchaserName", purchaser_email AS "purchaserEmail",
      recipient_name AS "recipientName", recipient_email AS "recipientEmail", send_at AS "sendAt", sent_at AS "sentAt", send_attempts AS "sendAttempts", no_auto_send AS "noAutoSend", expires_at AS "expiresAt", paid_at AS "paidAt", source, note, design, created_at AS "createdAt"
      FROM gift_vouchers WHERE kind = 'gift' AND (status <> 'pending_payment' OR created_at > NOW() - INTERVAL '2 days') ORDER BY created_at DESC LIMIT 500`)).rows;
    const t: any = (await db.execute(sql`SELECT COALESCE(SUM(initial_amount) FILTER (WHERE status IN ('active','void') AND source = 'web'),0) AS sold,
      COALESCE(SUM(balance) FILTER (WHERE status = 'active' AND (expires_at IS NULL OR expires_at > NOW())),0) AS outstanding,
      COUNT(*) FILTER (WHERE status = 'active' AND balance > 0 AND (expires_at IS NULL OR expires_at > NOW())) AS active,
      COALESCE((SELECT SUM(amount) FROM gift_voucher_redemptions r2 WHERE r2.kind IN ('order','shop') AND r2.voucher_id IN (SELECT id FROM gift_vouchers WHERE kind = 'gift')),0) AS redeemed FROM gift_vouchers WHERE kind = 'gift'`)).rows[0];
    res.json({ vouchers: rows, totals: { sold: Number(t.sold), outstanding: Number(t.outstanding), active: Number(t.active), redeemed: Number(t.redeemed) }, designs: DESIGNS });
  });
  app.get("/api/admin/vouchers.csv", auth, admin, async (_req, res) => {
    const rows = (await db.execute(sql`SELECT code, initial_amount, balance, status, source, purchaser_name, purchaser_email, recipient_name, recipient_email, design, paid_at, sent_at, expires_at, note FROM gift_vouchers WHERE kind = 'gift' AND status <> 'pending_payment' ORDER BY created_at DESC`)).rows as any[];
    const cols = ["code", "initial_amount", "balance", "status", "source", "purchaser_name", "purchaser_email", "recipient_name", "recipient_email", "design", "paid_at", "sent_at", "expires_at", "note"];
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="gift-vouchers-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send([cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c] instanceof Date ? r[c].toISOString() : r[c])).join(","))].join("\n"));
  });
  app.get("/api/admin/vouchers/:id/history", auth, admin, async (req, res) => {
    const rows = (await db.execute(sql`SELECT r.created_at AS "at", r.kind, r.amount, r.balance_after AS "balanceAfter", r.note, o.order_number AS "orderNumber"
      FROM gift_voucher_redemptions r LEFT JOIN customer_orders o ON o.id = r.order_id WHERE r.voucher_id = ${req.params.id} ORDER BY r.id`)).rows;
    res.json(rows);
  });

  // Printable PDF of a voucher. The voucher id is the secret (it is only in the emails and the buyer's thanks page).
  app.get("/api/vouchers/pdf/:id", async (req, res) => {
    try {
      const v: any = (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${req.params.id} AND status = 'active'`)).rows[0];
      if (!v) return res.status(404).send("Voucher not found");
      const path = await import("path"), fs = await import("fs");
      // @ts-ignore pdfkit ships no type declarations
      const PDFDocument = (await import("pdfkit")).default as any;
      const img = [path.join(process.cwd(), "dist/public/vouchers", `design-${designOf(v.design).key}.jpg`), path.join(process.cwd(), "client/public/vouchers", `design-${designOf(v.design).key}.jpg`)].find((p) => fs.existsSync(p));
      const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: "1stRep Gift Voucher" } });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="1stRep-gift-voucher-${v.code}.pdf"`);
      doc.pipe(res);
      const W = 595.28;
      doc.rect(0, 0, W, 842).fill("#ffffff");
      if (img) doc.image(img, 0, 0, { width: W });
      const top = 228;
      doc.roundedRect(60, top, W - 120, 232, 8).fill("#111111");
      doc.fillColor("#bbbbbb").font("Helvetica").fontSize(11).text("1STREP GIFT VOUCHER", 60, top + 24, { width: W - 120, align: "center", characterSpacing: 4 });
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(64).text(`£${money(Number(v.balance) < Number(v.initial_amount) ? Number(v.balance) : Number(v.initial_amount))}`, 60, top + 56, { width: W - 120, align: "center" });
      doc.roundedRect(W / 2 - 130, top + 150, 260, 46, 4).fill("#ffffff");
      doc.fillColor("#111111").font("Helvetica-Bold").fontSize(24).text(v.code, W / 2 - 130, top + 162, { width: 260, align: "center", characterSpacing: 2 });
      if (v.expires_at) doc.fillColor("#999999").font("Helvetica").fontSize(10).text(`Valid until ${dateUk(v.expires_at)}`, 60, top + 214, { width: W - 120, align: "center" });
      let y = top + 254;
      if (v.recipient_name) { doc.fillColor("#111111").font("Helvetica-Bold").fontSize(16).text(`For ${v.recipient_name}`, 60, y, { width: W - 120 }); y += 28; }
      if (v.message) {
        doc.fillColor("#333333").font("Helvetica-Oblique").fontSize(13).text(`"${v.message}"`, 60, y, { width: W - 120 }); y = doc.y + 6;
        if (v.purchaser_name && !v.for_self && v.source === "web") { doc.font("Helvetica").fontSize(11).fillColor("#666666").text(`From ${v.purchaser_name}`, 60, y, { width: W - 120 }); y = doc.y; }
        y += 16;
      }
      doc.fillColor("#111111").font("Helvetica-Bold").fontSize(12).text("How to use it", 60, y); y += 20;
      doc.font("Helvetica").fontSize(11).fillColor("#333333").text("1. Choose your items at 1strep.com\n2. At checkout, type the code above into the Gift voucher box and press Apply\n3. If you spend less than the full amount, the rest stays on your code for next time\n\nCheck your balance any time at 1strep.com/gift-vouchers/balance", 60, y, { width: W - 120, lineGap: 3 });
      doc.fillColor("#888888").font("Helvetica").fontSize(8).text("Can be used online at 1strep.com, in one or more orders, until the balance is used up or the voucher expires. Cannot be exchanged for cash or used to buy another voucher. Keep your code safe: anyone who has it can spend it. Questions? info@1strep.com", 60, 786, { width: W - 120, align: "center" });
      doc.end();
    } catch (e: any) { console.error("[Voucher] pdf error:", e); if (!res.headersSent) res.status(500).send("Could not make the PDF"); }
  });

  // Accounting: what has been sold, spent, put back and is still owed, month by month
  app.get("/api/admin/vouchers/accounting", auth, admin, async (_req, res) => res.json(await voucherAccounting()));
  app.get("/api/admin/vouchers/movements.csv", auth, admin, async (_req, res) => {
    const rows = (await db.execute(sql`SELECT paid_at AS at, code, CASE WHEN source = 'web' THEN 'sold' ELSE 'issued free' END AS type, initial_amount AS amount, NULL::text AS order_number, note FROM gift_vouchers WHERE paid_at IS NOT NULL AND status IN ('active', 'void')
      UNION ALL SELECT r.created_at, v.code, r.kind, r.amount, o.order_number, r.note FROM gift_voucher_redemptions r JOIN gift_vouchers v ON v.id = r.voucher_id LEFT JOIN customer_orders o ON o.id = r.order_id ORDER BY 1`)).rows as any[];
    const cols = ["at", "code", "type", "amount", "order_number", "note"];
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="gift-voucher-movements-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send([cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c] instanceof Date ? r[c].toISOString() : r[c])).join(","))].join("\n"));
  });

  const who = async (req: any) => { const u: any = (await db.execute(sql`SELECT first_name, last_name, username FROM users WHERE id = ${req.user.id}`)).rows[0]; return `${u?.first_name || ""} ${u?.last_name || ""}`.trim() || u?.username || "admin"; };
  const reply = (res: any, r: { ok: boolean; error?: string } & Record<string, any>) => r.ok ? res.json({ success: true, ...r }) : res.status(409).json({ error: r.error });

  app.post("/api/admin/vouchers/:id/resend", auth, admin, async (req, res) => {
    const ok = await sendRecipient(req.params.id);
    if (!ok) return res.status(409).json({ error: "Could not send. Check the voucher is active and has a valid email." });
    res.json({ success: true });
  });
  app.post("/api/admin/vouchers/:id/void", auth, admin, async (req, res) => {
    const r: any = await db.execute(sql`UPDATE gift_vouchers SET status = 'void', note = COALESCE(note || ' | ', '') || ${"Voided " + new Date().toISOString().slice(0, 10) + " by " + (await who(req))} WHERE id = ${req.params.id} AND status = 'active'`);
    if (!r.rowCount) return res.status(409).json({ error: "Only an active voucher can be voided" });
    res.json({ success: true });
  });
  app.post("/api/admin/vouchers/:id/adjust", auth, admin, async (req, res) => reply(res, await adminAdjustBalance(req.params.id, Math.round(Number(req.body?.newBalance) * 100) / 100, String(req.body?.reason || ""), await who(req))));
  app.post("/api/admin/vouchers/:id/extend", auth, admin, async (req, res) => reply(res, await adminExtend(req.params.id, Number(req.body?.months), await who(req))));
  app.post("/api/admin/vouchers/:id/recipient", auth, admin, async (req, res) => reply(res, await adminChangeRecipient(req.params.id, String(req.body?.email || ""), req.body?.name || null)));
  app.post("/api/admin/vouchers/redeem-in-shop", auth, admin, async (req, res) => reply(res, await adminRedeemInShop(String(req.body?.code || ""), Math.round(Number(req.body?.amount) * 100) / 100, String(req.body?.note || ""), await who(req))));
  app.post("/api/admin/vouchers/bulk", auth, admin, async (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 101) : [];
    if (!rows.length) return res.status(400).json({ error: "Add at least one line" });
    const r = await adminBulkIssue(rows, { message: req.body?.message, note: req.body?.note, design: req.body?.design, sendEmails: req.body?.sendEmails !== false });
    if ("error" in r && r.error) return res.status(400).json({ error: r.error });
    res.json({ success: true, results: r.results });
  });

  app.post("/api/admin/vouchers/issue", auth, admin, async (req, res) => {
    try {
      const b = req.body || {};
      const amount = Math.round(Number(b.amount) * 100) / 100;
      if (!(amount >= 1 && amount <= 500)) return res.status(400).json({ error: "Amount must be between £1 and £500" });
      const email = String(b.recipientEmail || "").trim().toLowerCase();
      if (!emailOk(email)) return res.status(400).json({ error: "Enter a valid email address" });
      const code = await uniqueCode();
      const row: any = (await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, purchaser_name, recipient_name, recipient_email, message, paid_at, expires_at, source, note, design)
        VALUES (${code}, ${amount}, ${amount}, 'active', '1stRep', ${String(b.recipientName || "").trim().slice(0, 80) || null}, ${email}, ${String(b.message || "").trim().slice(0, 400) || null}, NOW(),
        NOW() + (${VOUCHER_EXPIRY_MONTHS} || ' months')::interval, 'admin', ${String(b.note || "").trim().slice(0, 200) || "Issued by admin"}, ${designOf(b.design).key}) RETURNING id`)).rows[0];
      if (b.sendEmail === false) await db.execute(sql`UPDATE gift_vouchers SET no_auto_send = TRUE WHERE id = ${row.id}`);
      const sent = b.sendEmail === false ? false : await sendRecipient(row.id);
      res.json({ success: true, id: row.id, code, emailed: sent });
    } catch (e: any) { console.error("[Voucher] issue error:", e); res.status(500).json({ error: "Could not issue the voucher" }); }
  });
}
