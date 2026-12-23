// Weekly work order report email. Run by .github/workflows/weekly-report.yml every morning;
// it only sends on the day chosen in the app (More → Reports), unless FORCE=true.
//
// Env:
//   GOOGLE_APPLICATION_CREDENTIALS  path to the Firebase service account key (set by the workflow)
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, REPORT_FROM   email account that sends the report
//   FORCE=true     send now, whatever the day
//   DRY_RUN=true   build the report and print it, but don't email or record a send
//   TO=a@b.com     send only to this address (for a test)
import { readFileSync } from "node:fs";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import nodemailer from "nodemailer";
import { buildReport, reportHtml, reportText, reportSubject, DEFAULT_REPORT_SETTINGS } from "./report.mjs";

const TZ = "America/Chicago";
const APP_URL = "https://minits-app-c26e1.web.app";
const env = process.env;
const flag = (k) => String(env[k] || "").toLowerCase() === "true";
const notice = (msg) => console.log(`::notice::${String(msg).replace(/\n/g, "%0A")}`);
const fail = (msg) => { console.log(`::error::${String(msg).replace(/\n/g, "%0A")}`); process.exit(1); };

const key = JSON.parse(readFileSync(env.GOOGLE_APPLICATION_CREDENTIALS, "utf8"));
initializeApp({ credential: cert(key), projectId: key.project_id });
const db = getFirestore();

const all = async (q) => (await q.get()).docs.map((d) => ({ id: d.id, ...d.data() }));

const settingsRef = db.doc("settings/report");
const snap = await settingsRef.get();
const settings = { ...DEFAULT_REPORT_SETTINGS, ...(snap.exists ? snap.data() : {}) };

const now = Date.now();
const weekday = new Date(new Date(now).toLocaleString("en-US", { timeZone: TZ })).getDay();
const force = flag("FORCE"), dry = flag("DRY_RUN");

if (!force && !dry) {
  if (!settings.enabled) { notice("Weekly email is off in the app (More → Reports). Nothing sent."); process.exit(0); }
  if (weekday !== Number(settings.day)) { console.log(`Not the report day (today ${weekday}, report day ${settings.day}).`); process.exit(0); }
  if (settings.lastSentAt && now - settings.lastSentAt < 20 * 3600 * 1000) { notice("Already sent today. Nothing sent."); process.exit(0); }
}

const since = now - 35 * 86400000;
const [jobs, time, requests, equipment, teams, props] = await Promise.all([
  all(db.collection("jobs")),
  all(db.collection("time").where("start", ">=", since)),
  all(db.collection("requests").where("status", "==", "new")),
  all(db.collection("equipment")),
  all(db.collection("teams")),
  all(db.collection("properties")),
]);

const report = buildReport({ jobs, time, requests, equipment, teams, props }, { now, staleDays: Number(settings.staleDays) || 7, tz: TZ });
const subject = reportSubject(report);
notice(`${subject}\nRead ${jobs.length} jobs, ${time.length} time entries, ${requests.length} new requests, ${equipment.length} units.`);

if (dry) {
  console.log(reportText(report));
  notice("Dry run: nothing emailed.");
  process.exit(0);
}

const to = env.TO ? env.TO.split(/[\s,;]+/).filter(Boolean) : settings.recipients || [];
if (!to.length) fail("No recipients. Add emails in the app under More → Reports.");
for (const k of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"]) if (!env[k]) fail(`Missing the ${k} secret in GitHub. See NOTES.md, Weekly report email.`);

const port = Number(env.SMTP_PORT || 587);
const transport = nodemailer.createTransport({
  host: env.SMTP_HOST, port, secure: port === 465,
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
});
try {
  const info = await transport.sendMail({
    from: env.REPORT_FROM || `Minits Work Orders <${env.SMTP_USER}>`,
    to: to.join(", "),
    subject,
    text: reportText(report) + `\n\nOpen the app: ${APP_URL}`,
    html: reportHtml(report, APP_URL),
  });
  notice(`Sent to ${to.length} recipient(s). Server said: ${info.response || "ok"}`);
} catch (e) {
  fail(`Email failed: ${e.message}`);
}

if (!env.TO) await settingsRef.set({ lastSentAt: now, lastSentTo: to.length }, { merge: true });
