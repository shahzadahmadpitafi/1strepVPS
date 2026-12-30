/**
 * One friendly reminder to a shopper who reached the payment page and did not pay.
 *
 *   npx tsx server/tools/recoveryBasket.ts --total 123.74 --date 2026-12-29          (checks and shows the email, sends nothing)
 *   npx tsx server/tools/recoveryBasket.ts --total 123.74 --date 2026-12-29 --send
 *
 * Refuses to send if they have since ordered, have unsubscribed, anything is out of stock, or it was already sent.
 * The shopper's name and address are never printed.
 */
import "dotenv/config";
import fs from "fs";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { sendEmail } from "../email";
import { buildUnsubscribeUrl, buildOneClickUnsubscribeUrl } from "../weeklyEmailService";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : ""; };
const SEND = process.argv.includes("--send");
const LOG = ".recovery-sent";
const esc = (s: any) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
const money = (n: number) => `£${n.toFixed(2)}`;

async function main() {
  const total = arg("--total"), date = arg("--date");
  if (!total || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Give --total and --date");
  const rows = (await db.execute(sql`SELECT payment_link_id, customer_info, cart_items, total::numeric AS total, subtotal::numeric AS subtotal, created_at
    FROM pending_website_checkouts WHERE status = 'pending' AND total = ${total} AND created_at::date = ${date}::date`)).rows as any[];
  if (rows.length !== 1) throw new Error(`Expected one unpaid checkout, found ${rows.length}`);
  const c = rows[0];
  const email = String(c.customer_info?.email || "").trim().toLowerCase();
  if (!email.includes("@")) throw new Error("No email on this checkout");

  const paid = (await db.execute(sql`SELECT 1 FROM customer_orders WHERE lower(customer_email) = ${email} AND is_paid AND order_date > ${c.created_at} LIMIT 1`)).rows.length;
  if (paid) throw new Error("They have ordered since. Not sending.");
  const unsub = (await db.execute(sql`SELECT 1 FROM (SELECT lower(trim(email)) AS e FROM email_unsubscribes UNION SELECT lower(trim(email)) FROM newsletter_subscriptions WHERE unsubscribed_at IS NOT NULL) u WHERE e = ${email} LIMIT 1`)).rows.length;
  if (unsub) throw new Error("They have unsubscribed. Not sending.");
  if (fs.existsSync(LOG) && fs.readFileSync(LOG, "utf8").includes(c.payment_link_id)) throw new Error("Already sent for this checkout.");

  const items: any[] = c.cart_items || [];
  for (const it of items) {
    const v = (await db.execute(sql`SELECT stock_quantity FROM product_variants WHERE product_id = ${it.productId} AND lower(color) = lower(${it.color}) AND size = ${it.size} LIMIT 1`)).rows[0] as any;
    if (!v || Number(v.stock_quantity) < Number(it.quantity || 1)) throw new Error(`Out of stock: ${String(it.name).trim()} ${it.color} ${it.size}. Not sending.`);
  }

  const full = Number(c.subtotal), pay = Number(c.total), saving = full - pay;
  const first = String(c.customer_info?.firstName || "").trim().split(/\s+/)[0] || "there";
  const link = "https://1strep.com/shop-clean?utm_source=recovery&utm_medium=email&utm_campaign=boxing_day_basket";
  const subject = "Your 1stRep basket, with the saving until Thursday night";
  const list = items.map((it) => `<tr><td style="padding:8px 0;border-bottom:1px solid #2a2a2a;color:#fff">${esc(String(it.name).trim())}<br><span style="color:#999;font-size:12px">${esc(it.color)} &middot; size ${esc(it.size)}${Number(it.quantity) > 1 ? ` &middot; x${esc(it.quantity)}` : ""}</span></td><td align="right" style="padding:8px 0;border-bottom:1px solid #2a2a2a;color:#fff">${money(Number(it.price) * Number(it.quantity || 1))}</td></tr>`).join("");
  const html = (name: string, unsubUrl: string) => `<div style="background:#000;padding:24px;font-family:Inter,Arial,sans-serif"><div style="max-width:560px;margin:0 auto;background:#0a0a0a;border:1px solid #2a2a2a;padding:28px;color:#ddd;line-height:1.6">
    <img src="https://1strep.com/favicon.png" alt="1stRep" width="44" style="display:block;margin-bottom:18px">
    <p>Hi ${esc(name)},</p>
    <p>Good to see you back. It looks like your order didn't go through yesterday, so here is what you had in your basket:</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;border-collapse:collapse">${list}</table>
    <p style="font-size:18px;color:#fff"><strong>${money(pay)}</strong> <span style="color:#888;text-decoration:line-through;font-size:14px">${money(full)}</span><br><span style="font-size:14px;color:#ddd">That is ${money(saving)} off with our Boxing Day saving, with free delivery.</span></p>
    <p>The sale ends at midnight on <strong style="color:#fff">Thursday 31 December</strong>. Everything above was in stock when this was sent, and the saving applies automatically at checkout.</p>
    <p style="margin:24px 0"><a href="${link}" style="display:inline-block;background:#fff;color:#000;text-decoration:none;font-weight:700;padding:14px 28px">SHOP THE SALE</a></p>
    <p>If something went wrong while paying, just reply to this email and we'll sort it out.</p>
    <p>The 1stRep team</p>
    <p style="color:#777;font-size:12px;margin-top:28px">You're getting this because you started an order at 1strep.com. <a href="${unsubUrl}" style="color:#999">Unsubscribe</a></p></div></div>`;

  console.log("Checks passed: unpaid, not unsubscribed, all in stock, not sent before.");
  console.log("Subject:", subject);
  console.log(html("there", "#").replace(/<style[^>]*>.*?<\/style>/g, "").replace(/<\/(p|tr)>|<br>/g, "\n").replace(/<[^>]+>/g, " ").replace(/&middot;/g, "-").replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim());
  if (!SEND) { console.log("\n(not sent)"); return; }
  const ok = await sendEmail(email, subject, html(first, buildUnsubscribeUrl(email)), { headers: { "List-Unsubscribe": `<${buildOneClickUnsubscribeUrl(email)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
  if (!ok) throw new Error("The mail server did not accept it.");
  fs.appendFileSync(LOG, `${new Date().toISOString()} ${c.payment_link_id}\n`);
  console.log("\nSENT.");
}

main().then(() => process.exit(0)).catch((e) => { console.error("STOPPED:", e.message); process.exit(1); });
