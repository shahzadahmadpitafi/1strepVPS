/**
 * End-to-end test of the influencer agreement: pre-approve, set password, sign, final approval.
 *
 * Staging only. It refuses to run unless DATABASE_URL points at a *_stg database and PORT is not
 * the live port. Start the staging app first (no mail or SMS keys), then:
 *   DATABASE_URL=... PORT=5055 npx tsx server/tools/influencerAgreementTest.ts
 */
import pg from "pg";
import bcrypt from "bcryptjs";
import crypto from "crypto";

const DB = process.env.DATABASE_URL || "";
const PORT = process.env.PORT || "";
if (!/_stg(\?|$)/.test(DB) || !PORT || PORT === "5000") {
  console.error("Refusing to run: needs a _stg DATABASE_URL and a PORT other than 5000.");
  process.exit(2);
}
const BASE = `http://127.0.0.1:${PORT}`;
const db = new pg.Client({ connectionString: DB });

let failed = 0;
const check = (ok: any, name: string, extra: any = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : "  -> " + JSON.stringify(extra)}`);
};

function client() {
  let cookie = "";
  return async (method: string, url: string, body?: any) => {
    const r = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https", ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = (r.headers as any).getSetCookie().find((c: string) => c.startsWith("__1strep_sid="));
    if (set) cookie = set.split(";")[0];
    const json: any = await r.json().catch(() => ({}));
    return { status: r.status, json };
  };
}

const AREAS = ["audience", "engagement", "storytelling", "advertising", "reliability"];
const all = (v: any) => Object.fromEntries(AREAS.map((a) => [a, v]));

async function newApplication(name: string, email: string) {
  const r = await db.query(
    `INSERT INTO athlete_applications (full_name, email, sport, instagram, message, status) VALUES ($1,$2,'CrossFit','@test','Test application','pending') RETURNING id`,
    [name, email]);
  return r.rows[0].id as string;
}
const row = async (id: string) => (await db.query(`SELECT * FROM athlete_applications WHERE id = $1`, [id])).rows[0];

async function main() {
  await db.connect();
  const run = Date.now().toString(36);
  const adminEmail = `admin-${run}@example.com`, adminPw = crypto.randomBytes(12).toString("hex");
  await db.query(`INSERT INTO users (email, first_name, last_name, password, role, is_verified) VALUES ($1,'Test','Admin',$2,'admin',true)`, [adminEmail, await bcrypt.hash(adminPw, 10)]);
  const admin = client();
  check((await admin("POST", "/api/auth/admin/login", { email: adminEmail, password: adminPw })).status === 200, "admin logs in");

  const got = await admin("GET", "/api/admin/influencer-agreement");
  if (!got.json.defaults) { console.log("agreement info:", got.status, JSON.stringify(got.json).slice(0, 300)); process.exit(1); }
  const info = got.json;
  const body = info.defaults.body as string;
  const clean = body.replace(/\[[^\]\n]{3,}\]/g, "agreed wording");
  const save = (text: string) => admin("PUT", "/api/admin/influencer-agreement", { versionLabel: "test", contractingEntity: "Test Ltd", contactEmail: "team@example.com", body: text, confirmations: info.defaults.confirmations, makeLive: true });

  // unfinished text is flagged and needs an explicit tick
  check((await save(body)).status === 200, "agreement with [notes] saves");
  check((await admin("GET", "/api/admin/influencer-agreement")).json.unfinished?.length > 0, "unfinished notes are reported");
  const email = `paulo-${run}@example.com`, name = "José Domingues";
  const id = await newApplication(name, email);
  const pre = (extra: any = {}, evidence: any = all("ig")) => admin("POST", `/api/admin/athlete-applications/${id}/pre-approve`, { scores: all(2), evidence, notes: "keep this note", ...extra });
  check((await pre()).status === 409, "pre-approve is stopped while notes remain");
  check((await save(clean)).status === 200, "finished agreement saves");
  check((await pre({}, all("i"))).status === 400, "one-letter evidence is refused");
  const ok = await pre();
  check(ok.status === 200 && ok.json.total === 10, "pre-approve with two-letter evidence ('ig') works", ok);
  check(ok.json.emailed === false, "email failure is reported (no mail keys here)", ok.json);
  check((await row(id)).status === "pre_approved", "status is pre_approved");
  check((await pre()).status === 400, "cannot pre-approve twice");
  const rs = await admin("POST", `/api/admin/athlete-applications/${id}/resend-agreement-email`);
  check(rs.status === 502, "resend reaches the mail step", rs);

  const early = await admin("PATCH", `/api/admin/athlete-applications/${id}`, { status: "approved" });
  check(early.status === 400, "no final approval before signing", early);

  // applicant: forgot password -> code -> new password -> log in
  const me = client(), pw = crypto.randomBytes(9).toString("hex") + "A1!";
  check((await me("POST", "/api/auth/forgot-password", { email })).status === 200, "password code requested");
  const otp = (await db.query(`SELECT otp FROM password_reset_otps WHERE lower(email) = lower($1) ORDER BY expires_at DESC LIMIT 1`, [email])).rows[0]?.otp;
  check(!!otp, "password code created");
  check((await me("POST", "/api/auth/verify-otp", { email, otp })).status === 200, "code accepted");
  check((await me("POST", "/api/auth/reset-password-with-otp", { email, otp, password: pw })).status === 200, "password set");
  const login = await me("POST", "/api/auth/influencer/login", { email, password: pw });
  check(login.status === 200 && login.json.needsAgreement === true, "logs in and is sent to the agreement", login);

  const ag = (await me("GET", "/api/influencer/agreement")).json;
  check(ag.state === "awaiting" && ag.agreement?.confirmations?.length === 5, "agreement shown to the applicant", ag);
  const sign = (typedName: string, ticks = [true, true, true, true, true]) => me("POST", "/api/influencer/agreement/sign", { versionId: ag.agreement.id, confirmations: ticks, typedName });
  check((await sign("Someone Else")).status === 400, "wrong name refused");
  check((await sign(name, [true, true, true, true, false])).status === 400, "missing tick refused");
  const s = await sign("jose domingues");
  check(s.status === 200, "signs (accents and capitals do not matter)", s);
  check((await sign(name)).status !== 200, "cannot sign twice");
  check((await me("GET", "/api/influencer/agreement")).json.state === "signed", "applicant sees 'signed'");
  const copy = (await admin("GET", `/api/admin/athlete-applications/${id}/agreement`)).json;
  check(copy.typed_name === "jose domingues" && copy.agreement_body === clean.trim(), "admin can read the signed copy");

  const fin = await admin("PATCH", `/api/admin/athlete-applications/${id}`, { status: "approved" });
  check(fin.status === 200, "final approval", fin);
  const after = await row(id);
  check(after.status === "approved" && after.notes === "keep this note", "approved, and the pre-approval note is kept", after.notes);
  const prof = (await db.query(`SELECT ap.id, ap.discount_code, u.role FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id WHERE ap.application_id = $1`, [id])).rows[0];
  check(!!prof?.discount_code && prof.role === "athlete", "profile and code created", prof);
  const dash = await me("GET", "/api/athlete/dashboard");
  const credit = (await db.query(`SELECT * FROM information_schema.tables WHERE table_name ILIKE '%credit%'`)).rows.map((t: any) => t.table_name);
  check((await me("GET", "/api/athlete/profile")).status === 200, "influencer opens their profile", { dash: dash.status, credit });
  check((await me("GET", "/api/influencer/agreement")).json.state === "approved", "applicant sees 'approved'");
  const again = await client()("POST", "/api/auth/influencer/login", { email, password: pw });
  check(again.status === 200 && again.json.needsAgreement === false, "next login goes to the dashboard", again);

  // the public form is for adults only
  const apply = (dob: string | undefined, who: string) => client()("POST", "/api/athlete-applications", { fullName: "Form Test", email: `${who}-${run}@example.com`, sport: "Running", message: "Test", dateOfBirth: dob });
  const teen = new Date(); teen.setUTCFullYear(teen.getUTCFullYear() - 16);
  check((await apply(undefined, "nodob")).status === 400, "form needs a date of birth");
  check((await apply(teen.toISOString().slice(0, 10), "teen")).status === 400, "under-18 is refused");
  check((await db.query(`SELECT 1 FROM athlete_applications WHERE email = $1`, [`teen-${run}@example.com`])).rowCount === 0, "under-18 details are not stored");
  check((await apply("2001-02-30", "bad")).status === 400, "impossible date is refused");
  check((await apply("1990-05-04", "adult")).status === 200, "adult can apply");

  // switching an influencer off must stop their codes
  const codes = async () => (await db.query(`SELECT COUNT(*) FILTER (WHERE v.is_active)::int v, COUNT(*) FILTER (WHERE c.is_active)::int c FROM influencer_discount_variants v LEFT JOIN coupons c ON UPPER(c.code) = UPPER(v.full_code) WHERE v.athlete_profile_id = $1`, [prof.id])).rows[0];
  check((await codes()).c > 0, "code works before deactivating");
  check((await admin("PATCH", `/api/admin/athlete-profiles/${prof.id}`, { is_active: false })).status === 200, "admin deactivates the influencer");
  const off = await codes();
  check(off.v === 0 && off.c === 0, "their codes are switched off", off);
  console.log("INACTIVE_PROFILE " + prof.id);

  // reject after pre-approval, and switching the agreement off
  const id2 = await newApplication("Second Person", `two-${run}@example.com`);
  await admin("POST", `/api/admin/athlete-applications/${id2}/pre-approve`, { scores: all(2), evidence: all("ig") });
  check((await admin("PATCH", `/api/admin/athlete-applications/${id2}`, { status: "rejected" })).status === 200, "a pre-approved applicant can be rejected");
  const id3 = await newApplication("Third Person", `three-${run}@example.com`);
  await admin("POST", "/api/admin/influencer-agreement/switch-off");
  check((await admin("POST", `/api/admin/athlete-applications/${id3}/pre-approve`, { scores: all(2), evidence: all("ig") })).status === 400, "no pre-approval while switched off");
  check((await admin("PATCH", `/api/admin/athlete-applications/${id3}`, { status: "approved" })).status === 200, "one-step approval works while switched off");

  // leave one waiting applicant and a live, unfinished agreement for checking the screens by hand
  await save(body);
  await newApplication("Screen Check", `screen-${run}@example.com`);
  await db.query(`UPDATE users SET email = 'screen-admin@example.com' WHERE email = $1 AND NOT EXISTS (SELECT 1 FROM users WHERE email = 'screen-admin@example.com')`, [adminEmail]);

  await db.end();
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(async (e) => { console.error(e); process.exit(1); });
