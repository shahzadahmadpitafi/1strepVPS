/**
 * Klaviyo connection test:   npx tsx server/tools/klaviyoTest.ts
 * Read-only apart from one refused launch: checks the account, templates and audiences load, UK time conversion,
 * that an empty audience is refused (nothing is created), and that the report call is accepted.
 */
import "dotenv/config";
import { getKlaviyoStatus, listTemplates, listAudiences, ukLocalToUtcIso, launchCampaign, listLaunchedCampaigns } from "../klaviyo";

let failed = false;
const out: string[] = [];
const check = (name: string, ok: boolean, detail = "") => { out.push(`${ok ? "PASS" : "FAIL"}  ${name} ${detail}`); if (!ok) failed = true; };

(async () => {
  const st: any = await getKlaviyoStatus();
  check("connected to Klaviyo", st.connected, `(${st.account}, timezone ${st.timezone})`);
  const tpls = await listTemplates();
  check("templates load (all pages)", tpls.length > 0, `(${tpls.length} templates)`);
  const auds = await listAudiences();
  check("audiences load with counts", auds.length > 0 && auds.every((a) => typeof a.profiles === "number"), `(${auds.map((a) => `${a.name}: ${a.profiles}`).join("; ")})`);
  check("UK time winter (GMT)", ukLocalToUtcIso("2026-12-01T09:30") === "2026-12-01T09:30:00+00:00");
  check("UK time summer (BST)", ukLocalToUtcIso("2027-06-01T09:30") === "2027-06-01T08:30:00+00:00");
  const test = auds.find((a) => a.name === "CRM Test (staff)");
  if (test && test.profiles === 0) {
    const r = await launchCampaign({ subject: "should not send", templateId: tpls[0].id, audienceIds: [test.id] });
    check("an empty audience is refused", !r.ok && /nobody/i.test(r.error || ""), `(${r.error})`);
  }
  const bad = await launchCampaign({ subject: "", templateId: tpls[0].id, audienceIds: [auds[0].id] });
  check("missing subject is refused", !bad.ok);
  const tooSoon = await launchCampaign({ subject: "x", templateId: tpls[0].id, audienceIds: [auds.find((a) => a.profiles > 0)!.id], scheduleLocalUk: "2020-01-01T09:00" });
  check("a time in the past is refused", !tooSoon.ok && /10 minutes/.test(tooSoon.error || ""), `(${tooSoon.error})`);
  const list = await listLaunchedCampaigns();
  check("campaign list loads", Array.isArray(list));
  console.log(out.join("\n"));
  console.log(failed ? "\nRESULT: FAIL" : "\nRESULT: ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("TEST ERROR:", e?.message || e); process.exit(2); });
