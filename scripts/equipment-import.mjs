// Bulk add or update vehicles and equipment. Run by .github/workflows/equipment-import.yml.
//
// Env:
//   GOOGLE_APPLICATION_CREDENTIALS  Firebase service account key (set by the workflow)
//   MODE=list    print the units already in the app (unit #, name, VIN, plate)
//   MODE=import  add the units in DATA; a unit whose number already exists is updated, not duplicated
//   DATA         base64 of gzipped JSON: [{ matchUnit?, unit, type, name, year, make, model, vin, plate, meter, reading, usedBy, location, notes }]
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const notice = (m) => console.log(`::notice::${String(m).replace(/%/g, "%25").replace(/\n/g, "%0A")}`);
const fail = (m) => { console.log(`::error::${String(m).replace(/\n/g, "%0A")}`); process.exit(1); };

const key = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8"));
initializeApp({ credential: cert(key), projectId: key.project_id });
const db = getFirestore();

const teams = (await db.collection("teams").get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const shop = teams.find((t) => t.id === "shop") || teams.find((t) => /shop|mechanic/i.test(t.name || ""));
const existing = (await db.collection("equipment").get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const norm = (s) => String(s || "").trim().toUpperCase().replace(/\s+/g, "");

const mode = process.env.MODE || "list";
if (mode === "list") {
  const lines = existing.map((u) => [u.unit, u.name, u.vin, u.plate, u.status].join(" | "));
  notice(`Teams: ${teams.map((t) => `${t.id}=${t.name}`).join(", ")}\nShop team: ${shop ? shop.id : "NOT FOUND"}\n${existing.length} units in the app:\n${lines.join("\n") || "(none)"}`);
  process.exit(0);
}

if (mode === "checklist") {
  // DATA: { name, items: [lines], shopKind? } or a list of them — saved as a checklist for the shop team (same name = updated).
  let cs;
  try { cs = JSON.parse(gunzipSync(Buffer.from(process.env.DATA || "", "base64")).toString("utf8")); } catch (e) { fail(`Couldn't read the data: ${e.message}`); }
  for (const c of [].concat(cs)) {
  if (!c.name || !Array.isArray(c.items) || !c.items.length) fail("Checklist needs a name and items.");
  const found = (await db.collection("checklists").where("name", "==", c.name).get()).docs[0];
  const ref = found ? found.ref : db.collection("checklists").doc();
  await ref.set({ name: c.name, teamId: c.teamId ?? (shop ? shop.id : ""), propertyId: "", shopKind: c.shopKind || "", items: c.items, updatedAt: FieldValue.serverTimestamp() });
  notice(`${found ? "Updated" : "Added"} checklist "${c.name}" (${c.items.filter((l) => !l.startsWith("#")).length} items) for team ${c.teamId ?? (shop ? shop.id : "any")}${c.shopKind ? `, automatic for ${c.shopKind}` : ""}.`);
  }
  process.exit(0);
}
if (mode !== "import") fail(`Unknown MODE ${mode}`);
if (!shop) fail("No shop team found. Create the Mechanic shop team in the app first.");
let rows;
try { rows = JSON.parse(gunzipSync(Buffer.from(process.env.DATA || "", "base64")).toString("utf8")); }
catch (e) { fail(`Couldn't read the data: ${e.message}`); }
if (!Array.isArray(rows) || !rows.length) fail("No units in the data.");

const byUnit = new Map(existing.map((u) => [norm(u.unit), u]));
const now = Date.now();
let added = 0, updated = 0;
const writes = [];
for (const r of rows) {
  if (!r.unit) continue;
  const fields = {
    unit: String(r.unit), type: r.type || "Other", name: r.name || "", year: r.year ? String(r.year) : "",
    make: r.make || "", model: r.model || "", vin: r.vin || "", plate: r.plate || "",
    meter: r.meter || "miles", usedBy: r.usedBy || "", location: r.location || "", notes: r.notes || "",
    updatedAt: FieldValue.serverTimestamp(),
  };
  // matchUnit lets a row rename an existing unit (e.g. "328" becomes "328/431").
  const hit = byUnit.get(norm(r.matchUnit || r.unit));
  if (hit) {
    // Keep status and readings people already logged; fill in everything else.
    if (r.reading != null && hit.reading == null) Object.assign(fields, { reading: r.reading, readingAt: now, readingByName: "Imported" });
    writes.push({ ref: db.doc(`equipment/${hit.id}`), data: fields, merge: true });
    updated++;
  } else {
    writes.push({ ref: db.collection("equipment").doc(), data: {
      ...fields, teamId: shop.id, status: "running",
      reading: r.reading ?? null, readingAt: r.reading != null ? now : null, readingByName: r.reading != null ? "Imported" : "",
      createdAt: FieldValue.serverTimestamp(), createdBy: "import",
    } });
    added++;
  }
}
for (let i = 0; i < writes.length; i += 400) {
  const batch = db.batch();
  writes.slice(i, i + 400).forEach((w) => (w.merge ? batch.set(w.ref, w.data, { merge: true }) : batch.set(w.ref, w.data)));
  await batch.commit();
}
notice(`Imported ${rows.length} units: ${added} added, ${updated} updated (matched by unit number). Shop team: ${shop.id}.`);
