/**
 * Marketing text messages: opt-outs (STOP) and a log so nobody is texted twice for the same campaign.
 *
 * UK rules (PECR): marketing texts to past customers need an easy opt-out in every message, and an opt-out must be honoured.
 * Anyone who replies STOP (or similar) to our number is added to sms_marketing_optouts and is never included in a
 * marketing text again. See server/tools/smsBoxingDay.ts for the send, and the Twilio inbound webhook in routes.ts.
 */
import { db } from "./db";
import { sql } from "drizzle-orm";

export async function ensureSmsMarketingTables() {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS sms_marketing_optouts (
    phone_key TEXT PRIMARY KEY, phone TEXT, source TEXT, last_message TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS sms_campaign_log (
    id SERIAL PRIMARY KEY, campaign TEXT NOT NULL, phone_key TEXT NOT NULL, phone TEXT, twilio_sid TEXT, status TEXT NOT NULL DEFAULT 'sending',
    error TEXT, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (campaign, phone_key))`);
}

/** The last 10 digits of a phone number, so +447..., 07... and 447... all match. */
export const phoneKey = (raw: string | null | undefined) => String(raw || "").replace(/\D/g, "").slice(-10);

/** An opt-out is a reply that is ONLY a stop word ("please stop by the shop" is not an opt-out). */
export function isOptOutMessage(body: string | null | undefined): boolean {
  return /^\s*(stop|stopall|stop all|unsubscribe|cancel|end|quit|opt\s*-?\s*out)\s*[.!]*\s*$/i.test(String(body || ""));
}

export async function recordOptOut(phone: string, source: string, message?: string) {
  const key = phoneKey(phone);
  if (key.length < 10) return;
  await db.execute(sql`INSERT INTO sms_marketing_optouts (phone_key, phone, source, last_message) VALUES (${key}, ${phone}, ${source}, ${(message || "").slice(0, 200)})
    ON CONFLICT (phone_key) DO UPDATE SET last_message = EXCLUDED.last_message`);
}

export const OPT_OUT_REPLY = "1stRep: You have been unsubscribed and will not get any more marketing texts from us. Sorry to see you go.";
