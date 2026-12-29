import * as pdfjsLib from './vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;

export const MM_TO_PT = 72 / 25.4;
export const PT_TO_MM = 25.4 / 72;

// Standard DeFacto A4 PriceStickerApparel 45x75mm grid coordinates (PDF bottom-up points)
const STANDARD_COL_LEFTS = [0, 198.45, 396.9];
const STANDARD_ROW_BOTTOMS_A4 = [544.5816, 212.8886];

const PRICE_OR_NOISE_RE = /(TL|₺|€|\$|USD|EUR|GBP|PSF|FİYAT|FIYAT|KDV|^\d+[.,]\d{2}$|^FSC|^MIX|^Paper$|^USA$|^UK$|^EU$)/i;
const PRODUCT_CODE_RE = /^(?=.*\d)[A-Z0-9]{4,12}\/[A-Z0-9]{2,8}$/;

function snapIfClose(val, targets, tolerance) {
  let best = val;
  let bestDist = tolerance + 1;
  for (const t of targets) {
    const d = Math.abs(val - t);
    if (d <= tolerance && d < bestDist) {
      best = t;
      bestDist = d;
    }
  }
  return best;
}

/**
 * Normalize raw pdf.js text items into clean { str, x, y, w, h } in PDF bottom-up user space.
 */
function extractItems(textContent) {
  const items = [];
  for (const it of textContent.items) {
    if (!it.str) continue;
    const str = it.str.replace(/\s+/g, ' ').trim();
    if (!str) continue;
    const tx = it.transform;
    const h = Math.hypot(tx[2], tx[3]) || Math.abs(it.height) || 0;
    const w = Math.abs(it.width || 0);
    items.push({
      str,
      x: tx[4],
      y: tx[5],
      w,
      h,
    });
  }
  return items;
}

/**
 * Merge adjacent items on the same horizontal baseline (used to reliably match
 * "Baskı Adet / Printing Quantity 36" even if pdf.js splits the number into a separate span).
 */
function mergeLines(items) {
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(b.y - a.y) > 3.2) return b.y - a.y;
    return a.x - b.x;
  });

  const lines = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (
      last &&
      Math.abs(last.y - it.y) <= 3.2 &&
      it.x - (last.x + last.w) <= 30 &&
      it.x >= last.x - 4
    ) {
      last.str = `${last.str} ${it.str}`.replace(/\s+/g, ' ').trim();
      last.w = Math.max(last.w, it.x + it.w - last.x);
      last.h = Math.max(last.h, it.h);
    } else {
      lines.push({ ...it });
    }
  }
  return lines;
}

/**
 * Extract size, productCode, and category from text items strictly inside a label rectangle.
 */
function extractLabelMetadata(itemsInBox, box) {
  const labelW = box.right - box.left;
  const labelH = box.top - box.bottom;

  const localItems = itemsInBox.map((it) => ({
    ...it,
    relX: it.x - box.left,
    relY: it.y - box.bottom,
  }));

  // 1. Primary size detection: large font (>= 8.5pt) in left half, upper-middle band
  const sizeCandidates = localItems
    .filter(
      (it) =>
        it.h >= 8.5 &&
        it.relX >= -2 &&
        it.relX <= labelW * 0.48 &&
        it.relY >= labelH * 0.48 &&
        it.relY <= labelH * 0.86 &&
        !PRICE_OR_NOISE_RE.test(it.str) &&
        it.str.length <= 16
    )
    .sort((a, b) => b.h - a.h || a.relX - b.relX);

  let size = sizeCandidates.length > 0 ? sizeCandidates[0].str : '';

  // 2. Fallback: look directly beneath "USA" label
  if (!size) {
    const usa = localItems.find((it) => it.str.toUpperCase() === 'USA');
    if (usa) {
      const belowUsa = localItems
        .filter(
          (it) =>
            it !== usa &&
            Math.abs(it.relX - usa.relX) <= 18 &&
            usa.relY - it.relY >= 2 &&
            usa.relY - it.relY <= 15 &&
            !PRICE_OR_NOISE_RE.test(it.str)
        )
        .sort((a, b) => Math.abs(a.relX - usa.relX) - Math.abs(b.relX - usa.relX));
      if (belowUsa.length > 0) {
        size = belowUsa[0].str;
      }
    }
  }

  // 3. Secondary fallback: any largest non-price short token inside the middle band
  if (!size) {
    const anyBig = localItems
      .filter(
        (it) =>
          it.h >= 7.5 &&
          it.relY >= labelH * 0.35 &&
          it.relY <= labelH * 0.88 &&
          !PRICE_OR_NOISE_RE.test(it.str) &&
          it.str.length <= 14
      )
      .sort((a, b) => b.h - a.h);
    if (anyBig.length > 0) {
      size = anyBig[0].str;
    }
  }

  // Product code (e.g., I0987AX/GR93, J8151AX/RD92)
  const codeItem = localItems.find((it) => PRODUCT_CODE_RE.test(it.str));
  const productCode = codeItem ? codeItem.str : '';

  // Category (top-left text, e.g., Woman/Casual)
  const catItem = localItems
    .filter(
      (it) =>
        it.relY >= labelH * 0.84 &&
        it.relX <= labelW * 0.65 &&
        !PRICE_OR_NOISE_RE.test(it.str) &&
        it.str.length >= 3
    )
    .sort((a, b) => b.relY - a.relY)[0];
  const category = catItem ? catItem.str : '';

  return { size, productCode, category };
}

/**
 * Detect label dimensions (mm) from DeFacto footer text, defaulting to 45x75mm.
 */
function detectLabelSizeMm(allText) {
  const trMatch = allText.match(/Genişlik:\s*(\d+(?:[.,]\d+)?)\s*mm\s*;\s*Uzunluk:\s*(\d+(?:[.,]\d+)?)\s*mm/i);
  if (trMatch) {
    return {
      widthMm: parseFloat(trMatch[1].replace(',', '.')),
      heightMm: parseFloat(trMatch[2].replace(',', '.')),
    };
  }
  const enMatch = allText.match(/Width:\s*(\d+(?:[.,]\d+)?)\s*mm\s*;\s*Length:\s*(\d+(?:[.,]\d+)?)\s*mm/i);
  if (enMatch) {
    return {
      widthMm: parseFloat(enMatch[1].replace(',', '.')),
      heightMm: parseFloat(enMatch[2].replace(',', '.')),
    };
  }
  return { widthMm: 45, heightMm: 75 };
}

/**
 * Render a cropped region of a pdf.js page onto a PNG data URL.
 */
function sliceCanvasToDataUrl(fullCanvas, vp, box, scale) {
  const xPx = Math.max(0, Math.round(box.left * scale));
  const yPx = Math.max(0, Math.round((vp.height - box.top) * scale));
  const wPx = Math.max(1, Math.round((box.right - box.left) * scale));
  const hPx = Math.max(1, Math.round((box.top - box.bottom) * scale));

  const out = document.createElement('canvas');
  out.width = wPx;
  out.height = hPx;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, wPx, hPx);
  ctx.drawImage(fullCanvas, xPx, yPx, wPx, hPx, 0, 0, wPx, hPx);
  return out.toDataURL('image/png');
}

/**
 * Analyze any DeFacto PriceSticker PDF (either raw A4 report sheet OR already-cropped 45x75mm pages).
 * Returns structured metadata + crisp thumbnails for every unique detected size.
 */
export async function analyzePdf(fileBytes, fileName = 'etiket.pdf') {
  const rawBytes = fileBytes instanceof Uint8Array ? fileBytes : new Uint8Array(fileBytes);
  const loadingTask = pdfjsLib.getDocument({
    data: rawBytes.slice(),
    isEvalSupported: false,
  });
  const pdfDoc = await loadingTask.promise;
  const numPages = pdfDoc.numPages;

  const firstPage = await pdfDoc.getPage(1);
  const firstVp = firstPage.getViewport({ scale: 1 });
  const firstTc = await firstPage.getTextContent();
  const firstItems = extractItems(firstTc);
  const firstFullText = firstItems.map((i) => i.str).join(' ');

  const isSheetMode =
    (firstVp.width > 350 && firstVp.height > 450) ||
    /FİYAT ETİKET RAPORU|Printing Quantity|Baskı Adet|Label Sizes/i.test(firstFullText);

  if (isSheetMode) {
    return await analyzeSheetMode(pdfDoc, rawBytes, fileName, firstFullText);
  }
  return await analyzeCroppedMode(pdfDoc, rawBytes, fileName, firstVp);
}

async function analyzeSheetMode(pdfDoc, rawBytes, fileName, firstFullText) {
  const { widthMm, heightMm } = detectLabelSizeMm(firstFullText);
  const labelW = widthMm * MM_TO_PT;
  const labelH = heightMm * MM_TO_PT;
  const labels = [];
  let globalIdx = 0;

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items = extractItems(tc);
    const lines = mergeLines(items);

    const isStandard45x75A4 =
      Math.abs(widthMm - 45) < 1 &&
      Math.abs(heightMm - 75) < 1 &&
      Math.abs(vp.height - 841.89) < 8;

    // Anchor 1: "Baskı Adet / Printing Quantity <N>" lines
    const qtyAnchors = [];
    for (const ln of lines) {
      const m = ln.str.match(/(?:Bask[ıi]\s*Adet|Printing\s*Quantity)[^\d]*(\d+)?/i);
      if (m && !/do not print/i.test(ln.str)) {
        const reportQty = m[1] ? parseInt(m[1], 10) : 0;
        let left = Math.max(0, ln.x - 5.5);
        let bottom = ln.y + 31.2;

        if (isStandard45x75A4) {
          left = snapIfClose(left, STANDARD_COL_LEFTS, 12);
          bottom = snapIfClose(bottom, STANDARD_ROW_BOTTOMS_A4, 15);
        }

        const right = Math.min(vp.width, left + labelW);
        const top = Math.min(vp.height, bottom + labelH);
        qtyAnchors.push({ left, bottom, right, top, reportQty });
      }
    }

    // Anchor 2 Fallback: "USA" text anchor if no "Baskı Adet" lines exist
    let boxes = qtyAnchors;
    if (boxes.length === 0) {
      const usaItems = items.filter((it) => it.str.toUpperCase() === 'USA');
      boxes = usaItems.map((u) => {
        let left = Math.max(0, u.x - 46.0);
        let bottom = Math.max(0, u.y - 159.4);
        if (isStandard45x75A4) {
          left = snapIfClose(left, STANDARD_COL_LEFTS, 14);
          bottom = snapIfClose(bottom, STANDARD_ROW_BOTTOMS_A4, 18);
        }
        return {
          left,
          bottom,
          right: Math.min(vp.width, left + labelW),
          top: Math.min(vp.height, bottom + labelH),
          reportQty: 0,
        };
      });
    }

    // Deduplicate overlapping boxes on the same page
    const deduped = [];
    for (const b of boxes) {
      const exists = deduped.some(
        (d) => Math.abs(d.left - b.left) < 25 && Math.abs(d.bottom - b.bottom) < 25
      );
      if (!exists) deduped.push(b);
    }

    // Sort in natural DeFacto column-first order: Col 0 (top->bottom), Col 1 (top->bottom), Col 2...
    deduped.sort((a, b) => {
      const colA = Math.round(a.left / 90);
      const colB = Math.round(b.left / 90);
      if (colA !== colB) return colA - colB;
      return b.bottom - a.bottom;
    });

    if (deduped.length === 0) continue;

    // Render full A4 page once at high resolution and slice crisp label thumbnails
    const renderScale = 2.4;
    const renderVp = page.getViewport({ scale: renderScale });
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = Math.round(renderVp.width);
    fullCanvas.height = Math.round(renderVp.height);
    const ctx = fullCanvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);
    await page.render({ canvasContext: ctx, viewport: renderVp }).promise;

    for (const box of deduped) {
      globalIdx++;
      const itemsInBox = items.filter(
        (it) =>
          it.x >= box.left - 3 &&
          it.x <= box.right + 3 &&
          it.y >= box.bottom - 3 &&
          it.y <= box.top + 3
      );
      const meta = extractLabelMetadata(itemsInBox, box);
      const thumbUrl = sliceCanvasToDataUrl(fullCanvas, vp, box, renderScale);

      labels.push({
        id: `lbl_${globalIdx}`,
        size: meta.size || `Beden ${globalIdx}`,
        productCode: meta.productCode,
        category: meta.category,
        pageIndex: pageNum - 1, // 0-based for pdf-lib
        cropBox: {
          left: box.left,
          bottom: box.bottom,
          right: box.right,
          top: box.top,
        },
        reportQty: box.reportQty,
        sourceCount: 1,
        quantity: 0,
        thumbUrl,
      });
    }
  }

  return {
    mode: 'sheet',
    modeLabel: 'DeFacto A4 Rapor',
    fileName,
    sourcePages: pdfDoc.numPages,
    widthMm,
    heightMm,
    labels,
    rawBytes,
  };
}

async function analyzeCroppedMode(pdfDoc, rawBytes, fileName, firstVp) {
  const widthMm = Math.round(firstVp.width * PT_TO_MM * 10) / 10;
  const heightMm = Math.round(firstVp.height * PT_TO_MM * 10) / 10;

  const grouped = new Map();
  const orderedKeys = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const allItems = extractItems(tc);

    // Crucial: filter strictly to visible MediaBox so hidden off-page XObject text is ignored
    const visibleItems = allItems.filter(
      (it) =>
        it.x >= -2 &&
        it.x <= vp.width + 2 &&
        it.y >= -2 &&
        it.y <= vp.height + 2
    );

    const box = { left: 0, bottom: 0, right: vp.width, top: vp.height };
    const meta = extractLabelMetadata(visibleItems, box);
    const sizeLabel = meta.size || `Sayfa ${pageNum}`;
    const groupKey = `${meta.productCode}||${sizeLabel}`;

    if (grouped.has(groupKey)) {
      grouped.get(groupKey).sourceCount += 1;
    } else {
      orderedKeys.push(groupKey);
      grouped.set(groupKey, {
        id: `lbl_${orderedKeys.length}`,
        size: sizeLabel,
        productCode: meta.productCode,
        category: meta.category,
        pageIndex: pageNum - 1,
        cropBox: null, // Full page is already exact label size
        reportQty: 0,
        sourceCount: 1,
        quantity: 0,
        thumbUrl: '',
      });
    }
  }

  // Render crisp thumbnail ONLY once per unique size (fast even for 500-page PDFs!)
  const labels = [];
  for (const key of orderedKeys) {
    const entry = grouped.get(key);
    entry.reportQty = entry.sourceCount;
    entry.quantity = 0;

    const page = await pdfDoc.getPage(entry.pageIndex + 1);
    const renderScale = 2.6;
    const renderVp = page.getViewport({ scale: renderScale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(renderVp.width);
    canvas.height = Math.round(renderVp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
    entry.thumbUrl = canvas.toDataURL('image/png');

    labels.push(entry);
  }

  return {
    mode: 'cropped',
    modeLabel: `${Math.round(widthMm)}×${Math.round(heightMm)} mm Etiket PDF`,
    fileName,
    sourcePages: pdfDoc.numPages,
    widthMm,
    heightMm,
    labels,
    rawBytes,
  };
}

/**
 * Build a lossless vector multi-page label PDF where each unique size is embedded once
 * as a shared Form XObject and repeated exact `quantity` times.
 */
export async function buildOutputPdf(analysis, options = {}) {
  const { PDFDocument } = window.PDFLib;
  const widthMm = options.widthMm ?? analysis.widthMm;
  const heightMm = options.heightMm ?? analysis.heightMm;
  const offsetXmm = options.offsetXmm ?? 0;
  const offsetYmm = options.offsetYmm ?? 0;

  const pageW = widthMm * MM_TO_PT;
  const pageH = heightMm * MM_TO_PT;
  const dxPt = offsetXmm * MM_TO_PT;
  const dyPt = offsetYmm * MM_TO_PT;

  const activeLabels = analysis.labels.filter((l) => (parseInt(l.quantity, 10) || 0) > 0);
  if (activeLabels.length === 0) {
    throw new Error('En az bir beden için 1 veya daha fazla adet girmelisiniz.');
  }

  const srcDoc = await PDFDocument.load(analysis.rawBytes.slice());
  const outDoc = await PDFDocument.create();
  outDoc.setTitle('DeFacto Fiyat Etiketleri');
  outDoc.setCreator('DeFacto Etiket Stüdyosu — coded Eyüp Bayuk');
  outDoc.setProducer('DeFacto Etiket Stüdyosu');

  const pageRanges = [];
  let cursorPage = 1;

  for (const lbl of activeLabels) {
    const qty = Math.max(0, Math.min(50000, parseInt(lbl.quantity, 10) || 0));
    if (qty <= 0) continue;

    const srcPage = srcDoc.getPage(lbl.pageIndex);
    let embedded;
    if (lbl.cropBox) {
      const box = {
        left: Math.max(0, lbl.cropBox.left + dxPt),
        bottom: Math.max(0, lbl.cropBox.bottom + dyPt),
        right: lbl.cropBox.left + dxPt + pageW,
        top: lbl.cropBox.bottom + dyPt + pageH,
      };
      embedded = await outDoc.embedPage(srcPage, box);
    } else {
      embedded = await outDoc.embedPage(srcPage);
    }

    const startPage = cursorPage;
    for (let i = 0; i < qty; i++) {
      const pg = outDoc.addPage([pageW, pageH]);
      pg.drawPage(embedded, {
        x: lbl.cropBox ? 0 : dxPt,
        y: lbl.cropBox ? 0 : dyPt,
        width: pageW,
        height: pageH,
      });
    }
    const endPage = cursorPage + qty - 1;
    cursorPage = endPage + 1;

    pageRanges.push({
      id: lbl.id,
      size: lbl.size,
      productCode: lbl.productCode,
      count: qty,
      startPage,
      endPage,
    });
  }

  const pdfBytes = await outDoc.save({ useObjectStreams: false });
  return {
    pdfBytes,
    totalPages: cursorPage - 1,
    pageRanges,
    widthMm,
    heightMm,
  };
}

/**
 * Build a lightweight 1-page-per-size vector PDF for instant Step 3 preview (<50ms even for 10,000 labels).
 */
export async function buildSamplePreviewPdf(analysis, options = {}) {
  const { PDFDocument } = window.PDFLib;
  const widthMm = options.widthMm ?? analysis.widthMm;
  const heightMm = options.heightMm ?? analysis.heightMm;
  const offsetXmm = options.offsetXmm ?? 0;
  const offsetYmm = options.offsetYmm ?? 0;

  const pageW = widthMm * MM_TO_PT;
  const pageH = heightMm * MM_TO_PT;
  const dxPt = offsetXmm * MM_TO_PT;
  const dyPt = offsetYmm * MM_TO_PT;

  const activeLabels = analysis.labels.filter((l) => (parseInt(l.quantity, 10) || 0) > 0);
  if (activeLabels.length === 0) {
    throw new Error('En az bir beden için 1 veya daha fazla adet girmelisiniz.');
  }

  const srcDoc = await PDFDocument.load(analysis.rawBytes.slice());
  const outDoc = await PDFDocument.create();

  const pageRanges = [];
  let cursorPage = 1;

  for (let idx = 0; idx < activeLabels.length; idx++) {
    const lbl = activeLabels[idx];
    const qty = Math.max(0, Math.min(50000, parseInt(lbl.quantity, 10) || 0));
    if (qty <= 0) continue;

    const srcPage = srcDoc.getPage(lbl.pageIndex);
    let embedded;
    if (lbl.cropBox) {
      const box = {
        left: Math.max(0, lbl.cropBox.left + dxPt),
        bottom: Math.max(0, lbl.cropBox.bottom + dyPt),
        right: lbl.cropBox.left + dxPt + pageW,
        top: lbl.cropBox.bottom + dyPt + pageH,
      };
      embedded = await outDoc.embedPage(srcPage, box);
    } else {
      embedded = await outDoc.embedPage(srcPage);
    }

    const pg = outDoc.addPage([pageW, pageH]);
    pg.drawPage(embedded, {
      x: lbl.cropBox ? 0 : dxPt,
      y: lbl.cropBox ? 0 : dyPt,
      width: pageW,
      height: pageH,
    });

    const startPage = cursorPage;
    const endPage = cursorPage + qty - 1;
    cursorPage = endPage + 1;

    pageRanges.push({
      id: lbl.id,
      samplePageIndex: pageRanges.length + 1, // 1-based page in lightweight sample PDF
      size: lbl.size,
      productCode: lbl.productCode,
      count: qty,
      startPage,
      endPage,
    });
  }

  const samplePdfBytes = await outDoc.save({ useObjectStreams: false });
  return {
    samplePdfBytes,
    totalPages: cursorPage - 1,
    pageRanges,
    widthMm,
    heightMm,
    options: { widthMm, heightMm, offsetXmm, offsetYmm },
  };
}

/**
 * Render each unique page in the lightweight sample PDF to a razor-sharp PNG at exact printer DPI
 * for instant native Windows direct printing (1 image per unique size, zero lag even at 5,000+ copies).
 */
export async function renderDirectPrintJobs(previewDoc, pageRanges, targetDpi = 300, overrideCopies = null) {
  const clampedDpi = Math.max(203, Math.min(300, Math.round(targetDpi || 300)));
  const scale = clampedDpi / 72;
  const jobs = [];

  for (const r of pageRanges) {
    const copies = overrideCopies != null ? overrideCopies : r.count;
    if (copies <= 0) continue;

    const page = await previewDoc.getPage(r.samplePageIndex);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;

    jobs.push({
      size: r.size,
      productCode: r.productCode || '',
      copies,
      pngDataUrl: canvas.toDataURL('image/png'),
    });
  }

  return jobs;
}

/**
 * Load a generated output PDF into pdf.js for live page-by-page preview rendering.
 */
export async function loadPreviewDocument(pdfBytes) {
  const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  return await pdfjsLib.getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
  }).promise;
}
