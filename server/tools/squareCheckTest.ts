/**
 * Square payment check, tried on REAL past orders (read-only):   npx tsx server/tools/squareCheckTest.ts [how-many]
 * Every genuine website card order must come back "ok" with an amount equal to what the order recorded, otherwise
 * the check in create-confirmed would wrongly hold real customers' orders. Also proves a made-up id is NOT accepted.
 */
import "dotenv/config";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { checkSquarePayment } from "../squareRoutes";

(async () => {
  const n = Number(process.argv[2]) || 30;
  const rows = (await db.execute(sql`SELECT order_number, payment_intent_id, total_amount, order_date FROM customer_orders
    WHERE channel = 'website' AND payment_method = 'square' AND payment_intent_id IS NOT NULL AND payment_intent_id NOT LIKE 'VOUCHER-%' AND is_paid
    ORDER BY order_date DESC LIMIT ${n}`)).rows as any[];
  const tally: Record<string, number> = {};
  let amountMismatch = 0;
  for (const r of rows) {
    const c = await checkSquarePayment(r.payment_intent_id);
    tally[c.state] = (tally[c.state] || 0) + 1;
    const recorded = Number(r.total_amount);
    const flag = c.state !== "ok" ? " <== NOT OK" : (c.amount ?? 0) + 0.02 < recorded ? " <== UNDERPAID" : "";
    if (c.state === "ok" && Math.abs((c.amount ?? 0) - recorded) > 0.02) amountMismatch++;
    console.log(`${r.order_number}  recorded £${recorded.toFixed(2)}  square: ${c.state}${c.amount !== undefined ? " £" + c.amount.toFixed(2) : ""}${c.status ? " (" + c.status + ")" : ""}${flag}`);
    await new Promise((x) => setTimeout(x, 150));
  }
  const fake = await checkSquarePayment("FAKEPAYMENTID" + Math.random().toString(36).slice(2, 12));
  console.log("\nsummary of", rows.length, "real orders:", JSON.stringify(tally), "| amounts that differ from the order:", amountMismatch);
  console.log("made-up payment id ->", fake.state, fake.state === "ok" ? "  <== BAD: a fake id was accepted" : "  (good, not accepted)");
  process.exit(0);
})().catch((e) => { console.error("ERR", e?.message || e); process.exit(1); });
