/* The Receipts tab: every receipt issued, cancelled ones included, so she
   can find one to reshare when a patient asks again, and hand the list to
   whoever does her accounts.

   Receipts are made from a bill (open it, tap Receipt); this tab is for
   finding and reviewing them, not issuing. Records still tags each bill
   that has one. */

import { $, all, esc, money, fmtDate, localInputValue, download, csvCell, toast, on } from "./util.js";
import { S } from "./state.js";
import { rangeOf, inPeriod, EYE_ON, EYE_OFF } from "./records.js";
import { activeReceipt, canReceipt, openReceipt } from "./receipt.js";
import { renderSheet } from "./sheet.js";

const period = { kind:"month", from:"", to:"" };
let query = "";

/* Same rule as Records: amounts hidden every time the tab is opened. */
let hideAmounts = true;
const MASK = "[RM ****]";
function show(v){ return hideAmounts ? MASK : money(v); }

/* One entry per receipt, newest first. A bill can hold several — a
   cancelled original and its replacement — and both are listed. */
export function allReceipts(){
  const out = [];
  S.bills.forEach((bill) => {
    (bill.receipts || []).forEach((rc) => out.push({ bill, rc }));
  });
  out.sort((x, y) => String(y.rc.issuedAt).localeCompare(String(x.rc.issuedAt)));
  return out;
}

function matches(e, q){
  if (!q) return true;
  const hay = [e.rc.no, e.rc.name, e.bill.no, e.bill.name].join(" ").toLowerCase();
  return hay.indexOf(q) !== -1;
}

export function shownReceipts(){
  const r = rangeOf(period);
  const q = query.trim().toLowerCase();
  return allReceipts().filter((e) => inPeriod(e.bill, r) && matches(e, q));
}

export function renderReceipts(){
  const r = rangeOf(period);
  const shown = shownReceipts();
  const live = shown.filter((e) => e.rc.status !== "cancelled");

  all("#panel-receipts .periods button").forEach((b) => b.classList.toggle("on", b.dataset.p === period.kind));
  $("rcpRangeBox").hidden = period.kind !== "custom";
  $("rcpPeriodNote").textContent = r.label + " · by visit date, the date printed on the receipt.";

  $("stRcpCount").textContent = String(live.length);
  $("stRcpCancel").textContent = String(shown.length - live.length);
  $("stRcpTotal").textContent = show(live.reduce((t, e) => t + e.bill.total, 0));
  paintEye();

  const list = $("rcpList");
  list.innerHTML = "";
  shown.forEach((e) => list.appendChild(row(e)));
  $("rcpEmpty").hidden = shown.length > 0;
  $("rcpEmpty").textContent = allReceipts().length
    ? (query.trim() ? "No receipts match." : "No receipts in this period.")
    : "No receipts issued yet. Open an issued bill and tap Receipt to make one.";
}

function row(e){
  const { bill, rc } = e;
  const gone = rc.status === "cancelled";
  const el = document.createElement("div");
  el.className = "rec rcprow" + (gone ? " void" : "");

  const main = document.createElement("button");
  main.className = "recmain";
  main.innerHTML =
      "<span class='rno'>" + esc(rc.no) + "</span>"
    + "<span class='rmid'><b>" + esc(rc.name || bill.name || "—") + "</b>"
    + "<i>Visit " + esc(fmtDate(bill.date)) + " · Bill " + esc(bill.no) + " · " + esc(rc.pay || "—")
    + (gone && rc.cancelReason ? " · " + esc(rc.cancelReason) : "") + "</i></span>"
    + (gone ? "<span class='vtag'>CANCELLED</span>" : "")
    + (!gone && rc.replaces ? "<span class='rctag'>Replacement</span>" : "")
    + "<span class='ramt'>" + show(bill.total) + "</span>";
  main.addEventListener("click", () => {
    /* The receipt screen shows the bill's current receipt and lists any
       cancelled ones. A voided bill has no receipt screen, so open the bill. */
    if (canReceipt(bill) || activeReceipt(bill)) openReceipt(bill);
    else renderSheet(bill, false);
  });
  el.appendChild(main);
  return el;
}

function paintEye(){
  const b = $("btnRcpEye");
  b.classList.toggle("off", hideAmounts);
  b.setAttribute("aria-pressed", String(!hideAmounts));
  b.setAttribute("aria-label", hideAmounts ? "Show amounts" : "Hide amounts");
  b.innerHTML = hideAmounts ? EYE_OFF : EYE_ON;
}

export function resetReceiptAmounts(){ hideAmounts = true; }

/* For her accountant, or an audit: the receipts in the chosen period,
   cancelled ones included and marked. The diagnosis is left out on purpose —
   a CSV leaves the tablet unencrypted, and the accounts don't need it. */
export function exportReceiptsCsv(){
  const shown = shownReceipts().slice().reverse();
  if (!shown.length){ toast("No receipts to export in this period."); return; }
  const day = (iso) => localInputValue(new Date(iso)).slice(0, 10);
  const rows = [["receipt_no","visit_date","issued_date","patient","bill_no",
                 "amount","payment_method","status","cancel_reason"]];
  shown.forEach(({ bill, rc }) => rows.push([
    rc.no, day(bill.date), day(rc.issuedAt), rc.name, bill.no,
    bill.total.toFixed(2), rc.pay,
    rc.status === "cancelled" ? "cancelled" : (rc.replaces ? "replacement" : "issued"),
    rc.cancelReason || ""
  ]));
  const csv = "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\n");
  download("qi-tcm-receipts-" + new Date().toISOString().slice(0, 10) + ".csv", csv, "text/csv;charset=utf-8");
  toast(shown.length + " receipts exported.");
}

export function initReceiptsTab(){
  $("btnRcpEye").addEventListener("click", () => { hideAmounts = !hideAmounts; renderReceipts(); });
  all("#panel-receipts .periods button").forEach((btn) => {
    btn.addEventListener("click", () => {
      period.kind = btn.dataset.p;
      if (period.kind === "custom" && !period.from){
        const now = new Date();
        period.from = localInputValue(new Date(now.getFullYear(), now.getMonth(), 1)).slice(0, 10);
        period.to = localInputValue(now).slice(0, 10);
        $("rcpFrom").value = period.from;
        $("rcpTo").value = period.to;
      }
      renderReceipts();
    });
  });
  $("rcpFrom").addEventListener("input", (e) => { period.from = e.target.value; renderReceipts(); });
  $("rcpTo").addEventListener("input", (e) => { period.to = e.target.value; renderReceipts(); });
  $("rcpSearch").addEventListener("input", (e) => { query = e.target.value; renderReceipts(); });
  $("btnRcpExport").addEventListener("click", exportReceiptsCsv);
}

on("bills-changed", () => {
  const p = $("panel-receipts");
  if (p && !p.hidden) renderReceipts();
});
