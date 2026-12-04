/**
 * Never send real email to addresses that can't receive any (example.com, *.invalid, *.test ...).
 * Our automated tests use such addresses; without this guard the mail server tried to deliver to them and the
 * "Message Delivery Failure" bounces landed in the shared inbox.
 *
 * Works by wrapping nodemailer.createTransport once, so every sender in the app is covered
 * (email.ts, email-service.ts, the services, and the one-off senders in routes.ts).
 */
import nodemailer from "nodemailer";

const RESERVED_DOMAINS = new Set(["example.com", "example.net", "example.org"]);
const RESERVED_SUFFIXES = [".invalid", ".test", ".example", ".localhost", ".local", ".internal"];

export function isUndeliverableTestAddress(addr: string): boolean {
  const m = /<([^>]+)>/.exec(String(addr || "")); // "Name <a@b.c>" -> a@b.c
  const domain = (m ? m[1] : String(addr || "")).trim().toLowerCase().split("@").pop() || "";
  if (!domain) return false;
  return RESERVED_DOMAINS.has(domain) || RESERVED_SUFFIXES.some((s) => domain.endsWith(s));
}

function toList(v: any): string[] {
  if (!v) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr.flatMap((x) => (typeof x === "string" ? x.split(",") : x?.address ? [x.address] : [])).map((s: string) => s.trim()).filter(Boolean);
}

const GUARDED = Symbol.for("1strep.mailGuard");
const nm: any = nodemailer as any;
if (!nm[GUARDED]) {
  nm[GUARDED] = true;
  const original = nm.createTransport.bind(nm);
  nm.createTransport = (...args: any[]) => {
    const transporter = original(...args);
    const send = transporter.sendMail.bind(transporter);
    transporter.sendMail = (mail: any, cb?: any) => {
      const to = toList(mail?.to), cc = toList(mail?.cc), bcc = toList(mail?.bcc);
      const keep = (l: string[]) => l.filter((a) => !isUndeliverableTestAddress(a));
      const [kt, kc, kb] = [keep(to), keep(cc), keep(bcc)];
      if (kt.length + kc.length + kb.length === 0 && to.length + cc.length + bcc.length > 0) {
        console.log(`[MailGuard] not sending "${mail?.subject}" to ${to.join(", ")} (test address, cannot receive mail)`);
        const fake = { messageId: "skipped-test-address", accepted: to, rejected: [], response: "skipped" };
        if (cb) { cb(null, fake); return undefined as any; }
        return Promise.resolve(fake);
      }
      const cleaned = { ...mail, ...(to.length ? { to: kt } : {}), ...(cc.length ? { cc: kc } : {}), ...(bcc.length ? { bcc: kb } : {}) };
      return cb ? send(cleaned, cb) : send(cleaned);
    };
    return transporter;
  };
}
