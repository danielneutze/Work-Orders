// Vehicles and equipment for the mechanic shop: the list, one unit's page, and the add/edit form.
import { S, myTeams, teamName, canSeeEquipment, canManageTeam, shopTeamId, unitLabel } from "../store.js";
import * as A from "../actions.js";
import { esc, money, fmtDate, fmtDay, fmtMinutes, today, toast, errorText, sheet, closeSheet, confirmTap } from "../ui.js";
import { EQUIPMENT_TYPES } from "../config.js";
import { jobForm, readJobForm, wireJobForm } from "./jobs.js";

const STATUS = [
  { k: "running", label: "Running", cls: "u-running" },
  { k: "shop", label: "In shop", cls: "u-shop" },
  { k: "down", label: "Down", cls: "u-down" },
];
const ST = Object.fromEntries(STATUS.map((s) => [s.k, s]));
const view = { filter: "all", q: "", loc: "" };
let rerender = () => {};
export function setRerender(fn) { rerender = fn; }

const meterUnit = (u) => (u.meter === "hours" ? "hrs" : "mi");
const hasMeter = (u) => u.meter !== "none";
const reading = (u) => (u.reading == null || !hasMeter(u) ? "" : `${Number(u.reading).toLocaleString()} ${meterUnit(u)}`);
// Units away from home base (e.g. Colorado) get a tag so they stand out.
const isAway = (u) => /colorado/i.test(u.location || "");
const locTag = (u) => (u.location ? `<span class="${isAway(u) ? "loc-tag away" : "loc-tag"}">${esc(u.location)}</span>` : "");
const unitJobs = (id) => [...S.jobs.values()].filter((j) => j.equipmentId === id);
const sortUnits = (a, b) => unitLabel(a).localeCompare(unitLabel(b), undefined, { numeric: true });

// ---------------- List ----------------
export function equipmentView() {
  if (!canSeeEquipment()) return `<div class="empty"><p>Equipment is for the mechanic shop team. Ask the owner if you need access.</p></div>`;
  const all = [...S.equipment.values()].sort(sortUnits);
  const openJobs = (id) => unitJobs(id).filter((j) => j.status !== "done");
  const counts = { all: all.length, shop: all.filter((u) => u.status === "shop").length, down: all.filter((u) => u.status === "down").length };
  let list = view.filter === "all" ? all : all.filter((u) => u.status === view.filter);
  const locs = [...new Set(all.map((u) => (u.location || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (view.loc) list = list.filter((u) => (u.location || "").toLowerCase() === view.loc);
  if (view.q) {
    const q = view.q.toLowerCase();
    list = list.filter((u) => [u.unit, u.name, u.type, u.make, u.model, u.vin, u.plate, u.location].join(" ").toLowerCase().includes(q));
  }
  let h = `<div class="row between"><div><p class="eyebrow">${esc(teamName(shopTeamId()))}</p><h2>Equipment</h2></div>
    <button class="btn primary" data-act="new-unit">+ Add unit</button></div>`;
  if (!all.length) return h + `<div class="empty"><p>Add each truck, trailer, tractor, mower and machine the shop works on. Then pick the unit when you create a shop work order, and every repair, part and hour builds up its history.</p></div>`;
  h += `<div class="row wrap"><div class="chips" role="group" aria-label="Show">
    ${[["all", `All · ${counts.all}`], ["shop", `In shop · ${counts.shop}`], ["down", `Down · ${counts.down}`]].map(([k, l]) => `<button class="chip" data-act="unit-filter" data-v="${k}" aria-pressed="${view.filter === k}">${l}</button>`).join("")}</div>
    ${locs.length > 1 ? `<select class="in sm" id="unitLoc" aria-label="Location"><option value="">All locations</option>${locs.map((l) => `<option value="${esc(l.toLowerCase())}" ${view.loc === l.toLowerCase() ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}</div>
    ${all.length > 8 ? `<input class="in" id="unitSearch" type="search" placeholder="Search unit #, make, VIN, plate" value="${esc(view.q)}" aria-label="Search equipment">` : ""}`;
  if (!list.length) return h + `<div class="empty"><p>Nothing matches.</p></div>`;
  return h + `<div class="list">${list.map((u) => {
    const st = ST[u.status] || ST.running;
    const open = openJobs(u.id);
    return `<a class="ticket ${st.cls}" href="#/unit/${esc(u.id)}">
      <div class="t-head"><span class="mono muted">${esc(u.unit || "")}${u.type ? ` · ${esc(u.type)}` : ""}</span><span class="pill ${st.cls}">${st.label}</span></div>
      <div class="t-title">${esc(u.name || u.unit || "Unit")}</div>
      <div class="t-meta">${locTag(u)}${reading(u) ? `<span class="num">${reading(u)}</span>` : ""}${u.usedBy ? `<span>${esc(teamName(u.usedBy))}</span>` : ""}
        ${open.length ? `<span class="warn">${open.length} open job${open.length > 1 ? "s" : ""}</span>` : ""}</div></a>`;
  }).join("")}</div>`;
}

// ---------------- One unit ----------------
export function unitView(id) {
  const u = S.equipment.get(id);
  if (!u) return `<a href="#/equipment" class="btn ghost">← Equipment</a><div class="empty"><p>${S.ready ? "This unit was deleted, or you don't have access to it." : "Loading…"}</p></div>`;
  const jobs = unitJobs(id).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  const open = jobs.filter((j) => j.status !== "done"), done = jobs.filter((j) => j.status === "done");
  const yr = new Date().getFullYear();
  const thisYear = jobs.filter((j) => j.createdAt?.seconds && new Date(j.createdAt.seconds * 1000).getFullYear() === yr);
  const sum = (js, k) => js.reduce((a, j) => a + (j[k] || 0), 0);
  const mgr = canManageTeam(u.teamId);
  const fact = (label, val) => (val ? `<div><dt>${label}</dt><dd>${esc(val)}</dd></div>` : "");

  let h = `<div class="row between"><a href="#/equipment" class="btn ghost">← Equipment</a><button class="btn sm" data-act="edit-unit" data-id="${esc(id)}">Edit</button></div>
    <div><span class="mono muted">${esc(u.unit || "")}${u.type ? ` · ${esc(u.type)}` : ""}</span><h2 class="job-title">${esc(u.name || u.unit)}</h2>${u.location ? `<div style="margin-top:6px">${locTag(u)}</div>` : ""}</div>
    <div class="seg seg3col" role="group" aria-label="Status">${STATUS.map((s) => `<button class="${s.cls}" data-act="unit-status" data-id="${esc(id)}" data-v="${s.k}" aria-pressed="${(u.status || "running") === s.k}">${s.label}</button>`).join("")}</div>
    ${!hasMeter(u) ? "" : `<section class="panel">
      <div class="row between"><div><p class="lbl">${u.meter === "hours" ? "Hour meter" : "Odometer"}</p>
        <p class="big2 num" style="margin:0">${u.reading == null ? "Not logged" : reading(u)}</p>
        ${u.readingAt ? `<p class="muted small" style="margin:0">Logged ${fmtDate(u.readingAt)}${u.readingByName ? ` by ${esc(u.readingByName)}` : ""}</p>` : ""}</div>
        <button class="btn" data-act="log-reading" data-id="${esc(id)}">Update</button></div>
    </section>`}
    ${(() => {
      const facts = fact("Make", u.make) + fact("Model", u.model) + fact("Year", u.year) + fact("Used by", u.usedBy ? teamName(u.usedBy) : "") + fact("Location / driver", u.location) + fact("VIN / serial", u.vin) + fact("Plate", u.plate);
      return facts || u.notes ? `<section class="panel">${facts ? `<dl class="facts">${facts}</dl>` : ""}
        ${u.notes ? `<div><h3>Notes</h3><p class="notes">${esc(u.notes)}</p></div>` : ""}</section>` : "";
    })()}
    <div class="grid3 stats">
      <div class="stat"><span class="lbl">Parts ${yr}</span><b class="num">${money.format(sum(thisYear, "partsTotal"))}</b></div>
      <div class="stat"><span class="lbl">Labor ${yr}</span><b class="num">${fmtMinutes(sum(thisYear, "minutesTotal"))}</b></div>
      <div class="stat"><span class="lbl">Repairs</span><b class="num">${jobs.length}</b></div></div>
    <button class="btn primary block" data-act="unit-job" data-id="${esc(id)}">+ New shop job for ${esc(u.unit || "this unit")}</button>`;

  const row = (j) => `<a class="r rowlink" href="#/job/${esc(j.id)}"><span>${esc(j.title)}<small>${esc(j.number)} · ${j.status === "done" ? `Done ${fmtDate(j.completedAt)}` : j.due ? `Due ${fmtDay(j.due)}` : "Open"}${j.assigneeName ? ` · ${esc(j.assigneeName)}` : ""}</small></span>
    <span class="right small num">${j.partsTotal ? money.format(j.partsTotal) : ""}${j.minutesTotal ? `<br>${fmtMinutes(j.minutesTotal)}` : ""}</span></a>`;
  if (open.length) h += `<section class="panel"><h3>Open jobs</h3><div class="rows">${open.map(row).join("")}</div></section>`;
  h += `<section class="panel"><h3>Service history</h3>${done.length ? `<div class="rows">${done.map(row).join("")}</div>` : `<p class="muted">No finished jobs yet. Finished shop jobs for this unit show up here with their parts and labor.</p>`}</section>`;
  if (mgr) h += `<div class="row end"><button class="btn danger" data-act="del-unit" data-id="${esc(id)}">Delete unit</button></div>`;
  return h;
}

// ---------------- Add / edit ----------------
function unitSheet(id) {
  const u = id ? S.equipment.get(id) : { meter: "miles" };
  const teams = [...S.teams.values()].sort((a, b) => a.name.localeCompare(b.name));
  sheet({
    title: id ? `Edit ${u.unit || "unit"}` : "Add vehicle or equipment", submitLabel: id ? "Save" : "Add unit",
    body: `<div class="grid2"><label class="lbl">Unit # / nickname<input class="in" id="uUnit" name="unit" required value="${esc(u.unit || "")}" placeholder="e.g. T-04, Big mower"></label>
      <label class="lbl">Type<select class="in" id="uType" name="type">${EQUIPMENT_TYPES.map((t) => `<option ${t === u.type ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label></div>
      <label class="lbl">Description<input class="in" id="uName" name="name" value="${esc(u.name || "")}" placeholder="e.g. 2019 Ford F-250, white"></label>
      <div class="grid3"><label class="lbl">Year<input class="in" id="uYear" name="year" inputmode="numeric" maxlength="4" value="${esc(u.year || "")}"></label>
      <label class="lbl">Make<input class="in" id="uMake" name="make" value="${esc(u.make || "")}" placeholder="Ford"></label>
      <label class="lbl">Model<input class="in" id="uModel" name="model" value="${esc(u.model || "")}" placeholder="F-250"></label></div>
      <div class="grid2"><label class="lbl">VIN / serial #<input class="in" id="uVin" name="vin" value="${esc(u.vin || "")}" autocapitalize="characters"></label>
      <label class="lbl">Plate<input class="in" id="uPlate" name="plate" value="${esc(u.plate || "")}" autocapitalize="characters"></label></div>
      <div class="grid2"><label class="lbl">Tracks<select class="in" id="uMeter" name="meter"><option value="miles" ${u.meter !== "hours" ? "selected" : ""}>Miles</option><option value="hours" ${u.meter === "hours" ? "selected" : ""}>Engine hours</option><option value="none" ${u.meter === "none" ? "selected" : ""}>Nothing (trailer, attachment)</option></select></label>
      ${id ? `<label class="lbl">Used by<select class="in" id="uUsedBy" name="usedBy"><option value="">Shared</option>${teams.map((t) => `<option value="${esc(t.id)}" ${t.id === u.usedBy ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>`
        : `<label class="lbl">Current reading<input class="in" id="uReading" name="reading" inputmode="decimal" placeholder="Odometer or hours"></label>`}</div>
      ${id ? "" : `<label class="lbl">Used by<select class="in" id="uUsedBy" name="usedBy"><option value="">Shared</option>${teams.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select></label>`}
      <label class="lbl">Location / driver<input class="in" id="uLoc" name="location" list="unitLocs" value="${esc(u.location || "")}" placeholder="e.g. Ranch, Colorado, or who drives it">
        <datalist id="unitLocs">${[...new Set([...S.equipment.values()].map((x) => x.location).filter(Boolean))].map((l) => `<option value="${esc(l)}">`).join("")}</datalist></label>
      <label class="lbl">Notes<textarea class="in" id="uNotes" name="notes" placeholder="Oil type, filter numbers, tire size, known issues">${esc(u.notes || "")}</textarea></label>`,
    onSubmit: async (fd) => {
      const v = (k) => String(fd.get(k) || "").trim();
      const data = { unit: v("unit"), type: v("type"), name: v("name"), year: v("year"), make: v("make"), model: v("model"),
        vin: v("vin").toUpperCase(), plate: v("plate").toUpperCase(), meter: v("meter") || "miles", usedBy: v("usedBy"), location: v("location"), notes: v("notes") };
      if (!data.name) data.name = [data.year, data.make, data.model].filter(Boolean).join(" ");
      if (!id) {
        const r = v("reading").replace(/[^\d.]/g, "");
        data.reading = r === "" ? null : Number(r);
      }
      const nid = await A.saveUnit(id, data);
      if (!id) { toast("Unit added"); setTimeout(() => (location.hash = `#/unit/${nid}`), 0); }
    },
  });
}

// ---------------- Events ----------------
export async function onEquipmentClick(t) {
  const act = t.dataset.act, id = t.dataset.id;
  try {
    switch (act) {
      case "unit-filter": view.filter = t.dataset.v; rerender(); return true;
      case "new-unit": unitSheet(null); return true;
      case "edit-unit": unitSheet(id); return true;
      case "unit-status": if ((S.equipment.get(id) || {}).status !== t.dataset.v) await A.setUnitStatus(id, t.dataset.v); return true;
      case "log-reading": {
        const u = S.equipment.get(id);
        sheet({ title: u.meter === "hours" ? "Update hour meter" : "Update odometer", submitLabel: "Save",
          body: `<label class="lbl">${u.meter === "hours" ? "Engine hours" : "Miles"} now<input class="in big" id="rdVal" name="reading" inputmode="decimal" required value="${u.reading ?? ""}"></label>
            ${u.reading != null ? `<span class="hint">Last: ${reading(u)} on ${fmtDate(u.readingAt)}</span>` : ""}`,
          onSubmit: async (fd) => {
            const n = Number(String(fd.get("reading")).replace(/[^\d.]/g, ""));
            if (u.reading != null && n < u.reading && !t.dataset.lowerOk) {
              t.dataset.lowerOk = "1";
              throw new Error(`That's lower than the last reading (${reading(u)}). Tap Save again if it's right.`);
            }
            await A.logReading(id, fd.get("reading"));
            delete t.dataset.lowerOk;
          } });
        return true;
      }
      case "unit-job": {
        const u = S.equipment.get(id);
        const shop = shopTeamId();
        if (!myTeams().includes(shop)) { toast("You need to be on the shop team to create shop jobs."); return true; }
        const f = sheet({ title: `New job · ${u.unit || "unit"}`, submitLabel: "Create job",
          body: jobForm({}, { teamId: shop, equipmentId: id }),
          onSubmit: async (fd) => { const nid = await A.createJob(readJobForm(fd)); setTimeout(() => (location.hash = `#/job/${nid}`), 0); } });
        wireJobForm(f);
        return true;
      }
      case "del-unit": confirmTap(t, "Tap again to delete", async () => {
        try { await A.deleteUnit(id); location.hash = "#/equipment"; toast("Unit deleted. Its past jobs keep the unit name."); } catch (x) { toast(errorText(x)); }
      }); return true;
    }
  } catch (x) { toast(errorText(x)); return true; }
  return false;
}

export function onEquipmentChange(t) {
  if (t.id !== "unitLoc") return false;
  view.loc = t.value; t.blur(); rerender(true);
  return true;
}

let searchTimer = null;
export function onEquipmentInput(t) {
  if (t.id !== "unitSearch") return false;
  view.q = t.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const pos = t.selectionStart;
    rerender(true);
    const el = document.getElementById("unitSearch");
    if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch {} }
  }, 250);
  return true;
}
