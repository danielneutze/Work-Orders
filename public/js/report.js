// The weekly work order report: the numbers and the email.
// Pure JavaScript with no browser or Firebase imports, so the app (Reports screen preview)
// and the weekly email script (scripts/weekly-report.mjs) share exactly the same logic.

const DAY = 86400000;

export const DEFAULT_REPORT_SETTINGS = {
  enabled: false,
  recipients: [],
  day: 1,          // 0 = Sunday ... 6 = Saturday
  staleDays: 7,    // an open job with no activity for this many days is "stuck"
};

export function ms(t) {
  if (!t) return 0;
  if (typeof t === "number") return t;
  if (typeof t.toMillis === "function") return t.toMillis();
  if (t.seconds != null) return t.seconds * 1000;
  if (t._seconds != null) return t._seconds * 1000;
  const n = new Date(t).getTime();
  return Number.isFinite(n) ? n : 0;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// "2026-12-22" for a moment, in the given time zone.
function isoDay(t, tz) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
}

/**
 * data: { jobs, time, requests, equipment, teams, people, props } — arrays of plain objects (each with id).
 * opts: { now, days = 7, staleDays = 7, tz = "America/Chicago" }
 */
export function buildReport(data, opts = {}) {
  const now = opts.now || Date.now();
  const days = opts.days || 7;
  const staleDays = opts.staleDays || 7;
  const tz = opts.tz || "America/Chicago";
  const start = now - days * DAY;
  const prevStart = now - (days + 28) * DAY;
  const today = isoDay(now, tz);

  const teams = new Map((data.teams || []).map((t) => [t.id, t.name]));
  const props = new Map((data.props || []).map((p) => [p.id, p.name]));
  const teamName = (id) => teams.get(id) || "No team";
  const jobs = (data.jobs || []).map((j) => ({
    ...j,
    created: ms(j.createdAt), completed: ms(j.completedAt), updated: ms(j.updatedAt) || ms(j.createdAt),
    place: j.equipmentLabel || props.get(j.propertyId) || "",
    teamLabel: teamName(j.teamId),
  }));

  const open = jobs.filter((j) => j.status !== "done");
  const doneThisWeek = jobs.filter((j) => j.status === "done" && j.completed >= start && j.completed <= now);
  const donePrev = jobs.filter((j) => j.status === "done" && j.completed >= prevStart && j.completed < start);
  const openedThisWeek = jobs.filter((j) => j.created >= start && j.created <= now);
  const hoursToDone = (j) => (j.completed && j.created ? (j.completed - j.created) / 3600000 : null);
  const durs = doneThisWeek.map(hoursToDone).filter((h) => h != null && h >= 0);
  const prevDurs = donePrev.map(hoursToDone).filter((h) => h != null && h >= 0);

  const ageDays = (j) => Math.floor((now - j.created) / DAY);
  const idleDays = (j) => Math.floor((now - j.updated) / DAY);
  const row = (j) => ({
    id: j.id, number: j.number || "", title: j.title || "", team: j.teamLabel, place: j.place,
    assignee: j.assigneeName || "Unassigned", status: j.status, priority: j.priority, due: j.due || "",
    ageDays: ageDays(j), idleDays: idleDays(j), hours: hoursToDone(j),
    minutes: j.minutesTotal || 0, parts: j.partsTotal || 0,
  });

  const stale = open.filter((j) => idleDays(j) >= staleDays).sort((a, b) => a.updated - b.updated).map(row);
  const overdue = open.filter((j) => j.due && j.due < today).sort((a, b) => (a.due < b.due ? -1 : 1)).map(row);
  const waitingParts = open.filter((j) => j.status === "parts").sort((a, b) => a.updated - b.updated).map(row);
  const unassigned = open.filter((j) => !(j.assigneeUids && j.assigneeUids.length) && !j.assigneeUid).map(row);
  const oldestOpen = open.slice().sort((a, b) => a.created - b.created).slice(0, 10).map(row);
  const slowestDone = doneThisWeek.slice().sort((a, b) => (hoursToDone(b) || 0) - (hoursToDone(a) || 0)).slice(0, 5).map(row);

  // Labor logged this week, from time entries.
  const weekTime = (data.time || []).filter((e) => ms(e.start) >= start && ms(e.start) <= now);

  // By team
  const teamIds = [...new Set([...jobs.map((j) => j.teamId), ...weekTime.map((e) => e.teamId)].filter(Boolean))];
  const byTeam = teamIds.map((id) => {
    const tDone = doneThisWeek.filter((j) => j.teamId === id);
    const tDurs = tDone.map(hoursToDone).filter((h) => h != null && h >= 0);
    return {
      team: teamName(id),
      opened: openedThisWeek.filter((j) => j.teamId === id).length,
      completed: tDone.length,
      open: open.filter((j) => j.teamId === id).length,
      overdue: overdue.filter((r) => r.team === teamName(id)).length,
      stuck: stale.filter((r) => r.team === teamName(id)).length,
      avgHours: avg(tDurs),
      minutes: weekTime.filter((e) => e.teamId === id).reduce((a, e) => a + (e.minutes || 0), 0),
      parts: tDone.reduce((a, j) => a + (j.partsTotal || 0), 0),
    };
  }).sort((a, b) => b.open + b.completed - (a.open + a.completed));

  // By person: jobs finished (as assignee) and hours logged this week.
  const people = new Map();
  const person = (name) => { if (!people.has(name)) people.set(name, { name, completed: 0, minutes: 0, open: 0 }); return people.get(name); };
  // A job with several people counts for each of them.
  const names = (j) => (j.assigneeNames && j.assigneeNames.length ? j.assigneeNames : j.assigneeName ? [j.assigneeName] : []);
  doneThisWeek.forEach((j) => names(j).forEach((n) => person(n).completed++));
  open.forEach((j) => names(j).forEach((n) => person(n).open++));
  weekTime.forEach((e) => { if (e.name) person(e.name).minutes += e.minutes || 0; });
  const byPerson = [...people.values()].sort((a, b) => b.minutes - a.minutes || b.completed - a.completed);

  const waitingRequests = (data.requests || [])
    .filter((r) => r.status === "new" && now - ms(r.createdAt) >= 2 * DAY)
    .sort((a, b) => ms(a.createdAt) - ms(b.createdAt))
    .map((r) => ({ id: r.id, text: (r.text || "").split("\n")[0], by: r.byName || "", team: r.teamId ? teamName(r.teamId) : "No team", ageDays: Math.floor((now - ms(r.createdAt)) / DAY) }));

  const unitsOut = (data.equipment || [])
    .filter((u) => u.status === "down" || u.status === "shop")
    .map((u) => ({ id: u.id, label: [u.unit, u.name].filter(Boolean).join(" · "), status: u.status, openJobs: open.filter((j) => j.equipmentId === u.id).length }))
    .sort((a, b) => (a.status === "down" ? -1 : 1) - (b.status === "down" ? -1 : 1));

  return {
    generatedAt: now, start, end: now, days, staleDays, tz,
    totals: {
      opened: openedThisWeek.length, completed: doneThisWeek.length, open: open.length,
      overdue: overdue.length, stuck: stale.length, waitingParts: waitingParts.length, unassigned: unassigned.length,
      attention: new Set([...overdue, ...stale].map((j) => j.id)).size,
      laborMinutes: weekTime.reduce((a, e) => a + (e.minutes || 0), 0),
      parts: doneThisWeek.reduce((a, j) => a + (j.partsTotal || 0), 0),
    },
    completion: { count: durs.length, avgHours: avg(durs), medianHours: median(durs), prevAvgHours: avg(prevDurs), prevCount: prevDurs.length },
    byTeam, byPerson, stale, overdue, waitingParts, oldestOpen, slowestDone, waitingRequests, unitsOut,
  };
}

// ---------------- Formatting ----------------
export function fmtDuration(hours) {
  if (hours == null) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${hours < 10 ? hours.toFixed(1).replace(/\.0$/, "") : Math.round(hours)} hrs`;
  const d = hours / 24;
  return `${d < 10 ? d.toFixed(1).replace(/\.0$/, "") : Math.round(d)} days`;
}
const fmtMin = (m) => { m = Math.round(m || 0); const h = Math.floor(m / 60); return h ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`; };
const money = (n) => "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dayLabel = (t, tz) => new Date(t).toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric" });
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function reportSubject(r) {
  const bits = [`${r.totals.completed} done`, `${r.totals.open} open`];
  if (r.totals.overdue) bits.push(`${r.totals.overdue} overdue`);
  if (r.totals.stuck) bits.push(`${r.totals.stuck} stuck`);
  return `Weekly work orders, ${dayLabel(r.start, r.tz)}–${dayLabel(r.end, r.tz)}: ${bits.join(", ")}`;
}

// Email-safe HTML: tables and inline styles only, readable in Outlook, Gmail and Apple Mail.
export function reportHtml(r, appUrl = "https://minits-app-c26e1.web.app") {
  const C = { ink: "#0f1d26", muted: "#536371", line: "#d0d9e0", bg: "#eef2f5", accent: "#0072a3", danger: "#b0281f", warn: "#8a5a10", ok: "#2c7a4b" };
  const font = "font-family:Segoe UI,Helvetica,Arial,sans-serif;";
  const th = `style="${font}text-align:left;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:${C.muted};padding:6px 8px;border-bottom:1px solid ${C.line};font-weight:600"`;
  const thR = th.replace("text-align:left", "text-align:right");
  const td = `style="${font}font-size:14px;color:${C.ink};padding:8px;border-bottom:1px solid ${C.line};vertical-align:top"`;
  const tdR = td.replace("vertical-align:top", "vertical-align:top;text-align:right;white-space:nowrap");
  const small = (s) => `<div style="${font}font-size:12px;color:${C.muted};margin-top:2px">${s}</div>`;
  const link = (j) => `<a href="${appUrl}/#/job/${esc(j.id)}" style="color:${C.ink};text-decoration:none;font-weight:600">${esc(j.title)}</a>`;
  const section = (title, note, body) => `
    <tr><td style="padding:22px 24px 4px"><div style="${font}font-size:13px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${C.accent}">${title}</div>
      ${note ? `<div style="${font}font-size:13px;color:${C.muted};margin-top:2px">${note}</div>` : ""}</td></tr>
    <tr><td style="padding:6px 24px 0">${body}</td></tr>`;
  const table = (head, rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${head}${rows}</table>`;
  const tile = (n, label, color = C.ink) => `<td width="25%" style="padding:4px"><div style="background:#ffffff;border:1px solid ${C.line};border-radius:10px;padding:12px">
    <div style="${font}font-size:26px;font-weight:700;color:${color};line-height:1">${n}</div><div style="${font}font-size:12px;color:${C.muted};margin-top:4px">${label}</div></div></td>`;

  const t = r.totals, c = r.completion;
  let trend = "";
  if (c.avgHours != null && c.prevAvgHours != null && c.prevCount >= 2) {
    const diff = c.avgHours - c.prevAvgHours;
    const pct = Math.round(Math.abs(diff) / c.prevAvgHours * 100);
    trend = pct < 10 ? " About the same as the previous 4 weeks." :
      diff < 0 ? ` <span style="color:${C.ok};font-weight:600">${pct}% faster</span> than the previous 4 weeks (${fmtDuration(c.prevAvgHours)}).` :
      ` <span style="color:${C.danger};font-weight:600">${pct}% slower</span> than the previous 4 weeks (${fmtDuration(c.prevAvgHours)}).`;
  }

  const jobRows = (list, extra) => list.map((j) => `<tr><td ${td}>${link(j)}${small(`${esc(j.number)} · ${esc(j.team)}${j.place ? ` · ${esc(j.place)}` : ""} · ${esc(j.assignee)}`)}</td><td ${tdR}>${extra(j)}</td></tr>`).join("");

  let html = `<!doctype html><html><body style="margin:0;padding:0;background:${C.bg}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:20px 10px">
  <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:${C.bg}">
    <tr><td style="background:${C.ink};border-radius:12px 12px 0 0;padding:20px 24px">
      <div style="${font}font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#00dbff;font-weight:700">Minits · Work Orders</div>
      <div style="${font}font-size:22px;font-weight:700;color:#ffffff;margin-top:4px">Weekly report</div>
      <div style="${font}font-size:13px;color:#a9bcc8;margin-top:2px">${dayLabel(r.start, r.tz)} – ${dayLabel(r.end, r.tz)}</div></td></tr>
    <tr><td style="padding:16px 20px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      ${tile(t.completed, "completed this week", C.ok)}${tile(t.opened, "new this week")}${tile(t.open, "still open")}${tile(t.attention, "overdue or stuck", t.attention ? C.danger : C.ink)}
    </tr></table></td></tr>
    <tr><td style="padding:14px 24px 0"><div style="${font}font-size:15px;color:${C.ink};line-height:1.5">
      ${c.count ? `Jobs finished this week took <b>${fmtDuration(c.avgHours)}</b> on average from creation to done (middle job: ${fmtDuration(c.medianHours)}).${trend}` : "No jobs were finished this week."}
      ${t.laborMinutes ? ` The crew logged <b>${fmtMin(t.laborMinutes)}</b> of labor${t.parts ? ` and <b>${money(t.parts)}</b> in parts on finished jobs` : ""}.` : ""}</div></td></tr>`;

  if (r.byTeam.length) html += section("By team", "", table(
    `<tr><th ${th}>Team</th><th ${thR}>Done</th><th ${thR}>Avg time</th><th ${thR}>Open</th><th ${thR}>Late / stuck</th><th ${thR}>Labor</th></tr>`,
    r.byTeam.map((b) => `<tr><td ${td}><b>${esc(b.team)}</b></td><td ${tdR}>${b.completed}</td><td ${tdR}>${fmtDuration(b.avgHours)}</td><td ${tdR}>${b.open}</td>
      <td ${tdR}${b.overdue + b.stuck ? ` style="color:${C.danger}"` : ""}>${b.overdue} / ${b.stuck}</td><td ${tdR}>${fmtMin(b.minutes)}</td></tr>`).join("")));

  if (r.stale.length) html += section(`Stuck: no activity in ${r.staleDays}+ days (${r.stale.length})`, "Open jobs nobody has touched. Oldest activity first.", table(
    `<tr><th ${th}>Job</th><th ${thR}>Idle</th></tr>`, jobRows(r.stale.slice(0, 15), (j) => `<b style="color:${C.danger}">${plural(j.idleDays, "day")}</b>${small(`open ${j.ageDays}d`)}`)) +
    (r.stale.length > 15 ? small(`…and ${r.stale.length - 15} more in the app.`) : ""));

  if (r.overdue.length) html += section(`Overdue (${r.overdue.length})`, "", table(
    `<tr><th ${th}>Job</th><th ${thR}>Was due</th></tr>`, jobRows(r.overdue.slice(0, 15), (j) => `<b style="color:${C.danger}">${esc(new Date(j.due + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }))}</b>`)));

  if (r.waitingParts.length) html += section(`Waiting on parts (${r.waitingParts.length})`, "", table(
    `<tr><th ${th}>Job</th><th ${thR}>Waiting</th></tr>`, jobRows(r.waitingParts.slice(0, 15), (j) => `<span style="color:${C.warn};font-weight:600">${plural(j.idleDays, "day")}</span>`)));

  if (r.slowestDone.length) html += section("Longest jobs finished this week", "", table(
    `<tr><th ${th}>Job</th><th ${thR}>Took</th></tr>`, jobRows(r.slowestDone, (j) => `<b>${fmtDuration(j.hours)}</b>${j.minutes ? small(`${fmtMin(j.minutes)} labor`) : ""}`)));

  if (r.byPerson.length) html += section("By person", "Jobs finished as the assignee and time logged this week.", table(
    `<tr><th ${th}>Name</th><th ${thR}>Done</th><th ${thR}>Still open</th><th ${thR}>Hours</th></tr>`,
    r.byPerson.map((p) => `<tr><td ${td}>${esc(p.name)}</td><td ${tdR}>${p.completed}</td><td ${tdR}>${p.open}</td><td ${tdR}>${fmtMin(p.minutes)}</td></tr>`).join("")));

  if (r.waitingRequests.length) html += section(`Requests waiting 2+ days (${r.waitingRequests.length})`, "Nobody has turned these into a work order or declined them yet.", table(
    `<tr><th ${th}>Request</th><th ${thR}>Waiting</th></tr>`,
    r.waitingRequests.slice(0, 10).map((q) => `<tr><td ${td}>${esc(q.text)}${small(`${esc(q.by)} · ${esc(q.team)}`)}</td><td ${tdR}>${plural(q.ageDays, "day")}</td></tr>`).join("")));

  if (r.unitsOut.length) html += section(`Equipment out of service (${r.unitsOut.length})`, "", table(
    `<tr><th ${th}>Unit</th><th ${thR}>Status</th></tr>`,
    r.unitsOut.map((u) => `<tr><td ${td}>${esc(u.label)}${u.openJobs ? small(plural(u.openJobs, "open job")) : ""}</td><td ${tdR}><b style="color:${u.status === "down" ? C.danger : C.warn}">${u.status === "down" ? "Down" : "In shop"}</b></td></tr>`).join("")));

  if (!r.stale.length && !r.overdue.length && !r.waitingParts.length) html += section("Nothing stuck", "", `<div style="${font}font-size:14px;color:${C.ok}">No overdue, stuck or waiting-on-parts jobs. Nice week.</div>`);

  html += `
    <tr><td style="padding:24px"><a href="${appUrl}" style="${font}display:inline-block;background:${C.accent};color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 18px;border-radius:8px">Open the app</a>
      <div style="${font}font-size:12px;color:${C.muted};margin-top:14px">Sent every week by Minits Work Orders. Change who gets it or which day under More → Reports.</div></td></tr>
  </table></td></tr></table></body></html>`;
  return html;
}

export function reportText(r) {
  const t = r.totals, c = r.completion;
  const lines = [reportSubject(r), "",
    `Completed: ${t.completed} · New: ${t.opened} · Open: ${t.open} · Overdue: ${t.overdue} · Stuck ${r.staleDays}+ days: ${t.stuck}`,
    c.count ? `Average time to complete: ${fmtDuration(c.avgHours)} (middle job ${fmtDuration(c.medianHours)})` : "No jobs finished this week.", ""];
  const list = (title, rows, f) => { if (rows.length) { lines.push(title); rows.slice(0, 15).forEach((j) => lines.push(`- ${f(j)}`)); lines.push(""); } };
  list("STUCK", r.stale, (j) => `${j.title} (${j.team}, ${j.assignee}) idle ${j.idleDays} days`);
  list("OVERDUE", r.overdue, (j) => `${j.title} (${j.team}, ${j.assignee}) due ${j.due}`);
  list("WAITING ON PARTS", r.waitingParts, (j) => `${j.title} (${j.team}) ${j.idleDays} days`);
  list("REQUESTS WAITING", r.waitingRequests, (q) => `${q.text} (${q.by}) ${q.ageDays} days`);
  return lines.join("\n");
}
