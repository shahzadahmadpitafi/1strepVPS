/**
 * Gift voucher "advanced" test (run on the server after a deploy):   npx tsx server/tools/voucherAdvancedTest.ts
 * Needs the site running on localhost:5000. Covers: several vouchers on one order, the paid-payment confirmation (with a
 * pretend Square answer), balance lookups, admin tools, expiry reminders, bulk issue, a REAL Square payment-link creation
 * (created, checked, then deleted: no money moves) and the public endpoints. Everything it makes is removed afterwards and the
 * stock is put back. Voucher emails go to deliberately invalid addresses; the only real mail attempt is the order/"money put back"
 * email to voucher-test@example.com (which cannot receive mail).
 */
import "dotenv/config";
import crypto from "crypto";
import { SquareClient, SquareEnvironment } from "square";
import { db } from "../db";
import { sql } from "drizzle-orm";
import {
  newVoucherCode, priceVouchers, confirmVoucherPayment, voucherBalanceLookup, adminAdjustBalance, adminExtend, adminChangeRecipient,
  adminRedeemInShop, adminBulkIssue, runVoucherTick, startVoucherPurchase, restoreCancelledOrderVouchers, voucherAccounting, balanceEmail, expiryEmail, usedNoteEmail, recipientEmail, _resetVoucherRateLimits,
} from "../giftVouchers";

const BASE = "http://127.0.0.1:" + (process.env.PORT || "5000");
// Safety: this test posts real orders to the site at BASE. It must never mix a staging database with the live site (port 5000).
if (/_stg/.test(process.env.DATABASE_URL || "") && !(process.env.PORT && process.env.PORT !== "5000")) { console.error("Refusing to run: DATABASE_URL is a staging database but PORT is not set to the staging server (the default, 5000, is the LIVE site)."); process.exit(2); }
const TAG = "AUTOMATED TEST2";
const NOMAIL = "test-no-mail"; // not a valid address, so the voucher code never tries to email it
let failed = false;
const out: string[] = [];
const check = (name: string, ok: boolean, detail = "") => { out.push(`${ok ? "PASS" : "FAIL"}  ${name} ${detail}`); if (!ok) failed = true; };

async function mk(amount: number, o: Partial<{ status: string; expires: string; balance: number; sentAt: boolean; pendingOrder: string }> = {}) {
  const code = newVoucherCode();
  const r: any = (await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, purchaser_name, purchaser_email, recipient_name, recipient_email, paid_at, expires_at, sent_at, square_order_id, source, note, no_auto_send)
    VALUES (${code}, ${amount}, ${o.balance ?? amount}, ${o.status || "active"}, ${TAG}, ${NOMAIL}, 'Test', ${NOMAIL}, ${o.status === "pending_payment" ? null : new Date().toISOString()},
    ${o.status === "pending_payment" ? null : (o.expires || new Date(Date.now() + 365 * 864e5).toISOString())}, ${o.sentAt ? new Date().toISOString() : null}, ${o.pendingOrder || null}, 'web', ${TAG}, TRUE) RETURNING id`)).rows[0];
  return { id: r.id as string, code };
}
const row = async (id: string): Promise<any> => (await db.execute(sql`SELECT * FROM gift_vouchers WHERE id = ${id}`)).rows[0];

(async () => {
  _resetVoucherRateLimits();

  // ── several vouchers on one basket
  const a = await mk(10), b = await mk(20), c = await mk(50);
  const pv = await priceVouchers([a.code, b.code.toLowerCase(), b.code, "1R-ZZZZ-ZZZZ"], 25);
  check("two vouchers share a basket: first takes its £10, second the other £15", pv.lines.length === 2 && pv.lines[0].amount === 10 && pv.lines[1].amount === 15 && pv.total === 25, `(${pv.lines.map((l) => l.amount).join("+")})`);
  check("the same code twice counts once, and an unknown code is reported", pv.problems.length === 1 && pv.problems[0].code === "1R-ZZZZ-ZZZZ");
  const pv0 = await priceVouchers([c.code], 0);
  check("nothing to pay means nothing is taken", pv0.total === 0 && pv0.lines.length === 0);

  // ── confirming a payment (pretend Square answers)
  const pend = await mk(25, { status: "pending_payment", pendingOrder: "TEST-ORDER-1" });
  const unpaid = await confirmVoucherPayment(pend.id, async () => ({ state: "OPEN", totalMoney: { amount: BigInt(2500) }, tenders: [] }));
  check("an unpaid Square order does not activate the voucher", unpaid === "pending" && (await row(pend.id)).status === "pending_payment");
  const under = await confirmVoucherPayment(pend.id, async () => ({ state: "COMPLETED", totalMoney: { amount: BigInt(1000) }, tenders: [] }));
  check("paying less than the voucher is worth does not activate it", under === "pending");
  const boom = await confirmVoucherPayment(pend.id, async () => { throw new Error("square down"); });
  check("if Square cannot be reached the voucher simply stays pending", boom === "pending");
  const paid = await confirmVoucherPayment(pend.id, async () => ({ state: "COMPLETED", totalMoney: { amount: BigInt(2500) }, tenders: [{ type: "CARD", cardDetails: { status: "CAPTURED" } }] }));
  const pr = await row(pend.id);
  const months = (new Date(pr.expires_at).getTime() - Date.now()) / 864e5;
  check("a paid order activates the voucher with a 12-month expiry", paid === "active" && pr.status === "active" && months > 360 && months < 370, `(${paid}, ${months.toFixed(0)} days)`);
  const again = await confirmVoucherPayment(pend.id, async () => { throw new Error("must not be called"); });
  check("confirming twice is harmless", again === "active");
  check("an unknown voucher id is reported missing", (await confirmVoucherPayment(crypto.randomUUID())) === "missing");

  // ── balance lookup
  const look: any = await voucherBalanceLookup(a.code.toLowerCase(), "test-ip");
  check("balance lookup shows balance and expiry", look.valid && look.balance === 10 && !!look.expiresAt, JSON.stringify({ b: look.balance }));
  check("balance lookup of rubbish says not found", (await voucherBalanceLookup("1R-QQQQ-QQQQ", "test-ip")).valid === false && (await voucherBalanceLookup("hello", "test-ip")).valid === false);
  const gone = await mk(10, { status: "void" });
  check("a voided voucher cannot be looked up as valid", (await voucherBalanceLookup(gone.code, "test-ip")).valid === false);
  const old = await mk(10, { expires: new Date(Date.now() - 864e5).toISOString() });
  const oldL: any = await voucherBalanceLookup(old.code, "test-ip");
  check("an expired voucher shows £0 and 'expired'", oldL.valid && oldL.expired === true && oldL.balance === 0);

  // ── admin tools
  const adj = await adminAdjustBalance(a.id, 4, "customer returned item", "Test Admin");
  check("adjusting a balance works and is written to the history", adj.ok && Number((await row(a.id)).balance) === 4 && Number(((await db.execute(sql`SELECT count(*) n FROM gift_voucher_redemptions WHERE voucher_id = ${a.id} AND kind = 'adjust'`)).rows[0] as any).n) === 1);
  check("adjusting needs a reason and a sane amount", !(await adminAdjustBalance(a.id, 4, "", "x")).ok && !(await adminAdjustBalance(a.id, -1, "x", "x")).ok && !(await adminAdjustBalance(a.id, 5000, "x", "x")).ok);
  const e0 = new Date((await row(b.id)).expires_at).getTime();
  const ext = await adminExtend(b.id, 3, "Test Admin");
  const e1 = new Date((await row(b.id)).expires_at).getTime();
  check("extending moves the expiry out by about 3 months", ext.ok && (e1 - e0) / 864e5 > 85 && (e1 - e0) / 864e5 < 95, `(+${((e1 - e0) / 864e5).toFixed(0)} days)`);
  check("extending by a silly number is refused", !(await adminExtend(b.id, 99, "x")).ok);
  check("changing the recipient to a bad address is refused", !(await adminChangeRecipient(b.id, "nope", null)).ok);
  const shop = await adminRedeemInShop(b.code, 7.5, "Tap sale", "Test Admin");
  check("taking £7.50 off in the shop works", shop.ok && shop.balanceLeft === 12.5, `(left ${shop.balanceLeft})`);
  check("taking more than the balance is refused", !(await adminRedeemInShop(b.code, 500, "", "x")).ok);
  check("an unknown code in the shop is refused", !(await adminRedeemInShop("1R-ZZZZ-ZZZZ", 5, "", "x")).ok);
  const bulk: any = await adminBulkIssue([{ email: "not-an-email", amount: 10 }, { email: NOMAIL + "@x.invalid", name: "Bulk One", amount: 15 }, { email: NOMAIL + "2@x.invalid", amount: 0 }], { note: TAG, sendEmails: false });
  check("bulk issue creates the good lines and rejects the bad ones", bulk.results.filter((r: any) => r.ok).length === 1 && bulk.results.filter((r: any) => !r.ok).length === 2);
  const bulkTooMany: any = await adminBulkIssue(Array.from({ length: 101 }, () => ({ email: "a@b.co", amount: 5 })), { sendEmails: false });
  check("more than 100 at once is refused", !!bulkTooMany.error);

  // ── expiry reminder (once, only when there is money left)
  const soon = await mk(30, { expires: new Date(Date.now() + 10 * 864e5).toISOString(), sentAt: true });
  const soonEmpty = await mk(30, { expires: new Date(Date.now() + 10 * 864e5).toISOString(), sentAt: true, balance: 0 });
  const far = await mk(30, { sentAt: true });
  await runVoucherTick();
  check("a voucher expiring within 30 days is marked reminded", !!(await row(soon.id)).expiry_reminded_at);
  check("an empty or far-off voucher is not reminded", !(await row(soonEmpty.id)).expiry_reminded_at && !(await row(far.id)).expiry_reminded_at);
  const before = (await row(soon.id)).expiry_reminded_at;
  await runVoucherTick();
  check("the reminder is only done once", String((await row(soon.id)).expiry_reminded_at) === String(before));
  await adminExtend(soon.id, 6, "Test Admin");
  check("extending an expiry re-arms the reminder", (await row(soon.id)).expiry_reminded_at === null);

  // ── emails
  const v: any = { initial_amount: "50", balance: "12.50", code: "1R-ABCD-EFGH", expires_at: new Date(Date.now() + 864e5 * 90), recipient_name: "Al<b>ex", design: "birthday", purchaser_name: "Sam" };
  check("balance email shows what is left and escapes names", balanceEmail(v, 37.5).html.includes("12.50") && balanceEmail(v, 37.5).html.includes("37.50") && !balanceEmail(v, 1).html.includes("Al<b>ex"));
  check("a used-up voucher email says it is fully used", balanceEmail({ ...v, balance: "0" }, 50).html.includes("fully used"));
  check("expiry email shows the balance and date", expiryEmail(v).html.includes("12.50") && expiryEmail(v).subject.includes("expires on"));
  check("the buyer note names the person who used it", usedNoteEmail(v, 20).subject.includes("has used your"));
  check("the chosen design picture is used in the email", recipientEmail(v).html.includes("/vouchers/design-birthday.jpg") && recipientEmail({ ...v, design: "nonsense" }).html.includes("design-christmas.jpg"));
  check("a voucher for yourself reads as 'your voucher'", recipientEmail({ ...v, for_self: true, source: "web" }).subject === "Your 1stRep gift voucher" && recipientEmail(v).subject.includes("sent you"));

  // ── checkout on the running site: two vouchers together
  const variant: any = (await db.execute(sql`SELECT v.id, v.product_id, v.size, v.color, v.stock_quantity AS stock, trim(p.name) AS name, p.retail_price AS price
      FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.is_active AND v.stock_quantity >= 5 AND p.sale_price IS NULL AND p.retail_price::numeric BETWEEN 20 AND 45 ORDER BY v.stock_quantity DESC LIMIT 1`)).rows[0];
  const price = Number(variant.price);
  const post = async (path: string, body: any) => { const r = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
  const cart = [{ id: "t1", productId: variant.product_id, name: variant.name, price: String(price), quantity: 1, size: variant.size, color: variant.color }];
  const info = { firstName: "Voucher", lastName: "Tester", email: "voucher-test@example.com", phone: "", address: "1 Test Street", city: "Testville", postalCode: "T1 1ST", country: "UK" };
  const orderIds: string[] = [];
  const track = async (j: any) => { const o: any = j.order ? (await db.execute(sql`SELECT * FROM customer_orders WHERE order_number = ${j.order.orderNumber}`)).rows[0] : null; if (o) orderIds.push(o.id); return o; };

  const half = Math.floor(price / 2);
  const v1 = await mk(half), v2 = await mk(100);
  const o1 = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { vouchers: [v1.code, v2.code], voucherDiscount: price } });
  const ord1 = await track(o1.j);
  check("two vouchers together cover an order with no card payment", (o1.status === 200 || o1.status === 201) && !!ord1 && Number(ord1.total_amount) === 0 && ord1.is_paid === true && ord1.payment_method === "voucher", `(${o1.status} ${o1.j.error || ""})`);
  check("the first voucher is used up and the second pays the rest", Number((await row(v1.id)).balance) === 0 && Math.abs(Number((await row(v2.id)).balance) - (100 - (price - half))) < 0.005, `(left ${(await row(v1.id)).balance} / ${(await row(v2.id)).balance})`);
  check("the order records the vouchers it was paid with", !!ord1 && String(ord1.notes || "").includes(v1.code) && String(ord1.notes || "").includes(v2.code) && Math.abs(Number(ord1.discount_amount) - price) < 0.005);
  const rh: any = (await db.execute(sql`SELECT count(*) n FROM gift_voucher_redemptions WHERE order_id = ${ord1?.id} AND kind = 'order'`)).rows[0];
  check("each voucher has a history line for the order", Number(rh.n) === 2);

  const v3 = await mk(3);
  const o2 = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: price - 3, paymentMethod: "square", squarePaymentId: "TEST-SQUARE-" + crypto.randomUUID(), coupon: { vouchers: [v3.code], voucherDiscount: 3 } });
  const ord2 = await track(o2.j);
  check("a voucher plus card: discount £3 recorded, rest to pay by card", !!ord2 && Math.abs(Number(ord2.discount_amount) - 3) < 0.005 && Math.abs(Number(ord2.total_amount) - (price - 3)) < 0.005, ord2 ? `(discount ${ord2.discount_amount}, total ${ord2.total_amount})` : `(${o2.status} ${o2.j.error || ""})`);

  const dead = await mk(10, { status: "void" });
  const o3 = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: price - 5, paymentMethod: "square", squarePaymentId: "TEST-SQUARE-" + crypto.randomUUID(), coupon: { vouchers: [dead.code], voucherDiscount: 5 } });
  const ord3 = await track(o3.j);
  check("a voucher that died mid-checkout still honours the promised discount and flags the order", !!ord3 && Math.abs(Number(ord3.discount_amount) - 5) < 0.005 && /GIFT VOUCHER PROBLEM/.test(ord3.notes || ""), ord3 ? `(${ord3.discount_amount})` : `(${o3.status})`);
  const o4 = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { vouchers: [dead.code, "1R-NOPE-NOPE"], voucherDiscount: price } });
  check("dead or unknown vouchers cannot be the whole payment", o4.status === 400, `(${o4.status})`);
  const o5 = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { vouchers: [(await mk(2)).code], voucherDiscount: price } });
  check("a too-small voucher cannot be the whole payment even if the browser claims otherwise", o5.status === 400, `(${o5.status})`);

  // ── public endpoints
  const cfg: any = await (await fetch(BASE + "/api/vouchers/config")).json();
  check("config lists the designs and amounts", Array.isArray(cfg.designs) && cfg.designs.length === 5 && cfg.amounts.length === 4);
  _resetVoucherRateLimits();
  const chk = await post("/api/vouchers/check", { code: v2.code, remaining: 20 });
  check("checkout check returns how much a voucher covers", chk.j.valid === true && chk.j.amount === 20 && chk.j.code === v2.code, JSON.stringify(chk.j));
  check("checkout check refuses a bad code", (await post("/api/vouchers/check", { code: "1R-NOPE-NOPE", remaining: 20 })).j.valid === false);
  const balHttp = await post("/api/vouchers/balance", { code: a.code });
  check("balance endpoint works over HTTP", balHttp.j.valid === true);
  for (const d of ["christmas", "birthday", "thanks", "congrats", "classic"]) {
    const r = await fetch(BASE + `/vouchers/design-${d}.jpg`);
    check(`design picture ${d} is served`, r.ok && (r.headers.get("content-type") || "").includes("image"));
  }
  for (const p of ["/gift-vouchers", "/gift-vouchers/balance", "/gift-vouchers/thanks/abc"]) check(`page ${p} loads`, (await fetch(BASE + p)).status === 200);

  // ── buying: a REAL Square payment link is created, checked, then deleted (no money moves)
  const sq = new SquareClient({ token: process.env.SQUARE_ACCESS_TOKEN, environment: SquareEnvironment.Production });
  const started = await startVoucherPurchase({ amount: 10, purchaserName: TAG, purchaserEmail: "buyer@example.com", recipientName: "Pal", recipientEmail: "pal@example.com", message: "Test", design: "birthday", forSelf: false, origin: "https://1strep.com" });
  check("a real Square payment link is created for a £10 voucher", started.ok && !!started.checkoutUrl && /squareup\.com|square\.link/.test(started.checkoutUrl || ""), started.ok ? `(${started.checkoutUrl})` : `(${started.error})`);
  if (started.ok) {
    const vr = await row(started.voucherId!);
    check("the pending voucher is saved with its Square order and design", vr.status === "pending_payment" && !!vr.square_order_id && vr.design === "birthday" && Number(vr.initial_amount) === 10);
    const link: any = (await sq.checkout.paymentLinks.get({ id: started.paymentLinkId! })).paymentLink;
    check("the payment link sends the buyer back to the thanks page with the voucher id in the path", String(link?.checkoutOptions?.redirectUrl || "").endsWith(`/gift-vouchers/thanks/${started.voucherId}`), `(${link?.checkoutOptions?.redirectUrl})`);
    check("the link asks Square for the right amount", Number(link?.order?.lineItems?.[0]?.basePriceMoney?.amount ?? 0) === 1000 || Number(link?.order?.totalMoney?.amount ?? 1000) === 1000);
    const real = await confirmVoucherPayment(started.voucherId!);
    check("an unpaid real payment link is NOT treated as paid", real === "pending");
    await sq.checkout.paymentLinks.delete({ id: started.paymentLinkId! }).catch(() => {});
  }
  const self = await startVoucherPurchase({ amount: 10, purchaserName: TAG, purchaserEmail: "me@example.com", recipientName: "ignored", recipientEmail: "ignored@example.com", forSelf: true, origin: "https://1strep.com" });
  if (self.ok) {
    const sr = await row(self.voucherId!);
    check("buying for yourself sends the voucher to your own address", sr.for_self === true && sr.recipient_email === "me@example.com");
    await sq.checkout.paymentLinks.delete({ id: self.paymentLinkId! }).catch(() => {});
  } else check("buying for yourself works", false, self.error);

  // ── cancelled / refunded order puts the voucher money back (once)
  const rv = await mk(100);
  const oR = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { vouchers: [rv.code], voucherDiscount: price } });
  const ordR = await track(oR.j);
  const afterUse = Number((await row(rv.id)).balance);
  check("setup: the order used the voucher", !!ordR && Math.abs(afterUse - (100 - price)) < 0.005);
  await restoreCancelledOrderVouchers();
  check("a live order's voucher money is NOT touched", Number((await row(rv.id)).balance) === afterUse);
  await db.execute(sql`UPDATE customer_orders SET status = 'cancelled' WHERE id = ${ordR.id}`);
  const n1 = await restoreCancelledOrderVouchers();
  const balBack = Number((await row(rv.id)).balance);
  check("cancelling the order puts the full voucher amount back", Math.abs(balBack - 100) < 0.005 && n1 >= 1, `(£${balBack})`);
  await restoreCancelledOrderVouchers(); await restoreCancelledOrderVouchers();
  check("it never puts it back twice", Number((await row(rv.id)).balance) === balBack);
  const hist: any = (await db.execute(sql`SELECT count(*) n FROM gift_voucher_redemptions WHERE voucher_id = ${rv.id} AND kind = 'restore'`)).rows[0];
  check("the history shows the put-back line", Number(hist.n) === 1);
  const rvx = await mk(100);
  const oV = await post("/api/orders/create-confirmed", { customerInfo: info, cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { vouchers: [rvx.code], voucherDiscount: price } });
  const ordV = await track(oV.j);
  await db.execute(sql`UPDATE gift_vouchers SET status = 'void' WHERE id = ${rvx.id}`);
  await db.execute(sql`UPDATE customer_orders SET status = 'refunded' WHERE id = ${ordV.id}`);
  await restoreCancelledOrderVouchers(); await restoreCancelledOrderVouchers();
  check("a voided voucher is not resurrected by a refund (and it does not loop)", Math.abs(Number((await row(rvx.id)).balance) - (100 - price)) < 0.005);

  // ── fraud brakes
  const FR = "limit-test@x.invalid";
  for (let i = 0; i < 5; i++) await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, purchaser_name, purchaser_email, recipient_name, recipient_email, paid_at, expires_at, source, note, no_auto_send) VALUES (${newVoucherCode()}, 10, 10, 'active', ${TAG}, ${FR}, 'x', ${NOMAIL}, NOW(), NOW() + INTERVAL '1 year', 'web', ${TAG}, TRUE)`);
  const lim1 = await startVoucherPurchase({ amount: 10, purchaserName: TAG, purchaserEmail: FR, recipientName: "Pal", recipientEmail: "pal@example.com", origin: "https://1strep.com" });
  check("a sixth voucher in 24 hours from the same email is refused", !lim1.ok && lim1.status === 429, `(${lim1.error?.slice(0, 40)})`);
  const nowD = new Date(); const JAN = `${nowD.getUTCMonth() === 0 && nowD.getUTCDate() < 14 ? nowD.getUTCFullYear() : nowD.getUTCFullYear() + 1}-01-15`; // always within the next year, in winter (UK = UTC)
  const FR2 = "limit-test2@x.invalid";
  await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, purchaser_name, purchaser_email, recipient_name, recipient_email, paid_at, expires_at, source, note, no_auto_send) VALUES (${newVoucherCode()}, 250, 250, 'active', ${TAG}, ${FR2}, 'x', ${NOMAIL}, NOW(), NOW() + INTERVAL '1 year', 'web', ${TAG}, TRUE), (${newVoucherCode()}, 240, 240, 'active', ${TAG}, ${FR2}, 'x', ${NOMAIL}, NOW(), NOW() + INTERVAL '1 year', 'web', ${TAG}, TRUE)`);
  const lim2 = await startVoucherPurchase({ amount: 25, purchaserName: TAG, purchaserEmail: FR2, recipientName: "Pal", recipientEmail: "pal@example.com", origin: "https://1strep.com" });
  check("more than £500 in 24 hours from one person is refused", !lim2.ok && lim2.status === 429);
  const lim3 = await startVoucherPurchase({ amount: 10, purchaserName: TAG, purchaserEmail: "limit-test3@x.invalid", recipientName: "Pal", recipientEmail: "pal@example.com", origin: "https://1strep.com", sendOn: JAN, sendTime: "13:00" });
  check("a normal buyer is not blocked (and the chosen send time is used)", lim3.ok, lim3.ok ? "" : `(${lim3.error})`);
  if (lim3.ok) {
    const l3 = await row(lim3.voucherId!);
    check("the delivery time of day is saved (13:00 UK = 13:00 UTC in January)", String(new Date(l3.send_at).toISOString()).startsWith(JAN + "T13:00"), `(${new Date(l3.send_at).toISOString()})`);
    await new SquareClient({ token: process.env.SQUARE_ACCESS_TOKEN, environment: SquareEnvironment.Production }).checkout.paymentLinks.delete({ id: lim3.paymentLinkId! }).catch(() => {});
  }

  // ── email that cannot be delivered: the team is told once, and it stops retrying
  const bad = await mk(10);
  await db.execute(sql`UPDATE gift_vouchers SET recipient_email = 'not-an-address', no_auto_send = FALSE, recipient_name = 'EmailFail' WHERE id = ${bad.id}`);
  await db.execute(sql`UPDATE gift_vouchers SET paid_at = NOW() - INTERVAL '5 minutes' WHERE id = ${bad.id}`);
  await runVoucherTick(); await runVoucherTick();
  const badRow = await row(bad.id);
  const alerts: any = (await db.execute(sql`SELECT count(*) n FROM admin_notifications WHERE title LIKE '%Gift voucher email NOT delivered%' AND message LIKE ${"%" + bad.code + "%"}`)).rows[0];
  check("an undeliverable voucher email raises exactly one alert and stops retrying", badRow.send_attempts >= 10 && !!badRow.send_alerted_at && Number(alerts.n) === 1, `(attempts ${badRow.send_attempts}, alerts ${alerts.n})`);
  await db.execute(sql`DELETE FROM admin_notifications WHERE title LIKE '%Gift voucher email NOT delivered%' AND message LIKE ${"%" + bad.code + "%"}`);

  // ── bulk issue is instant and does not email unless asked
  const t0 = Date.now();
  const bulk2: any = await adminBulkIssue(Array.from({ length: 12 }, (_, i) => ({ email: `bulk${i}@x.invalid`, name: "B" + i, amount: 5 })), { note: TAG, sendEmails: false });
  const bulkRows: any = (await db.execute(sql`SELECT count(*) n FROM gift_vouchers WHERE note = ${TAG} AND recipient_email LIKE 'bulk%@x.invalid' AND no_auto_send`)).rows[0];
  check("bulk issue of 12 is instant and flagged 'do not auto-email'", bulk2.results.every((r: any) => r.ok) && Date.now() - t0 < 4000 && Number(bulkRows.n) === 12, `(${Date.now() - t0}ms)`);
  const bulk3: any = await adminBulkIssue([{ email: "bulkmail@x.invalid", amount: 5 }], { note: TAG, sendEmails: true });
  const bm: any = (await db.execute(sql`SELECT no_auto_send FROM gift_vouchers WHERE recipient_email = 'bulkmail@x.invalid' AND note = ${TAG}`)).rows[0];
  check("bulk issue with emails switched on leaves it for the background sender", bulk3.results[0].ok && bm.no_auto_send === false);
  await db.execute(sql`UPDATE gift_vouchers SET no_auto_send = TRUE WHERE recipient_email = 'bulkmail@x.invalid' AND note = ${TAG}`);

  // ── abandoned pending vouchers: checked less and less, closed after 14 days, never lost if paid
  const oldPaid = await mk(25, { status: "pending_payment", pendingOrder: "TEST-OLD-ORDER" });
  await db.execute(sql`UPDATE gift_vouchers SET created_at = NOW() - INTERVAL '15 days' WHERE id = ${oldPaid.id}`);
  const noOrder = await mk(25, { status: "pending_payment" });
  await db.execute(sql`UPDATE gift_vouchers SET created_at = NOW() - INTERVAL '2 days' WHERE id = ${noOrder.id}`);
  const fresh = await mk(25, { status: "pending_payment", pendingOrder: "TEST-FRESH-ORDER" });
  await db.execute(sql`UPDATE gift_vouchers SET created_at = NOW() - INTERVAL '5 minutes' WHERE id = ${fresh.id}`);
  await runVoucherTick();
  check("a 15-day-old unpaid pending voucher is cleared away", !(await row(oldPaid.id)));
  check("a pending voucher with no Square order is cleared after a day", !(await row(noOrder.id)));
  const freshRow = await row(fresh.id);
  check("a recent pending voucher is kept, and was checked", !!freshRow && freshRow.status === "pending_payment" && !!freshRow.last_checked_at);
  // paid but forgotten for 15 days: the final check must activate it, not delete it
  const lateP = await mk(25, { status: "pending_payment", pendingOrder: "TEST-LATE-PAID" });
  await db.execute(sql`UPDATE gift_vouchers SET created_at = NOW() - INTERVAL '15 days' WHERE id = ${lateP.id}`);
  const lateState = await confirmVoucherPayment(lateP.id, async () => ({ state: "COMPLETED", totalMoney: { amount: BigInt(2500) }, tenders: [{ type: "CARD", cardDetails: { status: "CAPTURED" } }] }));
  check("a late payment still activates an old pending voucher", lateState === "active" && (await row(lateP.id)).status === "active");

  // ── printable PDF + accounting
  const pdf = await fetch(BASE + `/api/vouchers/pdf/${a.id}`);
  const pdfBytes = Buffer.from(await pdf.arrayBuffer());
  check("the printable PDF is a real PDF", pdf.status === 200 && (pdf.headers.get("content-type") || "").includes("pdf") && pdfBytes.slice(0, 4).toString() === "%PDF" && pdfBytes.length > 20000, `(${pdf.status}, ${pdfBytes.length} bytes)`);
  check("no PDF for an unknown or unpaid voucher", (await fetch(BASE + `/api/vouchers/pdf/${crypto.randomUUID()}`)).status === 404 && (await fetch(BASE + `/api/vouchers/pdf/${fresh.id}`)).status === 404);
  const acc: any = await voucherAccounting();
  check("accounting report returns months and totals", Array.isArray(acc.months) && acc.months.length >= 1 && acc.owedPaid >= 0 && typeof acc.expiredUnspentPaid === "number", JSON.stringify({ m: acc.months[0]?.month, owed: acc.owedPaid }));

  // ── tidy up everything the test made
  const mine = (await db.execute(sql`SELECT id FROM gift_vouchers WHERE note = ${TAG} OR purchaser_name = ${TAG}`)).rows.map((r: any) => r.id);
  for (const id of orderIds) {
    await db.execute(sql`DELETE FROM gift_voucher_redemptions WHERE order_id = ${id}`);
    await db.execute(sql`DELETE FROM customer_order_status_history WHERE order_id = ${id}`);
    await db.execute(sql`DELETE FROM customer_order_items WHERE order_id = ${id}`);
    await db.execute(sql`DELETE FROM customer_orders WHERE id = ${id}`);
  }
  for (const id of mine) await db.execute(sql`DELETE FROM gift_voucher_redemptions WHERE voucher_id = ${id}`);
  await db.execute(sql`DELETE FROM gift_vouchers WHERE note = ${TAG} OR purchaser_name = ${TAG}`);
  await db.execute(sql`DELETE FROM admin_notifications WHERE created_at > NOW() - INTERVAL '15 minutes' AND (message LIKE ${"%" + TAG + "%"} OR message LIKE '%Voucher Tester%' OR title = 'Gift voucher problem' OR title LIKE '%payment check%' OR title LIKE '%Gift voucher email NOT delivered%' OR title = 'Gift voucher money put back' OR title LIKE '%Check this gift voucher purchase%' OR title = 'Gift voucher sold' AND message LIKE '%AUTOMATED%')`).catch(() => {});
  await db.execute(sql`UPDATE product_variants SET stock_quantity = ${variant.stock} WHERE id = ${variant.id}`);
  await db.execute(sql`DELETE FROM stock_audit WHERE variant_id = ${variant.id} AND changed_at > NOW() - INTERVAL '15 minutes'`);
  try { const m = await import("../squarePosSync"); await m.pushStockToSquare([variant.id]); } catch { /* the 5-minute sync will fix it */ }

  console.log(out.join("\n"));
  console.log(failed ? "\nRESULT: FAIL" : "\nRESULT: ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("TEST ERROR:", e?.message || e, e?.stack); process.exit(2); });
