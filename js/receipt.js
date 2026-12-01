/* Official receipts, for patients claiming from insurance.

   A receipt is not a bill. A bill is what the visit cost; a receipt is her
   signed statement, as a registered practitioner, that it was paid. So:

   - It is made from an issued bill, only when asked for. Most visits never
     need one, and that is why receipts have their own running number — a
     receipt sequence with gaps in it would look like receipts went missing.
   - Once issued it is fixed. The practitioner details, patient name,
     diagnosis and payment wording are copied onto it at that moment, so a
     reprint next year reads exactly as the original did, even after her
     certificate is renewed.
   - It is never deleted or edited. A mistake is cancelled, with a reason,
     and a replacement issued under the same number; the original stays on
     record, stamped CANCELLED. Voiding the bill cancels its receipt.
   - It goes out as an A4 PDF, because that is what insurers' claim portals
     take and what prints cleanly.

   The page is drawn once, on a canvas, and that one drawing is both the
   preview she sees and the image inside the PDF. A second renderer for the
   preview would drift from the PDF sooner or later; this cannot. */

import { $, esc, money, fmtDate, toast, emit, PAY_METHODS } from "./util.js";
import { S, saveSettings, saveBill, currentSign } from "./state.js";
import { isVoid, settledByCredit } from "./money.js";
import * as packages from "./packages.js";

export const TCM_LINE = "Registered Traditional & Complementary Medicine (T&CM) Practitioner";

/* ---------- the record ---------- */

export function receiptNo(seq, at){
  return "TCM-R" + new Date(at || Date.now()).getFullYear() + "-" + String(seq).padStart(4, "0");
}

export function activeReceipt(bill){
  if (!bill || !bill.receipts) return null;
  const live = bill.receipts.filter((r) => r.status !== "cancelled");
  return live.length ? live[live.length - 1] : null;
}

export function cancelledReceipts(bill){
  return ((bill && bill.receipts) || []).filter((r) => r.status === "cancelled");
}

/* Her details as they stand in Setup. The receipt's own address and phone
   fall back to the practice ones, so she does not have to type them twice. */
export function practitioner(){
  const st = S.settings;
  return {
    name:  String(st.drName || "").trim(),
    cert:  String(st.drCert || "").trim(),
    exp:   st.drCertExp || "",
    addr:  String(st.drAddr || st.addr || "").trim(),
    email: String(st.drEmail || "").trim(),
    phone: String(st.drPhone || st.phone || "").trim()
  };
}

/* What has to exist before a receipt can be issued at all. An official
   receipt without her name, certificate or signature is not one. */
export function missingSetup(){
  const h = practitioner();
  const out = [];
  if (!h.name) out.push("your name");
  if (!h.cert) out.push("your practising certificate number");
  if (!currentSign()) out.push("your signature");
  return out;
}

export function canReceipt(bill){
  return !!bill && !!bill.no && !bill.combined && !isVoid(bill) && S.bills.indexOf(bill) !== -1;
}

/* A receipt states how it was paid, so there has to be an answer. A bill
   fully covered by package credit already has one. */
export function needsPayMethod(bill){
  return !settledByCredit(bill) && !bill.pay;
}

function billDue(bill){
  return typeof bill.balanceDue === "number" ? bill.balanceDue : bill.total;
}

/* The payment wording, in terms an insurer can follow. For package credit
   it names the package, when it was bought and what was paid for it: the
   credit is worth more than was paid for it, and the receipt should show
   that plainly rather than leave the claim to imply cash changed hands. */
export function paymentWording(bill){
  const credit = bill.creditApplied || 0;
  const detail = [];
  if (credit > 0){
    const byPkg = {};
    packages.redemptionsForBill(bill.id).forEach((r) => {
      byPkg[r.packageId] = (byPkg[r.packageId] || 0) + r.amount;
    });
    Object.keys(byPkg).forEach((id) => {
      const p = packages.findPackage(id);
      if (!p) return;
      detail.push(money(byPkg[id]) + " from prepaid package " + p.no);
    });
    const due = billDue(bill);
    if (due > 0 && bill.pay) detail.push(money(due) + " by " + receiptMethod(bill.pay));
  }
  return { label: receiptPayLabel(bill), detail };
}

/* On a receipt the insurer only needs to know cash, QR or package — which
   e-wallet the QR belonged to is her business, not theirs. */
export function receiptMethod(pay){
  if (pay === "TnG" || pay === "DuitNow") return "QR Payment";
  return pay || "";
}

export function receiptPayLabel(bill){
  const credit = bill.creditApplied || 0;
  if (credit <= 0) return receiptMethod(bill.pay);
  if (billDue(bill) <= 0) return "Package Credit";
  return bill.pay ? "Package Credit + " + receiptMethod(bill.pay) : "Package Credit";
}

/* Patients come back with the same complaint, so the last diagnosis she
   wrote for this patient is the likeliest starting point. */
export function lastDiagnosis(bill){
  if (!bill || !bill.patientId) return "";
  let best = null;
  S.bills.forEach((b) => {
    if (b === bill || b.patientId !== bill.patientId) return;
    const r = activeReceipt(b);
    if (r && r.dx && (!best || String(r.issuedAt) > String(best.issuedAt))) best = r;
  });
  return best ? best.dx : "";
}

/* The name on the patient record is the one on their IC; the bill may
   carry whatever she typed in a hurry. Insurers match on the IC name. */
export function defaultName(bill){
  const p = S.patients.filter((x) => x.id === bill.patientId)[0];
  return (p && p.name) || bill.name || "";
}

/* The receipt as it would be issued now — used for the preview. */
/* A replacement keeps the number of the receipt it replaces: to the
   patient and their insurer it is the same receipt, corrected. The
   original stays on the bill, stamped CANCELLED, so the two can still be
   told apart. */
export function replacedReceipt(bill){
  return cancelledReceipts(bill)[0] || null;
}

export function draftReceipt(bill, name, dx){
  const pay = paymentWording(bill);
  const prior = replacedReceipt(bill);
  return {
    no: prior ? prior.no : receiptNo(S.settings.rcptNext || 1),
    replaces: !!prior,
    issuedAt: new Date().toISOString(),
    name: String(name || "").trim(),
    dx: String(dx || "").trim(),
    pay: pay.label,
    payDetail: pay.detail,
    hdr: practitioner(),
    signId: S.sign.cur,
    status: ""
  };
}

export async function issueReceipt(bill, name, dx){
  if (!canReceipt(bill)) throw new Error("This bill can't have a receipt.");
  const have = activeReceipt(bill);
  if (have) return have;
  const miss = missingSetup();
  if (miss.length) throw new Error("Missing " + miss.join(", "));
  if (needsPayMethod(bill)) throw new Error("No payment method");

  const rc = draftReceipt(bill, name, dx);
  bill.receipts = (bill.receipts || []).concat([rc]);

  /* The counter is saved before the bill. If something fails between the
     two, the worst outcome is a skipped number; the other order could hand
     the same number to two receipts. A replacement uses no new number. */
  if (!rc.replaces){
    S.settings.rcptNext = Number(S.settings.rcptNext || 1) + 1;
    await saveSettings();
  }
  await saveBill(bill);
  emit("bills-changed");
  return rc;
}

export async function cancelReceipt(bill, reason){
  const rc = activeReceipt(bill);
  if (!rc) return null;
  rc.status = "cancelled";
  rc.cancelledAt = new Date().toISOString();
  rc.cancelReason = String(reason || "").trim();
  await saveBill(bill);
  emit("bills-changed");
  return rc;
}

/* ---------- the page ---------- */

/* A4 in points, drawn at 200 dpi: sharp enough to print and for an
   insurer's scanner to read, small enough to send over WhatsApp. */
const PW = 595.28, PH = 841.89, M = 56, DPI = 200;
const SANS = 'Roboto, "Noto Sans", system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
const INK = "#111111", SOFT = "#555555", RULE = "#BBBBBB";

const signImgs = {};
function signatureFor(rc){
  const src = (rc.signId && S.sign.all[rc.signId]) || "";
  if (!src) return null;
  if (!signImgs[rc.signId]){
    const img = new Image();
    img.src = src;
    signImgs[rc.signId] = img;
  }
  return signImgs[rc.signId];
}

/* The logo without its lettering — the clinic isn't registered as a
   business, so the receipt carries her name, not "Qi TCM". */
const MARK = new Image();
MARK.src = "./logo-mark.png";
async function markReady(){
  try { if (MARK.decode) await MARK.decode(); } catch (e) { return null; }
  return MARK.complete && MARK.naturalWidth ? MARK : null;
}

async function signatureReady(rc){
  const img = signatureFor(rc);
  if (!img) return null;
  try { if (img.decode) await img.decode(); } catch (e) { return null; }
  return img.complete && img.naturalWidth ? img : null;
}

function wrapLines(x, text, maxW){
  const out = [];
  String(text || "").split(/\n/).forEach((para) => {
    const words = para.trim().split(/\s+/).filter(Boolean);
    let cur = "";
    words.forEach((w) => {
      const t = cur ? cur + " " + w : w;
      if (!cur || x.measureText(t).width <= maxW) cur = t;
      else { out.push(cur); cur = w; }
    });
    if (cur) out.push(cur);
  });
  return out;
}

/* Shrink a font until a single line fits — a long name stays one line. */
function fitFont(x, text, weight, size, min, maxW){
  let s = size;
  x.font = weight + " " + s + "px " + SANS;
  while (s > min && x.measureText(text).width > maxW){
    s -= 0.5;
    x.font = weight + " " + s + "px " + SANS;
  }
  return s;
}

function spaced(x, text, ax, y, gap, align){
  const chars = text.split("");
  const w = chars.reduce((t, ch) => t + x.measureText(ch).width, 0) + gap * (chars.length - 1);
  let at = align === "right" ? ax - w : ax - w / 2;
  x.textAlign = "left";
  chars.forEach((ch) => { x.fillText(ch, at, y); at += x.measureText(ch).width + gap; });
}

function rule(x, y, from, to, colour, width){
  x.strokeStyle = colour; x.lineWidth = width;
  x.beginPath(); x.moveTo(from, y); x.lineTo(to, y); x.stroke();
}

export async function drawReceipt(bill, rc, preview){
  const s = DPI / 72;
  const c = document.createElement("canvas");
  c.width = Math.round(PW * s);
  c.height = Math.round(PH * s);
  const x = c.getContext("2d");
  if (!x) return c;
  const sig = await signatureReady(rc);
  const mark = await markReady();

  x.scale(s, s);
  x.fillStyle = "#FFFFFF"; x.fillRect(0, 0, PW, PH);
  x.textBaseline = "alphabetic";

  const h = rc.hdr || practitioner();
  const R = PW - M, cx = PW / 2, inner = R - M;
  let y = M + 6;

  /* letterhead: her details on the left, the logo mark on the right */
  const LOGO_W = 70;
  const textW = inner - LOGO_W - 20;
  const headTop = y;
  let logoBottom = headTop;
  if (mark){
    const lh = LOGO_W * mark.naturalHeight / mark.naturalWidth;
    x.drawImage(mark, R - LOGO_W, headTop, LOGO_W, lh);
    logoBottom = headTop + lh;
  }

  x.fillStyle = INK; x.textAlign = "left";
  const nameSize = fitFont(x, h.name, "700", 21, 14, textW);
  y += nameSize;
  x.fillText(h.name, M, y);
  y += 17;
  fitFont(x, TCM_LINE, "500", 10.5, 8, textW);
  x.fillText(TCM_LINE, M, y);

  x.fillStyle = SOFT;
  x.font = "9.5px " + SANS;
  const cert = "Practising Certificate No.: " + h.cert
    + (h.exp ? "      Expiry Date: " + fmtDate(h.exp + "T00:00:00") : "");
  y += 15; x.fillText(cert, M, y);
  wrapLines(x, h.addr, textW).forEach((l) => { y += 13; x.fillText(l, M, y); });
  const contact = [h.email ? "Email: " + h.email : "", h.phone ? "Tel: " + h.phone : ""]
    .filter(Boolean).join("      ");
  if (contact){ y += 13; x.fillText(contact, M, y); }

  y = Math.max(y, logoBottom) + 12;
  rule(x, y, M, R, INK, 1.2);

  /* the title, right-aligned and only a little larger than the details */
  y += 28;
  x.fillStyle = INK; x.font = "700 13px " + SANS;
  spaced(x, "OFFICIAL RECEIPT", R, y, 1.5, "right");

  /* details */
  y += 24;
  const LX = M, VX = M + 92;
  const detail = (label, value) => {
    x.textAlign = "left";
    x.fillStyle = SOFT; x.font = "10px " + SANS;
    x.fillText(label, LX, y);
    x.fillStyle = INK;
    fitFont(x, value, "600", 11, 8, R - VX);
    x.fillText(value, VX, y);
    y += 18;
  };
  detail("Receipt No.", rc.no);
  detail("Date", fmtDate(bill.date));
  detail("Patient Name", rc.name || "—");

  /* items */
  y += 10;
  const C_NO = M + 8, C_DESC = M + 34, C_QTY = R - 104, C_AMT = R - 8;
  x.fillStyle = "#EFEFEF"; x.fillRect(M, y, inner, 22);
  y += 14.5;
  x.fillStyle = SOFT; x.font = "700 8.5px " + SANS;
  x.textAlign = "left";
  x.fillText("NO.", C_NO, y); x.fillText("DESCRIPTION", C_DESC, y);
  x.textAlign = "right";
  x.fillText("QTY", C_QTY, y); x.fillText("AMOUNT (RM)", C_AMT, y);
  y += 7.5;

  bill.items.forEach((i, n) => {
    const descW = C_QTY - 40 - C_DESC;
    x.font = "10.5px " + SANS;
    const lines = wrapLines(x, i.n, descW);
    /* a combo's contents tell an insurer what the treatment actually was */
    x.font = "8.5px " + SANS;
    const sub = i.c === "combo" && i.d ? wrapLines(x, i.d, descW) : [];
    y += 16;
    x.fillStyle = INK; x.font = "10.5px " + SANS;
    x.textAlign = "left";
    x.fillText(String(n + 1), C_NO, y);
    lines.forEach((l, k) => x.fillText(l, C_DESC, y + k * 13));
    x.textAlign = "right";
    x.fillText(String(i.q), C_QTY, y);
    x.fillText((i.p * i.q).toFixed(2), C_AMT, y);
    y += (lines.length - 1) * 13;
    if (sub.length){
      x.textAlign = "left"; x.fillStyle = SOFT; x.font = "8.5px " + SANS;
      sub.forEach((l) => { y += 11.5; x.fillText(l, C_DESC, y); });
    }
    y += 8;
    rule(x, y, M, R, "#DDDDDD", 0.6);
  });

  /* totals */
  const TL = R - 210;
  const line = (label, value, bold, colour) => {
    x.fillStyle = colour || INK;
    x.font = (bold ? "700 " : "") + (bold ? "12px " : "10px ") + SANS;
    x.textAlign = "left"; x.fillText(label, TL, y);
    x.textAlign = "right"; x.fillText(value, C_AMT, y);
  };
  const adj = bill.roundAdj || 0;
  if (bill.discAmt > 0 || adj > 0){
    y += 17; line("Subtotal", money(bill.sub), false, SOFT);
    if (bill.discAmt > 0){
      y += 15;
      line("Discount" + (bill.disc && bill.disc.m === "pct" ? " (" + bill.disc.v + "%)" : ""),
           "−" + money(bill.discAmt), false, SOFT);
    }
    if (adj > 0){ y += 15; line("Rounding", "−" + money(adj), false, SOFT); }
  }
  y += 10;
  rule(x, y, TL, R, INK, 1);
  y += 17;
  line("TOTAL", money(bill.total), true);
  y += 8;
  rule(x, y, TL, R, INK, 1);

  /* payment and diagnosis */
  y += 30;
  const block = (label, value, detailLines) => {
    x.textAlign = "left";
    x.fillStyle = SOFT; x.font = "10px " + SANS;
    x.fillText(label, LX, y);
    x.fillStyle = INK; x.font = "600 11px " + SANS;
    const vs = wrapLines(x, value || "—", R - VX);
    vs.forEach((l, k) => x.fillText(l, VX, y + k * 14));
    y += (vs.length - 1) * 14;
    (detailLines || []).forEach((d) => {
      x.fillStyle = SOFT; x.font = "9px " + SANS;
      wrapLines(x, d, R - VX).forEach((l) => { y += 12.5; x.fillText(l, VX, y); });
    });
    y += 22;
  };
  block("Payment Method", rc.pay, rc.payDetail);
  if (rc.dx) block("Diagnosis", rc.dx);   /* optional: left off when blank */

  /* signature, bottom right */
  const SW = 190, SX = R - SW;
  const sigTop = Math.max(y + 14, PH - M - 140);
  const lineY = sigTop + 66;
  if (sig){
    const scale = Math.min(SW / sig.naturalWidth, 60 / sig.naturalHeight);
    const w = sig.naturalWidth * scale, hh = sig.naturalHeight * scale;
    x.drawImage(sig, SX + (SW - w) / 2, lineY - 4 - hh, w, hh);
  }
  rule(x, lineY, SX, R, INK, 0.8);
  x.textAlign = "center"; x.fillStyle = INK;
  fitFont(x, h.name, "600", 10, 7.5, SW);
  x.fillText(h.name, SX + SW / 2, lineY + 14);
  x.fillStyle = SOFT; x.font = "8.5px " + SANS;
  x.fillText("Practising Certificate No.: " + h.cert, SX + SW / 2, lineY + 27);

  /* The issue date is kept in the app (rc.issuedAt) but not printed: the
     date on the receipt is the visit, which is the date of payment. */

  if (preview || rc.status === "cancelled"){
    const word = rc.status === "cancelled" ? "CANCELLED" : "PREVIEW";
    x.save();
    x.translate(cx, PH / 2);
    x.rotate(-30 * Math.PI / 180);
    x.textAlign = "center";
    x.fillStyle = rc.status === "cancelled" ? "rgba(168,50,45,0.20)" : "rgba(0,0,0,0.08)";
    x.font = "700 88px " + SANS;
    x.fillText(word, 0, 30);
    x.restore();
    if (rc.status === "cancelled"){
      x.textAlign = "center"; x.fillStyle = "#A8322D"; x.font = "700 9.5px " + SANS;
      x.fillText("Cancelled " + fmtDate(rc.cancelledAt)
        + (rc.cancelReason ? " — " + rc.cancelReason : ""), cx, M / 2 + 4);
    }
  }
  return c;
}

/* ---------- the PDF ----------
   One page, one JPEG filling it. Written by hand rather than with a
   library: it is about forty lines, needs nothing downloaded, and works
   offline like the rest of the app. */
export function buildPdfBytes(jpeg, pxW, pxH, title){
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let len = 0;
  const push = (d) => {
    const b = typeof d === "string" ? enc.encode(d) : d;
    parts.push(b); len += b.length;
  };
  const open = (n) => { offsets[n] = len; push(n + " 0 obj\n"); };
  const safe = String(title || "Receipt").replace(/[^\x20-\x7E]/g, "").replace(/([\\()])/g, "\\$1");
  const content = "q\n" + PW + " 0 0 " + PH + " 0 0 cm\n/Im0 Do\nQ\n";

  push("%PDF-1.4\n%âãÏÓ\n");
  open(1); push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  open(2); push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  open(3); push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + PW + " " + PH + "]"
              + " /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n");
  open(4); push("<< /Type /XObject /Subtype /Image /Width " + pxW + " /Height " + pxH
              + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode"
              + " /Length " + jpeg.length + " >>\nstream\n");
  push(jpeg);
  push("\nendstream\nendobj\n");
  open(5); push("<< /Length " + content.length + " >>\nstream\n" + content + "endstream\nendobj\n");
  open(6); push("<< /Title (" + safe + ") /Producer (Qi TCM) >>\nendobj\n");

  const xref = len;
  let table = "xref\n0 7\n0000000000 65535 f \n";
  for (let n = 1; n <= 6; n++) table += String(offsets[n]).padStart(10, "0") + " 00000 n \n";
  push(table + "trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");

  const out = new Uint8Array(len);
  let at = 0;
  parts.forEach((p) => { out.set(p, at); at += p.length; });
  return out;
}

function canvasJpeg(c){
  return new Promise((resolve, reject) => {
    c.toBlob((b) => {
      if (!b){ reject(new Error("no image")); return; }
      b.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
    }, "image/jpeg", 0.92);
  });
}

export async function receiptPdf(bill, rc){
  const c = await drawReceipt(bill, rc, false);
  const jpeg = await canvasJpeg(c);
  return new Blob([buildPdfBytes(jpeg, c.width, c.height, "Receipt " + rc.no)], { type:"application/pdf" });
}

export function pdfName(rc){
  const who = String(rc.name || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return "Receipt-" + rc.no + (who ? "-" + who : "") + ".pdf";
}

/* ---------- the screen ---------- */

let current = null;      /* the bill this screen is about */
let previewTimer = 0;
let previewSeq = 0;

export function openReceipt(bill){
  if (!canReceipt(bill) && !activeReceipt(bill)) return;
  current = bill;
  const have = activeReceipt(bill);
  $("rcName").value = have ? have.name : defaultName(bill);
  const last = have ? "" : lastDiagnosis(bill);
  $("rcDx").value = have ? have.dx : last;
  $("rcDxNote").textContent = last ? "Filled in from this patient's last receipt — change it if today was different." : "";
  $("rcWrap").hidden = false;
  paint();
}

export function closeReceipt(){
  $("rcWrap").hidden = true;
  current = null;
}

function paint(){
  const bill = current;
  if (!bill) return;
  const have = activeReceipt(bill);
  const miss = missingSetup();
  const blocked = !have && miss.length > 0;

  $("rcTitle").textContent = have ? "Receipt " + have.no : "Receipt for bill " + bill.no;
  $("rcStatus").textContent = have
    ? "Issued " + fmtDate(have.issuedAt) + ". It can't be changed — cancel it and issue a new one if something is wrong."
    : replacedReceipt(bill)
      ? "This replaces cancelled receipt " + replacedReceipt(bill).no + " and keeps its number. Once issued, it can't be edited."
      : "Check the details, then issue. Once issued, the receipt can't be edited.";

  $("rcSetupMiss").hidden = !blocked;
  if (blocked) $("rcMissText").textContent = "Before the first receipt, add " + listWords(miss) + " in Setup.";

  $("rcFields").hidden = blocked;
  $("rcName").disabled = !!have;
  $("rcDx").disabled = !!have;
  if (have) $("rcDxNote").textContent = "";

  const askPay = !have && needsPayMethod(bill);
  $("rcPayField").hidden = !askPay;
  paintPays();

  const warn = [];
  const h = practitioner();
  if (!have && h.exp && String(h.exp) < localDay(bill.date)){
    warn.push("Your practising certificate expiry in Setup (" + fmtDate(h.exp + "T00:00:00") + ") is before this visit. Update it in Setup if it has been renewed.");
  }
  $("rcWarn").hidden = !warn.length;
  $("rcWarn").textContent = warn.join(" ");

  const gone = cancelledReceipts(bill);
  $("rcHistory").innerHTML = gone.map((r) =>
    "Cancelled " + esc(r.no) + " on " + fmtDate(r.cancelledAt) + (r.cancelReason ? " — " + esc(r.cancelReason) : "")
  ).join("<br>");

  $("rcIssue").hidden = !!have || blocked;
  $("rcIssue").disabled = !readyToIssue();
  $("rcShare").hidden = !have;
  $("rcCancel").hidden = !have;
  const shown = 1 + (have ? 2 : (blocked ? 0 : 1));
  $("rcBar").classList.toggle("three", shown === 3);

  $("rcPreviewBox").hidden = blocked;
  if (!blocked) schedulePreview(0);
}

function listWords(a){
  if (a.length < 2) return a.join("");
  return a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
}

function localDay(iso){
  const d = new Date(iso);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function readyToIssue(){
  const bill = current;
  return !!bill && !activeReceipt(bill) && !missingSetup().length && !needsPayMethod(bill)
    && !!$("rcName").value.trim();
}

function paintPays(){
  const box = $("rcPays");
  box.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("on", !!current && b.dataset.pay === current.pay);
  });
}

function schedulePreview(ms){
  clearTimeout(previewTimer);
  previewTimer = setTimeout(renderPreview, ms);
}

async function renderPreview(){
  const bill = current;
  if (!bill) return;
  const seq = ++previewSeq;
  const have = activeReceipt(bill);
  const rc = have || draftReceipt(bill, $("rcName").value, $("rcDx").value);
  const c = await drawReceipt(bill, rc, !have);
  if (seq !== previewSeq || !c.getContext("2d")) return;
  $("rcImg").src = c.toDataURL("image/jpeg", 0.85);
}

async function share(){
  const bill = current;
  const rc = bill && activeReceipt(bill);
  if (!rc) return;
  let blob;
  try { blob = await receiptPdf(bill, rc); }
  catch (e) { toast("Couldn't create the PDF."); return; }
  const fname = pdfName(rc);
  const file = new File([blob], fname, { type:"application/pdf" });
  if (navigator.canShare && navigator.canShare({ files:[file] })){
    navigator.share({ files:[file], title:"Receipt " + rc.no }).catch(() => {});
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = fname; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast("Saved to your downloads.");
  }
}

export function initReceipt(){
  const box = $("rcPays");
  PAY_METHODS.forEach((m) => {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.pay = m; b.textContent = m;
    b.addEventListener("click", async () => {
      if (!current || activeReceipt(current)) return;
      current.pay = m;
      await saveBill(current);
      emit("bills-changed");
      paint();
    });
    box.appendChild(b);
  });

  ["rcName", "rcDx"].forEach((id) => {
    $(id).addEventListener("input", () => {
      $("rcIssue").disabled = !readyToIssue();
      schedulePreview(250);
    });
  });

  $("rcIssue").addEventListener("click", async () => {
    if (!readyToIssue()) return;
    try {
      const rc = await issueReceipt(current, $("rcName").value, $("rcDx").value);
      toast("Receipt " + rc.no + " issued.");
    } catch (e) {
      toast("Couldn't issue the receipt.");
    }
    paint();
  });

  $("rcCancel").addEventListener("click", async () => {
    const rc = current && activeReceipt(current);
    if (!rc) return;
    if (!confirm("Cancel receipt " + rc.no + "?\n\nIt stays on record, marked cancelled. You can then issue a replacement, which keeps the same number. If the patient has already sent this one to their insurer, let them know.")) return;
    const why = prompt("Reason (optional) — e.g. wrong name, wrong diagnosis:", "");
    if (why === null) return;
    await cancelReceipt(current, why);
    $("rcName").disabled = false; $("rcDx").disabled = false;
    toast("Receipt " + rc.no + " cancelled.");
    paint();
  });

  $("rcShare").addEventListener("click", share);
  $("rcClose").addEventListener("click", closeReceipt);
  $("rcGoSetup").addEventListener("click", () => {
    closeReceipt();
    emit("go-tab", "settings");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("rcWrap").hidden){ e.stopImmediatePropagation(); closeReceipt(); }
  });
}
