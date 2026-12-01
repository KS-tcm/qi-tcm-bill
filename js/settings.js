/* The Setup tab: practice details, bill numbering, price list, backup
   passphrase, and the danger zone. */

import { $, all, esc, toast, emit, on, APP_VERSION, fmtDate, uid } from "./util.js";
import { S, saveSettings, saveTreatments, saveQr, saveSign, currentSign } from "./state.js";
import { receiptNo } from "./receipt.js";
import { renderChips } from "./billing.js";
import * as store from "./store.js";

const SFIELDS = {
  sName:"name", sAddr:"addr", sPhone:"phone", sReg:"reg",
  sFoot:"foot", sPrefix:"prefix", sSeal:"seal",
  sDrName:"drName", sDrCert:"drCert", sDrCertExp:"drCertExp",
  sDrAddr:"drAddr", sDrEmail:"drEmail", sDrPhone:"drPhone"
};

/* Variable treatments are ordinary treatments (same category, same discount
   treatment) that carry a v flag — the flag is what splits them in Setup. */
const TX_GROUPS = [
  { box:"txConsult",  match:(t) => t.c === "consult" },
  { box:"txTreat",    match:(t) => t.c === "treat" && !t.v },
  { box:"txVariable", match:(t) => t.c === "treat" && !!t.v },
  { box:"txCombo",    match:(t) => t.c === "combo" },
  { box:"txPackage",  match:(t) => t.c === "package" }
];

export function renderTxEditor(){
  TX_GROUPS.forEach((g) => {
    const box = $(g.box);
    box.innerHTML = "";
    S.treatments.forEach((t, i) => {
      if (!g.match(t)) return;
      const row = document.createElement("div");
      row.className = "tx";

      const n = document.createElement("input");
      n.className = "n"; n.value = t.n; n.placeholder = "Name";
      n.addEventListener("input", () => { S.treatments[i].n = n.value; saveTreatments(); renderChips(); });

      const p = document.createElement("input");
      p.className = "p"; p.type = "number"; p.step = "0.01"; p.min = "0";
      p.inputMode = "decimal"; p.value = t.p;
      p.addEventListener("input", () => { S.treatments[i].p = parseFloat(p.value) || 0; saveTreatments(); renderChips(); });

      const del = document.createElement("button");
      del.textContent = "×";
      del.setAttribute("aria-label", "Remove " + t.n);
      del.addEventListener("click", () => {
        if (!confirm("Remove " + S.treatments[i].n + " from the list?")) return;
        S.treatments.splice(i, 1);
        saveTreatments(); renderTxEditor(); renderChips();
      });

      row.appendChild(n); row.appendChild(p); row.appendChild(del);

      if (t.c === "package"){
        const cr = document.createElement("input");
        cr.className = "p cr"; cr.type = "number"; cr.step = "1"; cr.min = "0";
        cr.inputMode = "decimal"; cr.value = t.cr == null ? "" : t.cr;
        cr.setAttribute("aria-label", "Credit granted");
        cr.addEventListener("input", () => { S.treatments[i].cr = parseFloat(cr.value) || 0; saveTreatments(); renderChips(); });

        const mo = document.createElement("input");
        mo.className = "p mo"; mo.type = "number"; mo.step = "1"; mo.min = "1";
        mo.inputMode = "numeric"; mo.value = t.mo == null ? 12 : t.mo;
        mo.setAttribute("aria-label", "Months valid");
        mo.addEventListener("input", () => { S.treatments[i].mo = parseInt(mo.value, 10) || 12; saveTreatments(); renderChips(); });

        const lab = document.createElement("span");
        lab.className = "pkglab";
        lab.textContent = "paid → credit → months";

        row.appendChild(cr); row.appendChild(mo); row.appendChild(lab);
      }

      if (t.c === "combo" || t.v){
        const d = document.createElement("input");
        d.className = "d"; d.value = t.d || "";
        d.placeholder = t.v ? "Note printed on the bill, e.g. RM15–20 per day" : "What's included";
        d.addEventListener("input", () => { S.treatments[i].d = d.value; saveTreatments(); renderChips(); });
        row.appendChild(d);
      }
      box.appendChild(row);
    });
  });
}

/* The counters move whenever a patient or a bill is created, so the Setup
   fields have to be refreshed rather than only filled once at launch —
   otherwise Setup shows the number from whenever the app was opened. */
export function refreshCounters(){
  const bill = $("sNext"), pat = $("sPatNext");
  if (bill && document.activeElement !== bill) bill.value = S.settings.next;
  if (pat && document.activeElement !== pat) pat.value = S.settings.patNext || 1;
  const rc = $("sRcptNext");
  if (rc && document.activeElement !== rc) rc.value = S.settings.rcptNext || 1;
  paintReceiptNotes();
}

function paintReceiptNotes(){
  const n = $("rcptNextNote");
  if (n) n.textContent = "The next receipt will be " + receiptNo(S.settings.rcptNext || 1) + ".";
  /* show what a blank field falls back to, so she can see it is covered */
  if ($("sDrAddr")) $("sDrAddr").placeholder = S.settings.addr || "";
  if ($("sDrPhone")) $("sDrPhone").placeholder = S.settings.phone || "";
}

export function fillSettings(){
  Object.keys(SFIELDS).forEach((id) => { $(id).value = S.settings[SFIELDS[id]] || ""; });
  $("sNext").value = S.settings.next;
  $("sPatNext").value = S.settings.patNext || 1;
  $("sRcptNext").value = S.settings.rcptNext || 1;
  paintReceiptNotes();
  paintSign();
  $("brandName").textContent = S.settings.name || "Clinic";
  $("sEncrypt").checked = !!S.settings.encrypt;
  $("sShowBillNo").checked = S.settings.showBillNo !== false;
  paintQr();
  paintPassNote();
  renderTxEditor();
}

function paintQr(){
  ["tng","duitnow"].forEach((key) => {
    const img = $("qrPrev-" + key);
    const note = $("qrNote-" + key);
    if (S.qr && S.qr[key]){
      img.src = S.qr[key];
      img.hidden = false;
      note.textContent = "Saved on this tablet.";
      $("qrClear-" + key).hidden = false;
    } else {
      img.hidden = true;
      note.textContent = "Nothing uploaded — the app will look for qr-" + key + ".png in the app folder.";
      $("qrClear-" + key).hidden = true;
    }
  });
}

/* Scaled down before saving: a QR only needs to be sharp enough to scan,
   and the full-size photo would otherwise ride along in every backup and
   every daily snapshot. */
function onQrFile(e, key){
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  if (!/^image\//.test(f.type)){ toast("That isn't an image."); return; }

  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const max = 512;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, w, h);
      x.drawImage(img, 0, 0, w, h);
      S.qr[key] = c.toDataURL("image/png");
      saveQr();
      paintQr();
      toast((key === "tng" ? "TnG" : "DuitNow") + " QR saved.");
    };
    img.onerror = () => toast("Couldn't read that image.");
    img.src = String(reader.result || "");
  };
  reader.readAsDataURL(f);
}

/* ---------- signature ----------
   Drawn once here and placed on every receipt. Ink is dark blue, which is
   what a signed paper receipt looks like. Saved trimmed to the ink, so it
   sits properly on the signature line whatever part of the box she used. */
const INK = "#1F3A8A";
let pad = { ctx:null, drawing:false, inked:false, minX:0, minY:0, maxX:0, maxY:0, last:null };

function paintSign(){
  const has = !!currentSign();
  $("signPrev").hidden = !has;
  if (has) $("signPrev").src = currentSign();
  $("signNote").textContent = has
    ? "Saved. It's placed on every receipt."
    : "No signature yet. Receipts can't be issued without one.";
  $("signDraw").textContent = has ? "Redraw" : "Draw signature";
  $("signClear").hidden = !has;
}

function startPad(){
  $("signShow").hidden = true;
  $("signEdit").hidden = false;
  const c = $("signPad");
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth || 600, h = c.clientHeight || 180;
  c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
  pad.ctx = c.getContext("2d");
  pad.inked = false; pad.drawing = false;
  pad.minX = Infinity; pad.minY = Infinity; pad.maxX = -Infinity; pad.maxY = -Infinity;
  if (!pad.ctx) return;
  pad.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  pad.ctx.clearRect(0, 0, w, h);
  pad.ctx.strokeStyle = INK; pad.ctx.lineWidth = 2.6;
  pad.ctx.lineCap = "round"; pad.ctx.lineJoin = "round";
}

function endPad(){
  $("signShow").hidden = false;
  $("signEdit").hidden = true;
  paintSign();
}

function padPoint(e){
  const r = $("signPad").getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function grow(p){
  pad.minX = Math.min(pad.minX, p.x); pad.minY = Math.min(pad.minY, p.y);
  pad.maxX = Math.max(pad.maxX, p.x); pad.maxY = Math.max(pad.maxY, p.y);
}

function initSignPad(){
  const c = $("signPad");
  c.addEventListener("pointerdown", (e) => {
    if (!pad.ctx) return;
    e.preventDefault();
    if (c.setPointerCapture) { try { c.setPointerCapture(e.pointerId); } catch (err) {} }
    pad.drawing = true;
    const p = padPoint(e);
    pad.last = p; grow(p);
    pad.ctx.beginPath(); pad.ctx.arc(p.x, p.y, 1.3, 0, Math.PI * 2);
    pad.ctx.fillStyle = INK; pad.ctx.fill();
    pad.inked = true;
  });
  c.addEventListener("pointermove", (e) => {
    if (!pad.drawing || !pad.ctx) return;
    e.preventDefault();
    const p = padPoint(e);
    const mid = { x:(pad.last.x + p.x) / 2, y:(pad.last.y + p.y) / 2 };
    pad.ctx.beginPath();
    pad.ctx.moveTo(pad.last.x, pad.last.y);
    pad.ctx.quadraticCurveTo(pad.last.x, pad.last.y, mid.x, mid.y);
    pad.ctx.lineTo(p.x, p.y);
    pad.ctx.stroke();
    pad.last = p; grow(p);
  });
  ["pointerup","pointercancel","pointerleave"].forEach((t) =>
    c.addEventListener(t, () => { pad.drawing = false; }));

  $("signDraw").addEventListener("click", startPad);
  $("signRedo").addEventListener("click", startPad);
  $("signCancel").addEventListener("click", endPad);
  $("signSave").addEventListener("click", () => {
    if (!pad.ctx || !pad.inked){ toast("Sign inside the box first."); return; }
    const dpr = window.devicePixelRatio || 1;
    const m = 6;
    const sx = Math.max(0, (pad.minX - m) * dpr), sy = Math.max(0, (pad.minY - m) * dpr);
    const sw = Math.min(c.width - sx, (pad.maxX - pad.minX + m * 2) * dpr);
    const sh = Math.min(c.height - sy, (pad.maxY - pad.minY + m * 2) * dpr);
    /* kept small: it rides along in every backup and daily snapshot */
    const scale = Math.min(1, 600 / sw, 200 / sh);
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(sw * scale));
    out.height = Math.max(1, Math.round(sh * scale));
    out.getContext("2d").drawImage(c, sx, sy, sw, sh, 0, 0, out.width, out.height);
    const id = uid();
    S.sign.all[id] = out.toDataURL("image/png");
    S.sign.cur = id;
    saveSign();
    endPad();
    toast("Signature saved.");
  });
  $("signClear").addEventListener("click", () => {
    if (!currentSign()) return;
    if (!confirm("Remove your saved signature?\n\nReceipts already issued keep the signature they were issued with. New ones can't be issued until you draw it again.")) return;
    /* only the pointer goes: issued receipts still need the image */
    S.sign.cur = "";
    saveSign();
    paintSign();
    toast("Signature removed.");
  });
}

function paintPassNote(){
  const n = $("passNote");
  if (S.settings.passphrase){
    n.textContent = "A passphrase is set. A lost passphrase cannot be recovered and your backups will be unreadable — write it down somewhere other than this tablet.";
  } else {
    n.textContent = "No passphrase set yet. Backups stay unencrypted until you set one.";
  }
}

export function initSettings(){
  Object.keys(SFIELDS).forEach((id) => {
    $(id).addEventListener("input", (e) => {
      S.settings[SFIELDS[id]] = e.target.value;
      saveSettings();
      if (id === "sName") $("brandName").textContent = S.settings.name || "Clinic";
      if (id === "sAddr" || id === "sPhone") paintReceiptNotes();
    });
  });

  $("sRcptNext").addEventListener("input", (e) => {
    S.settings.rcptNext = Math.max(1, parseInt(e.target.value, 10) || 1);
    saveSettings();
    paintReceiptNotes();
  });
  initSignPad();

  $("sNext").addEventListener("input", (e) => {
    S.settings.next = Math.max(1, parseInt(e.target.value, 10) || 1);
    saveSettings();
  });
  $("sPatNext").addEventListener("input", (e) => {
    S.settings.patNext = Math.max(1, parseInt(e.target.value, 10) || 1);
    saveSettings();
  });

  $("sShowBillNo").addEventListener("change", (e) => {
    S.settings.showBillNo = e.target.checked;
    saveSettings();
  });

  ["tng","duitnow"].forEach((key) => {
    $("qrPick-" + key).addEventListener("click", () => $("qrFile-" + key).click());
    $("qrFile-" + key).addEventListener("change", (e) => onQrFile(e, key));
    $("qrClear-" + key).addEventListener("click", () => {
      if (!S.qr[key]) return;
      if (!confirm("Remove the saved " + (key === "tng" ? "TnG" : "DuitNow") + " QR?")) return;
      delete S.qr[key];
      saveQr();
      paintQr();
      toast("QR removed.");
    });
  });

  $("sEncrypt").addEventListener("change", (e) => {
    S.settings.encrypt = e.target.checked;
    saveSettings();
    if (S.settings.encrypt && !S.settings.passphrase) toast("Set a passphrase below.");
  });

  $("btnPass").addEventListener("click", () => {
    const a = prompt("New backup passphrase:", "");
    if (a === null) return;
    if (a.length < 6){ toast("Use at least 6 characters."); return; }
    const b = prompt("Type it once more:", "");
    if (b === null) return;
    if (a !== b){ toast("Those didn't match."); return; }
    S.settings.passphrase = a;
    saveSettings();
    paintPassNote();
    toast("Passphrase set.");
  });

  all("[data-add]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const kind = btn.dataset.add;
      S.treatments.push(
        kind === "variable" ? { c:"treat", v:1, n:"", p:0, d:"" }
      : kind === "package"  ? { c:"package", n:"", p:0, cr:0, mo:12 }
      : { c:kind, n:"", p:0 });
      saveTreatments();
      renderTxEditor();
      const box = $({ consult:"txConsult", treat:"txTreat", variable:"txVariable", combo:"txCombo", package:"txPackage" }[kind]);
      const ins = box.querySelectorAll("input.n");
      if (ins.length) ins[ins.length - 1].focus();
    });
  });

  $("btnWipe").addEventListener("click", async () => {
    if (!confirm("Erase every issued bill?\n\nPatients, the price list and your settings are NOT touched. Save a backup first if you might need the bills.")) return;
    if (!confirm("This cannot be undone. Erase all bills?")) return;
    S.bills = [];
    await store.replaceAll("bills", []);
    emit("bills-changed");
    toast("All bills erased.");
  });

  $("btnSnapshots").addEventListener("click", showSnapshots);

  $("verNote").textContent = "App version " + APP_VERSION + ". Mention this if something looks wrong.";
}

async function showSnapshots(){
  const snaps = await store.listSnapshots();
  if (!snaps.length){ toast("No local snapshots yet."); return; }
  const lines = snaps.map((s, i) =>
    (i + 1) + ". " + fmtDate(s.at) + " — " + ((s.dump.bills || []).length) + " bills, "
    + ((s.dump.patients || []).length) + " patients"
  ).join("\n");
  const pick = prompt("Local snapshots (kept automatically, one a day):\n\n" + lines
    + "\n\nType a number to restore it, or Cancel.", "");
  if (pick === null) return;
  const n = parseInt(pick, 10);
  if (!n || n < 1 || n > snaps.length){ toast("No snapshot with that number."); return; }
  const chosen = snaps[n - 1];
  if (!confirm("Restore the snapshot from " + fmtDate(chosen.at) + "?\n\nEverything currently on this tablet is replaced.")) return;
  emit("restore-dump", chosen.dump);
}

on("restored", fillSettings);
on("patients-changed", refreshCounters);
on("bills-changed", refreshCounters);
