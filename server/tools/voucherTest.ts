/**
 * Gift voucher test (run on the server after a deploy):   npx tsx server/tools/voucherTest.ts
 * Needs the site running on localhost:5000. It makes throw-away vouchers and 3 throw-away orders (customer
 * voucher-test@example.com), checks the voucher maths and the checkout, then removes all of it and puts the stock back.
 * It never contacts Square and sends no real email (the test address cannot receive mail).
 */
import "dotenv/config";
import crypto from "crypto";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { normaliseVoucherCode, newVoucherCode, priceVoucher, redeemVoucher, startVoucherPurchase, recipientEmail, receiptEmail } from "../giftVouchers";

const BASE = "http://127.0.0.1:" + (process.env.PORT || "5000");
// Safety: this test posts real orders to the site at BASE. It must never mix a staging database with the live site (port 5000).
if (/_stg/.test(process.env.DATABASE_URL || "") && !(process.env.PORT && process.env.PORT !== "5000")) { console.error("Refusing to run: DATABASE_URL is a staging database but PORT is not set to the staging server (the default, 5000, is the LIVE site)."); process.exit(2); }
let failed = false;
const out: string[] = [];
const check = (name: string, ok: boolean, detail = "") => { out.push(`${ok ? "PASS" : "FAIL"}  ${name} ${detail}`); if (!ok) failed = true; };
const TEST_EMAIL = "voucher-test@example.com";

async function mkVoucher(amount: number, extra: Partial<{ status: string; expires: string; balance: number }> = {}) {
  const code = newVoucherCode();
  const r: any = (await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, recipient_name, recipient_email, paid_at, expires_at, source, note, no_auto_send)
    VALUES (${code}, ${amount}, ${extra.balance ?? amount}, ${extra.status || "active"}, 'Test', ${TEST_EMAIL}, NOW(), ${extra.expires || new Date(Date.now() + 365 * 864e5).toISOString()}, 'admin', 'AUTOMATED TEST', TRUE) RETURNING id`)).rows[0];
  return { id: r.id as string, code };
}

(async () => {
  // ── code handling
  const c = newVoucherCode();
  check("code looks like 1R-XXXX-XXXX", /^1R-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(c), `(${c})`);
  check("typed code is tidied", normaliseVoucherCode(" 1r abcd-efgh ") === "1R-ABCD-EFGH" && normaliseVoucherCode("SAVE20") === null);

  // ── pricing
  const v = await mkVoucher(25);
  let p: any = await priceVoucher(v.code.toLowerCase(), 40);
  check("voucher covers its balance when the basket is bigger", p.amount === 25 && p.balance === 25);
  p = await priceVoucher(v.code, 10);
  check("voucher covers only the basket when the basket is smaller", p.amount === 10);
  const expired = await mkVoucher(25, { expires: new Date(Date.now() - 864e5).toISOString() });
  check("expired voucher refused", !!(await priceVoucher(expired.code, 40) as any).error);
  const voided = await mkVoucher(25, { status: "void" });
  check("voided voucher refused", !!(await priceVoucher(voided.code, 40) as any).error);
  const empty = await mkVoucher(25, { balance: 0 });
  check("used-up voucher refused", !!(await priceVoucher(empty.code, 40) as any).error);
  check("unknown code refused", !!(await priceVoucher("1R-ZZZZ-ZZZZ", 40) as any).error);

  // ── spending can never go below zero, even at the same instant
  const race = await mkVoucher(25);
  const [r1, r2] = await Promise.all([redeemVoucher(race.id, 20, "test-order-a"), redeemVoucher(race.id, 20, "test-order-b")]);
  const winners = [r1, r2].filter((x) => x !== null).length;
  const left: any = (await db.execute(sql`SELECT balance FROM gift_vouchers WHERE id = ${race.id}`)).rows[0];
  check("two orders at the same time cannot spend the same money", winners === 1 && Number(left.balance) === 5, `(winners ${winners}, left £${left.balance})`);

  // ── buying: bad input is refused before anything is created
  const base = { purchaserName: "Test Buyer", purchaserEmail: TEST_EMAIL, recipientName: "Friend", recipientEmail: TEST_EMAIL, origin: "https://1strep.com" };
  const before = Number(((await db.execute(sql`SELECT count(*) n FROM gift_vouchers`)).rows[0] as any).n);
  const bad = [await startVoucherPurchase({ ...base, amount: 5 }), await startVoucherPurchase({ ...base, amount: 5000 }), await startVoucherPurchase({ ...base, amount: 25, recipientEmail: "nope" }), await startVoucherPurchase({ ...base, amount: 25, purchaserName: "" }), await startVoucherPurchase({ ...base, amount: 25, sendOn: "2030-13-45" })];
  const after = Number(((await db.execute(sql`SELECT count(*) n FROM gift_vouchers`)).rows[0] as any).n);
  check("bad purchase requests are refused and create nothing", bad.every((b) => !b.ok) && before === after, `(${bad.map((b) => b.error?.slice(0, 22)).join(" | ")})`);

  // ── emails render safely
  const mail = recipientEmail({ source: "web", purchaser_name: "Sam <b>", recipient_name: "Alex", message: "<script>alert(1)</script> Merry Christmas", initial_amount: "50", code: "1R-ABCD-EFGH", expires_at: new Date(Date.now() + 864e5 * 300) });
  check("voucher email shows the code and amount, and escapes the message", mail.html.includes("1R-ABCD-EFGH") && mail.html.includes("50.00") && !mail.html.includes("<script>"));
  check("receipt email mentions the delivery date for a scheduled gift", receiptEmail({ purchaser_name: "Sam", recipient_name: "Alex", recipient_email: "a@b.co", initial_amount: "25", send_at: new Date(Date.now() + 864e5 * 10).toISOString() }).html.includes("will be emailed"));

  // ── real checkout on the running site
  const variant: any = (await db.execute(sql`SELECT v.id, v.product_id, v.size, v.color, v.stock_quantity AS stock, trim(p.name) AS name, p.retail_price AS price, p.sale_price
      FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.is_active AND v.stock_quantity >= 5 AND p.sale_price IS NULL AND p.retail_price::numeric BETWEEN 10 AND 40 ORDER BY v.stock_quantity DESC LIMIT 1`)).rows[0];
  const price = Number(variant.price);
  const orderIds: string[] = [];
  const post = async (body: any) => { const r = await fetch(BASE + "/api/orders/create-confirmed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
  const cart = [{ id: "t1", productId: variant.product_id, name: variant.name, price: String(price), quantity: 1, size: variant.size, color: variant.color }];
  const info = { firstName: "Voucher", lastName: "Tester", email: TEST_EMAIL, phone: "", address: "1 Test Street", city: "Testville", postalCode: "T1 1ST", country: "UK" };

  const full = await mkVoucher(100);
  const o1 = await post({ customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { id: `voucher:${full.id}`, code: full.code, discountAmount: price } });
  check("voucher that covers everything places an order with no card payment", (o1.status === 200 || o1.status === 201) && o1.j.success === true, `(${o1.status} ${o1.j.error || o1.j.order?.orderNumber || ""})`);
  const ord: any = o1.j.order ? (await db.execute(sql`SELECT * FROM customer_orders WHERE order_number = ${o1.j.order.orderNumber}`)).rows[0] : null;
  if (ord) orderIds.push(ord.id);
  check("order total is zero and marked paid", !!ord && Number(ord.total_amount) === 0 && ord.is_paid === true && ord.payment_method === "voucher" && ord.coupon_id === null, ord ? `(total ${ord.total_amount}, ${ord.payment_method})` : "");
  const bal: any = (await db.execute(sql`SELECT balance FROM gift_vouchers WHERE id = ${full.id}`)).rows[0];
  check("voucher balance went down by the order amount", Math.abs(Number(bal.balance) - (100 - price)) < 0.005, `(left £${bal.balance})`);
  const stockNow: any = (await db.execute(sql`SELECT stock_quantity s FROM product_variants WHERE id = ${variant.id}`)).rows[0];
  check("stock came off for the order", Number(stockNow.s) === Number(variant.stock) - 1);

  const small = await mkVoucher(5);
  const o2 = await post({ customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { id: `voucher:${small.id}`, code: small.code, discountAmount: 5 } });
  check("a voucher that does NOT cover the order cannot be used as the whole payment", o2.status === 400, `(${o2.status} ${o2.j.error || ""})`);
  const fake = await post({ customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { id: "voucher:does-not-exist", code: "1R-AAAA-AAAA", discountAmount: price } });
  check("a made-up voucher cannot be used as the whole payment", fake.status === 400);

  const o3 = await post({ customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: price - 5, paymentMethod: "square", squarePaymentId: "TEST-SQUARE-" + crypto.randomUUID(), coupon: { id: `voucher:${small.id}`, code: small.code, discountAmount: 5 } });
  const ord3: any = o3.j.order ? (await db.execute(sql`SELECT * FROM customer_orders WHERE order_number = ${o3.j.order.orderNumber}`)).rows[0] : null;
  if (ord3) orderIds.push(ord3.id);
  check("a part-paid order records the voucher part and the card part", !!ord3 && Math.abs(Number(ord3.discount_amount) - 5) < 0.005 && Math.abs(Number(ord3.total_amount) - (price - 5)) < 0.005, ord3 ? `(discount ${ord3.discount_amount}, total ${ord3.total_amount})` : `(${o3.status} ${o3.j.error || ""})`);
  const bal2: any = (await db.execute(sql`SELECT balance FROM gift_vouchers WHERE id = ${small.id}`)).rows[0];
  check("the small voucher is now empty", Number(bal2.balance) === 0, `(£${bal2.balance})`);

  // ── tidy up everything the test made
  for (const id of orderIds) {
    await db.execute(sql`DELETE FROM gift_voucher_redemptions WHERE order_id = ${id}`);
    await db.execute(sql`DELETE FROM customer_order_status_history WHERE order_id = ${id}`);
    await db.execute(sql`DELETE FROM customer_order_items WHERE order_id = ${id}`);
    await db.execute(sql`DELETE FROM customer_orders WHERE id = ${id}`);
  }
  await db.execute(sql`DELETE FROM gift_voucher_redemptions WHERE voucher_id IN (SELECT id FROM gift_vouchers WHERE note = 'AUTOMATED TEST')`);
  await db.execute(sql`DELETE FROM gift_vouchers WHERE note = 'AUTOMATED TEST'`);
  await db.execute(sql`UPDATE product_variants SET stock_quantity = ${variant.stock} WHERE id = ${variant.id}`);
  await db.execute(sql`DELETE FROM stock_audit WHERE variant_id = ${variant.id} AND changed_at > NOW() - INTERVAL '10 minutes'`);
  await db.execute(sql`DELETE FROM admin_notifications WHERE created_at > NOW() - INTERVAL '10 minutes' AND (message LIKE '%voucher-test%' OR message LIKE '%Voucher Tester%' OR message LIKE '%1ST-%' AND message LIKE '%Voucher Tester%')`).catch(() => {});
  try { const m = await import("../squarePosSync"); await m.pushStockToSquare([variant.id]); } catch { /* the 5-minute sync will fix it */ }

  console.log(out.join("\n"));
  console.log(failed ? "\nRESULT: FAIL" : "\nRESULT: ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("TEST ERROR:", e?.message || e); process.exit(2); });
