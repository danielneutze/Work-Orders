// Reports (owner only): weekly email settings and a live preview of this week's report.
import { S, isOwner } from "../store.js";
import { db, doc, getDoc, setDoc, getDocs, collection, query, where, serverTimestamp } from "../fb.js";
import { buildReport, reportHtml, reportSubject, DEFAULT_REPORT_SETTINGS, ms } from "../report.js";
import { esc, toast, errorText, fmtStamp } from "../ui.js";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
let rerender = () => {};
export function setRerender(fn) { rerender = fn; }

let settings = null;     // settings/report, once loaded
let time = null;         // time entries for the last 5 weeks
let loading = false;
let saved = "";

async function load() {
  if (loading) return;
  loading = true;
  try {
    const snap = await getDoc(doc(db, "settings", "report"));
    settings = { ...DEFAULT_REPORT_SETTINGS, ...(snap.exists() ? snap.data() : {}) };
    if (!settings.recipients.length && S.profile?.email) settings.recipients = [S.profile.email];
    const since = Date.now() - 35 * 86400000;
    const ts = await getDocs(query(collection(db, "time"), where("start", ">=", since)));
    time = ts.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (e) {
    console.warn("report load", e);
    settings = settings || { ...DEFAULT_REPORT_SETTINGS };
    time = time || [];
  }
  loading = false;
  rerender();
}
export function resetReports() { settings = null; time = null; }

export function reportsView() {
  if (!isOwner()) return `<div class="empty"><p>Reports are for the owner.</p></div>`;
  if (!settings || !time) { load(); return `<h2>Reports</h2><div class="empty"><p>Loading…</p></div>`; }

  const report = buildReport({
    jobs: [...S.jobs.values()], time, requests: [...S.inbox.values()], equipment: [...S.equipment.values()],
    teams: [...S.teams.values()], props: [...S.props.values()],
  }, { staleDays: settings.staleDays });
  const s = settings;

  return `<div><p class="eyebrow">Owner only</p><h2>Reports</h2></div>
    <form class="panel" data-form="report-settings">
      <div class="row between"><h3>Weekly email</h3>
        <label class="check-inline" for="rsOn"><input type="checkbox" id="rsOn" name="enabled" ${s.enabled ? "checked" : ""}> On</label></div>
      <label class="lbl">Send to<span class="hint">One email per line. Anyone can receive it, even without an app login.</span>
        <textarea class="in" id="rsTo" name="recipients" rows="3" placeholder="daniel@minitstx.com">${esc(s.recipients.join("\n"))}</textarea></label>
      <div class="grid2"><label class="lbl">Day<select class="in" id="rsDay" name="day">${DAYS.map((d, i) => `<option value="${i}" ${i === Number(s.day) ? "selected" : ""}>${d}</option>`).join("")}</select>
          <span class="hint">Arrives around 6 AM.</span></label>
        <label class="lbl">"Stuck" after<select class="in" id="rsStale" name="staleDays">${[3, 5, 7, 10, 14].map((n) => `<option value="${n}" ${n === Number(s.staleDays) ? "selected" : ""}>${n} days with no activity</option>`).join("")}</select></label></div>
      <div class="row between wrap"><span class="muted small">${s.lastSentAt ? `Last sent ${fmtStamp(s.lastSentAt)}${s.lastSentTo ? ` to ${s.lastSentTo} people` : ""}` : "Not sent yet."}${saved ? ` · ${esc(saved)}` : ""}</span>
        <button class="btn primary" type="submit">Save</button></div>
    </form>
    <section class="panel">
      <div class="row between wrap"><h3>This week so far</h3><span class="muted small">What the email would say right now</span></div>
      <p class="strong" style="margin:0">${esc(reportSubject(report))}</p>
      <iframe class="report-frame" id="reportFrame" title="Weekly report preview" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcdoc="${esc(reportHtml(report, location.origin))}"></iframe>
    </section>`;
}

// Size the preview to its content once it loads.
document.addEventListener("load", (e) => {
  const f = e.target;
  if (f && f.id === "reportFrame") {
    try {
      const d = f.contentDocument, el = d.documentElement;
      // Shrink the email to fit narrow screens, the way phone mail apps do.
      const k = Math.min(1, f.clientWidth / Math.max(el.scrollWidth, 1));
      if (k < 1) d.body.style.zoom = String(k);
      f.style.height = Math.ceil(el.scrollHeight * (k < 1 && !CSS.supports("zoom", "1") ? k : 1)) + 8 + "px";
    } catch { f.style.height = "1400px"; }
  }
}, true);

export async function onReportsSubmit(form) {
  if (form.dataset.form !== "report-settings") return false;
  const fd = new FormData(form);
  const recipients = String(fd.get("recipients") || "").split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const bad = recipients.filter((r) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r));
  if (bad.length) { toast(`Check this email: ${bad[0]}`); return true; }
  const enabled = fd.get("enabled") === "on";
  if (enabled && !recipients.length) { toast("Add at least one email, or turn the weekly email off."); return true; }
  const next = { enabled, recipients, day: Number(fd.get("day")), staleDays: Number(fd.get("staleDays")) };
  try {
    await setDoc(doc(db, "settings", "report"), { ...next, updatedAt: serverTimestamp() }, { merge: true });
    settings = { ...settings, ...next };
    saved = enabled ? `Saved. Next email ${DAYS[next.day]}.` : "Saved. Weekly email is off.";
    toast(enabled ? `Saved. The report goes out every ${DAYS[next.day]}.` : "Saved. Weekly email is off.");
    rerender(true);
  } catch (x) { toast(errorText(x)); }
  return true;
}
