/**
 * Boxing Day sale text to past customers.
 *   npx tsx server/tools/smsBoxingDay.ts --dry              (counts only, sends nothing)
 *   npx tsx server/tools/smsBoxingDay.ts --send             (sends to everyone not yet texted and not opted out)
 *   npx tsx server/tools/smsBoxingDay.ts --send --limit 5   (first N only)
 *   npx tsx server/tools/smsBoxingDay.ts --reminder --send  (last-day text to the people who got the first one; 31 Dec only)
 * Audience: 1stRep's own paying customers (website + own shop) in the last 24 months with a UK mobile; not refunded/cancelled orders;
 * not partner-gym till customers; not opted out; not already texted in this campaign. Safe to re-run (never texts a number twice).
 */
import "dotenv/config";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { ensureSmsMarketingTables } from "../smsMarketing";

const REMINDER = process.argv.includes("--reminder");
const FIRST = "boxing_day_2026";
const CAMPAIGN = REMINDER ? "boxing_day_2026_lastday" : FIRST;
const REMINDER_BODY = "1stRep: Last day! Boxing Day sale ends at midnight. Up to 50% off selected lines, up to 25% off when you spend. 1strep.com/?utm_source=sms Reply STOP to opt out";
const BODY = REMINDER ? REMINDER_BODY : "1stRep: Boxing Day sale starts at midnight, runs to 31 Dec. Spend £50+ save 15%, £100+ save 20%, £150+ save 25%. https://1strep.com Reply STOP to opt out";
const args = process.argv.slice(2);
const SEND = args.includes("--send");
const limit = args.includes("--limit") ? parseInt(args[args.indexOf("--limit") + 1]) : Infinity;

async function audience() {
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (key) key, phone FROM (
      SELECT right(regexp_replace(customer_phone,'[^0-9]','','g'),10) AS key, customer_phone AS phone, order_date
      FROM customer_orders
      WHERE is_paid AND channel IN ('website','shop_square_pos') AND coalesce(status::text,'') NOT IN ('refunded','cancelled')
        AND order_date > now() - interval '24 months' AND customer_phone IS NOT NULL
        AND lower(coalesce(customer_email,'')) NOT LIKE '%@example.com' AND lower(coalesce(customer_email,'')) NOT LIKE 'voucher-test%'
    ) o WHERE key ~ '^7[0-9]{9}$'
      AND key NOT IN (SELECT phone_key FROM sms_marketing_optouts)
      AND (${!REMINDER} OR key IN (SELECT phone_key FROM sms_campaign_log WHERE campaign = ${FIRST} AND status IN ('sent','delivered','queued')))
      AND key NOT IN (SELECT phone_key FROM sms_campaign_log WHERE campaign = ${CAMPAIGN} AND status IN ('sent','queued','sending','delivered'))
    ORDER BY key, order_date DESC`)).rows as any[];
  return rows;
}

(async () => {
  await ensureSmsMarketingTables();
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM_NUMBER;
  const rows = await audience();
  const optouts = ((await db.execute(sql`SELECT count(*)::int AS n FROM sms_marketing_optouts`)).rows[0] as any).n;
  console.log(`Audience: ${rows.length} numbers (opted out so far: ${optouts}). Message (${BODY.length} chars):\n${BODY}`);
  if (sid && token) { const b: any = await (await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Balance.json`, { headers: { Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64") } })).json(); console.log(`Twilio balance: ${b.balance} ${b.currency}`); }
  if (!SEND) { console.log("DRY RUN: nothing sent."); process.exit(0); }
  if (REMINDER && new Date().toISOString().slice(0, 10) !== "2026-12-31") { console.error("The last-day reminder only sends on 31 December 2026."); process.exit(1); }
  if (!sid || !token || !from) { console.error("Twilio is not configured"); process.exit(1); }
  const auth = Buffer.from(`${sid}:${token}`).toString("base64");
  let sent = 0, failed = 0, consecutive = 0;
  for (const r of rows.slice(0, Number.isFinite(limit) ? limit : undefined)) {
    const to = "+44" + r.key;
    const ins = await db.execute(sql`INSERT INTO sms_campaign_log (campaign, phone_key, phone, status) VALUES (${CAMPAIGN}, ${r.key}, ${to}, 'sending') ON CONFLICT (campaign, phone_key) DO NOTHING RETURNING id`);
    if (!(ins.rows as any[]).length) continue; // already handled
    try {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: "POST", headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ From: from, To: to, Body: BODY }).toString() });
      const j: any = await res.json();
      if (j.sid) { sent++; consecutive = 0; await db.execute(sql`UPDATE sms_campaign_log SET status='sent', twilio_sid=${j.sid} WHERE campaign=${CAMPAIGN} AND phone_key=${r.key}`); }
      else { failed++; consecutive++; await db.execute(sql`UPDATE sms_campaign_log SET status='failed', error=${String(j.message || res.status).slice(0, 200)} WHERE campaign=${CAMPAIGN} AND phone_key=${r.key}`); console.error("failed:", j.code, j.message); }
    } catch (e: any) { failed++; consecutive++; await db.execute(sql`UPDATE sms_campaign_log SET status='failed', error=${String(e?.message || e).slice(0, 200)} WHERE campaign=${CAMPAIGN} AND phone_key=${r.key}`); }
    if (consecutive >= 5) { console.error("5 failures in a row: stopping."); break; }
    if ((sent + failed) % 25 === 0) console.log(`progress: ${sent} sent, ${failed} failed`);
    await new Promise((x) => setTimeout(x, 1100)); // about 1 text a second
  }
  console.log(`DONE: ${sent} sent, ${failed} failed.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
