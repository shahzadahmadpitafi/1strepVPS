/**
 * Checkout protection test (run on the server after a deploy):   npx tsx server/tools/checkoutGuardTest.ts
 *  1. a payment link for far less than the basket is worth is refused (before anything reaches Square)
 *  2. an order with a made-up Square payment id is saved as UNPAID / pending with a loud note + admin alert, and the
 *     customer gets no confirmation
 *  3. replaying a real, already-used payment id does not create a second order
 * The test order uses voucher-test@example.com and is deleted afterwards; stock is put back.
 */
import "dotenv/config";
import crypto from "crypto";
import { db } from "../db";
import { sql } from "drizzle-orm";

const BASE = "http://127.0.0.1:" + (process.env.PORT || "5000");
// Safety: this test posts real orders to the site at BASE. It must never mix a staging database with the live site (port 5000).
if (/_stg/.test(process.env.DATABASE_URL || "") && !(process.env.PORT && process.env.PORT !== "5000")) { console.error("Refusing to run: DATABASE_URL is a staging database but PORT is not set to the staging server (the default, 5000, is the LIVE site)."); process.exit(2); }
let failed = false;
const out: string[] = [];
const check = (name: string, ok: boolean, detail = "") => { out.push(`${ok ? "PASS" : "FAIL"}  ${name} ${detail}`); if (!ok) failed = true; };
const post = async (path: string, body: any) => { const r = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };

(async () => {
  const variant: any = (await db.execute(sql`SELECT v.id, v.product_id, v.size, v.color, v.stock_quantity AS stock, trim(p.name) AS name, p.retail_price AS price
      FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.is_active AND v.stock_quantity >= 5 AND p.sale_price IS NULL AND p.retail_price::numeric BETWEEN 20 AND 45 ORDER BY v.stock_quantity DESC LIMIT 1`)).rows[0];
  const price = Number(variant.price);
  const cart = [{ id: "t1", productId: variant.product_id, name: variant.name, price: String(price), quantity: 1, size: variant.size, color: variant.color }];
  const info = { firstName: "Guard", lastName: "Tester", email: "voucher-test@example.com", phone: "", address: "1 Test Street", city: "Testville", postalCode: "T1 1ST", country: "UK" };

  // 1. underpaying payment link
  const cheap = await post("/api/square/create-checkout", {
    amount: 1, currency: "GBP", customerEmail: info.email,
    lineItems: [{ name: variant.name, quantity: 1, basePriceMoney: { amount: 100, currency: "GBP" } }],
    redirectUrl: "https://1strep.com/checkout/complete", cartItems: cart, customerInfo: info, subtotal: price, shipping: 0, total: 1,
  });
  check("a payment link for £1 on a £" + price.toFixed(2) + " basket is refused", cheap.status === 400 && /basket total/i.test(cheap.j.error || ""), `(${cheap.status} ${cheap.j.error || ""})`);

  // 2. made-up payment id
  const fakeId = "FAKE" + crypto.randomBytes(10).toString("hex");
  const bad = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: price, paymentMethod: "square", squarePaymentId: fakeId });
  const ord: any = bad.j.order ? (await db.execute(sql`SELECT * FROM customer_orders WHERE order_number = ${bad.j.order.orderNumber}`)).rows[0] : null;
  check("an order with a made-up payment id is held back (pending, unpaid)", !!ord && ord.status === "pending" && ord.is_paid === false, ord ? `(${ord.status}, paid ${ord.is_paid})` : `(${bad.status})`);
  check("the order carries a loud payment-check note", !!ord && /PAYMENT CHECK FAILED/.test(ord.notes || ""));
  const note: any = (await db.execute(sql`SELECT type, title FROM admin_notifications WHERE created_at > NOW() - INTERVAL '2 minutes' AND title LIKE '%payment check%' ORDER BY created_at DESC LIMIT 1`)).rows[0];
  check("admins get a payment-check alert", !!note && note.type === "payment_failed");

  // 3. replay of a genuine, already-used payment id
  const real: any = (await db.execute(sql`SELECT payment_intent_id FROM customer_orders WHERE channel = 'website' AND payment_method = 'square' AND is_paid ORDER BY order_date DESC LIMIT 1`)).rows[0];
  const ordersBefore = Number(((await db.execute(sql`SELECT count(*) n FROM customer_orders`)).rows[0] as any).n);
  const replay = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: price, paymentMethod: "square", squarePaymentId: real.payment_intent_id });
  const ordersAfter = Number(((await db.execute(sql`SELECT count(*) n FROM customer_orders`)).rows[0] as any).n);
  check("replaying a payment id that already has an order creates nothing new", replay.j.duplicate === true && ordersBefore === ordersAfter);

  // tidy up
  if (ord) {
    await db.execute(sql`DELETE FROM customer_order_status_history WHERE order_id = ${ord.id}`);
    await db.execute(sql`DELETE FROM customer_order_items WHERE order_id = ${ord.id}`);
    await db.execute(sql`DELETE FROM customer_orders WHERE id = ${ord.id}`);
  }
  await db.execute(sql`DELETE FROM admin_notifications WHERE created_at > NOW() - INTERVAL '10 minutes' AND (message LIKE '%Guard Tester%' OR title LIKE '%payment check%')`);
  await db.execute(sql`UPDATE product_variants SET stock_quantity = ${variant.stock} WHERE id = ${variant.id}`);
  await db.execute(sql`DELETE FROM stock_audit WHERE variant_id = ${variant.id} AND changed_at > NOW() - INTERVAL '10 minutes'`);
  try { const m = await import("../squarePosSync"); await m.pushStockToSquare([variant.id]); } catch { /* the 5-minute sync will fix it */ }

  console.log(out.join("\n"));
  console.log(failed ? "\nRESULT: FAIL" : "\nRESULT: ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("TEST ERROR:", e?.message || e); process.exit(2); });
