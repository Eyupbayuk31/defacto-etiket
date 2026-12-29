import { analyzePdf, buildOutputPdf, loadPreviewDocument } from './pdf-engine.js';

const state = {
  step: 1,
  desktopMode: false,
  analysis: null,
  activeColorFilter: 'ALL',
  output: null,
  outputBlobUrl: null,
  previewDoc: null,
  previewPage: 1,
  renderTask: null,
};

const els = {
  navStep1: document.getElementById('navStep1'),
  navStep2: document.getElementById('navStep2'),
  navStep3: document.getElementById('navStep3'),
  btnNewPdf: document.getElementById('btnNewPdf'),
  toast: document.getElementById('toast'),
  dragOverlay: document.getElementById('dragOverlay'),

  step1: document.getElementById('step1'),
  step2: document.getElementById('step2'),
  step3: document.getElementById('step3'),

  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('fileInput'),
  btnPickFile: document.getElementById('btnPickFile'),
  parseLoading: document.getElementById('parseLoading'),
  parseLoadingSub: document.getElementById('parseLoadingSub'),

  metaModeBadge: document.getElementById('metaModeBadge'),
  metaDimsBadge: document.getElementById('metaDimsBadge'),
  metaCodeBadge: document.getElementById('metaCodeBadge'),
  metaFileName: document.getElementById('metaFileName'),
  colorTabsBar: document.getElementById('colorTabsBar'),
  bulkQtyInput: document.getElementById('bulkQtyInput'),
  btnApplyAll: document.getElementById('btnApplyAll'),
  btnUseReportQty: document.getElementById('btnUseReportQty'),
  btnZeroAll: document.getElementById('btnZeroAll'),
  btnToggleAdvanced: document.getElementById('btnToggleAdvanced'),
  advancedPanel: document.getElementById('advancedPanel'),
  optWidthMm: document.getElementById('optWidthMm'),
  optHeightMm: document.getElementById('optHeightMm'),
  optOffsetX: document.getElementById('optOffsetX'),
  optOffsetY: document.getElementById('optOffsetY'),
  btnResetDims: document.getElementById('btnResetDims'),

  sizesGrid: document.getElementById('sizesGrid'),
  totalLabelsCount: document.getElementById('totalLabelsCount'),
  activeSizesCount: document.getElementById('activeSizesCount'),
  breakdownChips: document.getElementById('breakdownChips'),
  btnBackToStep1: document.getElementById('btnBackToStep1'),
  btnGoPreview: document.getElementById('btnGoPreview'),

  previewSubtitle: document.getElementById('previewSubtitle'),
  previewSizeBadge: document.getElementById('previewSizeBadge'),
  rulerWidthLabel: document.getElementById('rulerWidthLabel'),
  rulerHeightLabel: document.getElementById('rulerHeightLabel'),
  previewCanvas: document.getElementById('previewCanvas'),
  previewSpinner: document.getElementById('previewSpinner'),
  btnPrevPage: document.getElementById('btnPrevPage'),
  btnNextPage: document.getElementById('btnNextPage'),
  pageJumpInput: document.getElementById('pageJumpInput'),
  previewTotalPages: document.getElementById('previewTotalPages'),
  rangeJumpPills: document.getElementById('rangeJumpPills'),

  outputFileSize: document.getElementById('outputFileSize'),
  statTotalLabels: document.getElementById('statTotalLabels'),
  statLabelSize: document.getElementById('statLabelSize'),
  summaryTableBody: document.getElementById('summaryTableBody'),
  btnPrintNow: document.getElementById('btnPrintNow'),
  btnDownloadPdf: document.getElementById('btnDownloadPdf'),
  btnOpenSystemPdf: document.getElementById('btnOpenSystemPdf'),
  btnEditQuantities: document.getElementById('btnEditQuantities'),

  zoomModal: document.getElementById('zoomModal'),
  zoomBackdrop: document.getElementById('zoomBackdrop'),
  zoomSizeBadge: document.getElementById('zoomSizeBadge'),
  zoomTitle: document.getElementById('zoomTitle'),
  zoomImage: document.getElementById('zoomImage'),
  btnCloseZoom: document.getElementById('btnCloseZoom'),

  printFrame: document.getElementById('printFrame'),
};

let toastTimer = null;
function showToast(msg, type = 'info') {
  clearTimeout(toastTimer);
  els.toast.textContent = msg;
  els.toast.className = `toast ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 3400);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatNumber(n) {
  return new Intl.NumberFormat('tr-TR').format(n);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shortColorCode(productCode) {
  if (!productCode) return '';
  const parts = productCode.split('/');
  return parts.length > 1 ? parts[1] : productCode;
}

function getUniqueCodes() {
  if (!state.analysis) return [];
  return [...new Set(state.analysis.labels.map((l) => l.productCode).filter(Boolean))];
}

function getVisibleLabels() {
  if (!state.analysis) return [];
  if (state.activeColorFilter === 'ALL') return state.analysis.labels;
  return state.analysis.labels.filter((l) => l.productCode === state.activeColorFilter);
}

function setStep(step) {
  state.step = step;
  els.step1.classList.toggle('active', step === 1);
  els.step2.classList.toggle('active', step === 2);
  els.step3.classList.toggle('active', step === 3);

  const hasAnalysis = Boolean(state.analysis);
  const hasOutput = Boolean(state.output);

  els.navStep1.className = `step-item ${step === 1 ? 'active' : 'completed'}`;
  els.navStep2.disabled = !hasAnalysis;
  els.navStep2.className = `step-item ${step === 2 ? 'active' : step > 2 ? 'completed' : ''}`;
  els.navStep3.disabled = !hasOutput;
  els.navStep3.className = `step-item ${step === 3 ? 'active' : ''}`;

  els.btnNewPdf.classList.toggle('hidden', step === 1);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetAll() {
  if (state.outputBlobUrl) {
    URL.revokeObjectURL(state.outputBlobUrl);
    state.outputBlobUrl = null;
  }
  state.analysis = null;
  state.activeColorFilter = 'ALL';
  state.output = null;
  state.previewDoc = null;
  state.previewPage = 1;
  els.fileInput.value = '';
  els.bulkQtyInput.value = '';
  setStep(1);
}

async function handleUploadedFile(file) {
  if (!file) return;
  const lower = file.name.toLowerCase();
  const isZip = lower.endsWith('.zip') || file.type.includes('zip');
  const isPdf = lower.endsWith('.pdf') || file.type === 'application/pdf';

  if (!isZip && !isPdf) {
    showToast('Lütfen PDF veya DeFacto portal ZIP dosyası seçin.', 'error');
    return;
  }

  els.dropzone.classList.add('hidden');
  els.parseLoading.classList.remove('hidden');
  els.parseLoadingSub.textContent = isZip
    ? `"${file.name}" ZIP içinden fiyat etiketi çıkarılıyor...`
    : `"${file.name}" analiz ediliyor...`;

  try {
    let pdfBytes;
    let displayFileName = file.name;

    if (isZip) {
      const resp = await fetch('/api/extract-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      });
      if (!resp.ok) {
        const msg = (await resp.text()).trim();
        throw new Error(msg || 'ZIP içinden PDF çıkarılamadı.');
      }
      const extractedName = resp.headers.get('X-PDF-Filename');
      if (extractedName) {
        displayFileName = `${file.name} → ${extractedName}`;
      }
      pdfBytes = new Uint8Array(await resp.arrayBuffer());
    } else {
      pdfBytes = new Uint8Array(await file.arrayBuffer());
    }

    const analysis = await analyzePdf(pdfBytes, displayFileName);
    if (!analysis.labels || analysis.labels.length === 0) {
      throw new Error('Bu dosya içinde etiket bedeni tespit edilemedi.');
    }

    state.analysis = analysis;
    state.activeColorFilter = 'ALL';
    state.output = null;
    if (state.outputBlobUrl) {
      URL.revokeObjectURL(state.outputBlobUrl);
      state.outputBlobUrl = null;
    }

    els.optWidthMm.value = analysis.widthMm;
    els.optHeightMm.value = analysis.heightMm;
    els.optOffsetX.value = 0;
    els.optOffsetY.value = 0;

    renderStep2();
    setStep(2);

    const codes = getUniqueCodes();
    const colorNote = codes.length > 1 ? ` (${codes.length} renk)` : '';
    showToast(`${analysis.labels.length} etiket bedeni okundu${colorNote}.`, 'success');

    const firstInput = els.sizesGrid.querySelector('.qty-input');
    if (firstInput) {
      setTimeout(() => {
        firstInput.focus();
        firstInput.select();
      }, 60);
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Dosya okunurken bir hata oluştu.', 'error');
  } finally {
    els.parseLoading.classList.add('hidden');
    els.dropzone.classList.remove('hidden');
  }
}

function renderColorTabs() {
  const codes = getUniqueCodes();
  if (codes.length <= 1) {
    els.colorTabsBar.classList.add('hidden');
    els.colorTabsBar.innerHTML = '';
    return;
  }

  els.colorTabsBar.classList.remove('hidden');
  els.colorTabsBar.innerHTML = '';

  const allTotal = state.analysis.labels.reduce((s, l) => s + (l.quantity || 0), 0);
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `color-tab ${state.activeColorFilter === 'ALL' ? 'active' : ''}`;
  allBtn.innerHTML = `<span>Tümü</span><span class="tab-count">${formatNumber(allTotal)}</span>`;
  allBtn.addEventListener('click', () => {
    state.activeColorFilter = 'ALL';
    renderStep2();
  });
  els.colorTabsBar.appendChild(allBtn);

  for (const code of codes) {
    const groupTotal = state.analysis.labels
      .filter((l) => l.productCode === code)
      .reduce((s, l) => s + (l.quantity || 0), 0);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `color-tab ${state.activeColorFilter === code ? 'active' : ''}`;
    btn.innerHTML = `<span>${escapeHtml(code)}</span><span class="tab-count">${formatNumber(groupTotal)}</span>`;
    btn.addEventListener('click', () => {
      state.activeColorFilter = code;
      renderStep2();
    });
    els.colorTabsBar.appendChild(btn);
  }
}

function renderStep2() {
  const a = state.analysis;
  if (!a) return;

  const uniqueCodes = getUniqueCodes();
  const colorLabel = uniqueCodes.length > 1 ? ` • ${uniqueCodes.length} Renk` : '';
  els.metaModeBadge.textContent = `${a.modeLabel} • ${a.labels.length} Beden${colorLabel}`;
  els.metaDimsBadge.textContent = `${a.widthMm} × ${a.heightMm} mm`;
  els.metaFileName.textContent = a.fileName;

  if (uniqueCodes.length === 1) {
    els.metaCodeBadge.textContent = uniqueCodes[0];
    els.metaCodeBadge.classList.remove('hidden');
  } else {
    els.metaCodeBadge.classList.add('hidden');
  }

  els.btnUseReportQty.textContent = a.mode === 'sheet' ? 'Rapor Adetleri' : 'PDF Sayfa Adetleri';

  renderColorTabs();

  const visibleLabels = getVisibleLabels();
  els.sizesGrid.innerHTML = '';

  visibleLabels.forEach((lbl, idx) => {
    const card = document.createElement('article');
    card.className = `size-card ${lbl.quantity > 0 ? 'is-active' : 'is-zero'}`;
    card.dataset.id = lbl.id;

    const reportText =
      a.mode === 'sheet' && lbl.reportQty > 0
        ? `Rapor: ${lbl.reportQty}`
        : a.mode === 'cropped'
          ? `PDF: ${lbl.sourceCount} syf`
          : '';

    card.innerHTML = `
      <div class="thumb-wrap" title="Büyük önizleme için tıklayın">
        <img src="${lbl.thumbUrl}" alt="${escapeHtml(lbl.size)} beden etiketi" />
        <span class="thumb-zoom-hint" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14M7 5v4M5 7h4" stroke-linecap="round" />
          </svg>
        </span>
      </div>
      <div class="size-card-body">
        <div class="size-card-head">
          <div class="size-title-wrap">
            <span class="size-pill">${escapeHtml(lbl.size)}</span>
            <div class="size-meta-col">
              ${lbl.productCode ? `<span class="size-code">${escapeHtml(lbl.productCode)}</span>` : ''}
              ${lbl.category ? `<span class="size-cat">${escapeHtml(lbl.category)}</span>` : ''}
            </div>
          </div>
          ${reportText ? `<span class="report-pill">${escapeHtml(reportText)}</span>` : ''}
        </div>

        <div class="qty-control">
          <button type="button" class="qty-btn" data-delta="-1" aria-label="${escapeHtml(lbl.size)} azalt">−</button>
          <input
            type="number"
            class="qty-input"
            min="0"
            max="50000"
            value="${lbl.quantity}"
            data-index="${idx}"
            aria-label="${escapeHtml(lbl.size)} beden adet"
          />
          <button type="button" class="qty-btn" data-delta="1" aria-label="${escapeHtml(lbl.size)} artır">+</button>
        </div>

        <div class="quick-add-row">
          <button type="button" class="chip-btn" data-add="10">+10</button>
          <button type="button" class="chip-btn" data-add="50">+50</button>
          <button type="button" class="chip-btn" data-add="100">+100</button>
          <button type="button" class="chip-btn" data-set="300">300</button>
          <button type="button" class="chip-btn chip-clear" data-set="0">0</button>
        </div>
      </div>
    `;

    const input = card.querySelector('.qty-input');

    const updateQty = (newVal) => {
      const clean = Math.max(0, Math.min(50000, parseInt(newVal, 10) || 0));
      lbl.quantity = clean;
      input.value = clean;
      card.classList.toggle('is-active', clean > 0);
      card.classList.toggle('is-zero', clean === 0);
      updateTotals();
      renderColorTabs();
    };

    input.addEventListener('input', () => {
      const clean = Math.max(0, Math.min(50000, parseInt(input.value, 10) || 0));
      lbl.quantity = clean;
      card.classList.toggle('is-active', clean > 0);
      card.classList.toggle('is-zero', clean === 0);
      updateTotals();
      renderColorTabs();
    });

    input.addEventListener('focus', () => input.select());

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const inputs = [...els.sizesGrid.querySelectorAll('.qty-input')];
        const next = inputs[idx + 1];
        if (next) {
          next.focus();
          next.select();
        } else if (!els.btnGoPreview.disabled) {
          els.btnGoPreview.click();
        }
      }
    });

    card.querySelectorAll('.qty-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = parseInt(btn.dataset.delta, 10);
        updateQty((lbl.quantity || 0) + delta);
      });
    });

    card.querySelectorAll('.chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.add !== undefined) {
          updateQty((lbl.quantity || 0) + parseInt(btn.dataset.add, 10));
        } else if (btn.dataset.set !== undefined) {
          updateQty(parseInt(btn.dataset.set, 10));
        }
      });
    });

    card.querySelector('.thumb-wrap').addEventListener('click', () => {
      openZoomModal(lbl);
    });

    els.sizesGrid.appendChild(card);
  });

  updateTotals();
}

function updateTotals() {
  if (!state.analysis) return;
  const active = state.analysis.labels.filter((l) => (l.quantity || 0) > 0);
  const total = active.reduce((sum, l) => sum + (l.quantity || 0), 0);
  const multiColor = getUniqueCodes().length > 1;

  els.totalLabelsCount.textContent = formatNumber(total);
  els.activeSizesCount.textContent = `${active.length} beden seçili`;
  els.btnGoPreview.disabled = total === 0;

  els.breakdownChips.innerHTML = '';
  for (const lbl of active.slice(0, 12)) {
    const chip = document.createElement('span');
    chip.className = 'breakdown-chip';
    const name = multiColor && lbl.productCode
      ? `${shortColorCode(lbl.productCode)} ${lbl.size}`
      : lbl.size;
    chip.innerHTML = `${escapeHtml(name)} <span>×${formatNumber(lbl.quantity)}</span>`;
    els.breakdownChips.appendChild(chip);
  }
  if (active.length > 12) {
    const more = document.createElement('span');
    more.className = 'breakdown-chip';
    more.textContent = `+${active.length - 12} daha`;
    els.breakdownChips.appendChild(more);
  }
}

async function generateAndShowPreview() {
  if (!state.analysis) return;

  const widthMm = parseFloat(els.optWidthMm.value) || state.analysis.widthMm;
  const heightMm = parseFloat(els.optHeightMm.value) || state.analysis.heightMm;
  const offsetXmm = parseFloat(els.optOffsetX.value) || 0;
  const offsetYmm = parseFloat(els.optOffsetY.value) || 0;

  els.btnGoPreview.disabled = true;
  const originalText = els.btnGoPreview.innerHTML;
  els.btnGoPreview.innerHTML = '<span>PDF Hazırlanıyor...</span>';

  try {
    const output = await buildOutputPdf(state.analysis, {
      widthMm,
      heightMm,
      offsetXmm,
      offsetYmm,
    });

    if (state.outputBlobUrl) {
      URL.revokeObjectURL(state.outputBlobUrl);
    }
    const blob = new Blob([output.pdfBytes], { type: 'application/pdf' });
    state.outputBlobUrl = URL.createObjectURL(blob);
    state.output = output;
    state.previewDoc = await loadPreviewDocument(output.pdfBytes);
    state.previewPage = 1;

    renderStep3();
    setStep(3);
    await renderPreviewPage(1);

    if (state.desktopMode) {
      fetch(`/api/cache-pdf?name=${encodeURIComponent(buildOutputFilename())}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: output.pdfBytes,
      }).catch(() => {});
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || 'PDF oluşturulamadı.', 'error');
  } finally {
    els.btnGoPreview.innerHTML = originalText;
    updateTotals();
  }
}

function renderStep3() {
  const out = state.output;
  if (!out) return;
  const multiColor = new Set(out.pageRanges.map((r) => r.productCode).filter(Boolean)).size > 1;

  els.previewSubtitle.textContent = `${out.widthMm}×${out.heightMm} mm baskıya hazır PDF`;
  els.rulerWidthLabel.textContent = `${out.widthMm} mm`;
  els.rulerHeightLabel.textContent = `${out.heightMm} mm`;
  els.previewTotalPages.textContent = formatNumber(out.totalPages);
  els.pageJumpInput.max = out.totalPages;
  els.pageJumpInput.value = 1;

  els.outputFileSize.textContent = formatBytes(out.pdfBytes.byteLength);
  els.statTotalLabels.textContent = formatNumber(out.totalPages);
  els.statLabelSize.textContent = `${out.widthMm}×${out.heightMm} mm`;

  els.summaryTableBody.innerHTML = '';
  for (const r of out.pageRanges) {
    const tr = document.createElement('tr');
    const rangeStr = r.startPage === r.endPage ? `${r.startPage}` : `${r.startPage} – ${r.endPage}`;
    const labelName = multiColor && r.productCode
      ? `${shortColorCode(r.productCode)} • ${r.size}`
      : r.size;
    tr.innerHTML = `
      <td><span class="summary-size-tag">${escapeHtml(labelName)}</span></td>
      <td class="num"><strong>${formatNumber(r.count)}</strong></td>
      <td class="num">${rangeStr}</td>
    `;
    tr.style.cursor = 'pointer';
    tr.title = `${labelName} ilk sayfasına git`;
    tr.addEventListener('click', () => renderPreviewPage(r.startPage));
    els.summaryTableBody.appendChild(tr);
  }

  els.rangeJumpPills.innerHTML = '';
  for (const r of out.pageRanges) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'range-pill';
    pill.dataset.start = r.startPage;
    pill.dataset.end = r.endPage;
    const labelName = multiColor && r.productCode
      ? `${shortColorCode(r.productCode)} ${r.size}`
      : r.size;
    pill.textContent = `${labelName} (${formatNumber(r.count)})`;
    pill.addEventListener('click', () => renderPreviewPage(r.startPage));
    els.rangeJumpPills.appendChild(pill);
  }

  els.btnOpenSystemPdf.classList.toggle('hidden', !state.desktopMode);
}

async function renderPreviewPage(pageNum) {
  if (!state.previewDoc || !state.output) return;
  const clamped = Math.max(1, Math.min(state.output.totalPages, pageNum));
  state.previewPage = clamped;

  els.pageJumpInput.value = clamped;
  els.btnPrevPage.disabled = clamped <= 1;
  els.btnNextPage.disabled = clamped >= state.output.totalPages;

  const multiColor = new Set(state.output.pageRanges.map((r) => r.productCode).filter(Boolean)).size > 1;
  const currentRange = state.output.pageRanges.find(
    (r) => clamped >= r.startPage && clamped <= r.endPage
  );
  if (currentRange) {
    els.previewSizeBadge.textContent = multiColor && currentRange.productCode
      ? `${shortColorCode(currentRange.productCode)} • ${currentRange.size}`
      : currentRange.size;
  }

  els.rangeJumpPills.querySelectorAll('.range-pill').forEach((p) => {
    const s = parseInt(p.dataset.start, 10);
    const e = parseInt(p.dataset.end, 10);
    p.classList.toggle('active', clamped >= s && clamped <= e);
  });

  els.previewSpinner.classList.remove('hidden');
  try {
    if (state.renderTask) {
      try { state.renderTask.cancel(); } catch (_) {}
    }
    const page = await state.previewDoc.getPage(clamped);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const baseScale = 2.0 * dpr;
    const viewport = page.getViewport({ scale: baseScale });

    const canvas = els.previewCanvas;
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const task = page.render({ canvasContext: ctx, viewport });
    state.renderTask = task;
    await task.promise;
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') {
      console.error(err);
    }
  } finally {
    els.previewSpinner.classList.add('hidden');
  }
}

function buildOutputFilename() {
  const a = state.analysis;
  const out = state.output;
  const code = a?.labels.find((l) => l.productCode)?.productCode?.replace(/[^a-zA-Z0-9_-]/g, '-') || 'DeFacto';
  return `${code}_Etiket_${out.totalPages}adet_${Math.round(out.widthMm)}x${Math.round(out.heightMm)}mm.pdf`;
}

function downloadOutputPdf() {
  if (!state.outputBlobUrl || !state.output) return;
  const a = document.createElement('a');
  a.href = state.outputBlobUrl;
  a.download = buildOutputFilename();
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('PDF indirildi.', 'success');
}

async function printOutputPdf() {
  if (!state.outputBlobUrl || !state.output) return;
  const frame = els.printFrame;
  let targetUrl = state.outputBlobUrl;

  if (state.desktopMode) {
    try {
      await fetch(`/api/cache-pdf?name=${encodeURIComponent(buildOutputFilename())}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: state.output.pdfBytes,
      });
      targetUrl = `/api/current.pdf?t=${Date.now()}`;
    } catch (_) {}
  }

  frame.onload = () => {
    setTimeout(() => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch (err) {
        console.error(err);
        if (state.desktopMode) {
          openInSystemPdfViewer();
        }
      }
    }, 350);
  };
  frame.src = targetUrl;
}

async function openInSystemPdfViewer() {
  if (!state.output) return;
  els.btnOpenSystemPdf.disabled = true;
  try {
    const filename = encodeURIComponent(buildOutputFilename());
    const resp = await fetch(`/api/open-pdf?name=${filename}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: state.output.pdfBytes,
    });
    const data = await resp.json();
    if (data.ok) {
      showToast('PDF görüntüleyicide açıldı.', 'success');
    } else {
      showToast('PDF açılamadı, indirerek yazdırabilirsiniz.', 'error');
    }
  } catch (err) {
    console.error(err);
    showToast('PDF görüntüleyiciye bağlanılamadı.', 'error');
  } finally {
    els.btnOpenSystemPdf.disabled = false;
  }
}

function openZoomModal(lbl) {
  els.zoomSizeBadge.textContent = lbl.size;
  els.zoomTitle.textContent = lbl.productCode ? `${lbl.productCode} — Etiket Önizleme` : `${lbl.size} Beden Etiketi`;
  els.zoomImage.src = lbl.thumbUrl;
  els.zoomModal.classList.remove('hidden');
}

function closeZoomModal() {
  els.zoomModal.classList.add('hidden');
}

// ==================== EVENT WIRING ====================
els.btnPickFile.addEventListener('click', (e) => {
  e.stopPropagation();
  els.fileInput.click();
});

els.dropzone.addEventListener('click', () => els.fileInput.click());
els.dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    els.fileInput.click();
  }
});

els.fileInput.addEventListener('change', () => {
  if (els.fileInput.files && els.fileInput.files[0]) {
    handleUploadedFile(els.fileInput.files[0]);
  }
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (e.dataTransfer?.types?.includes('Files')) {
    e.preventDefault();
    dragDepth++;
    els.dragOverlay.classList.remove('hidden');
  }
});

window.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types?.includes('Files')) {
    e.preventDefault();
  }
});

window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    els.dragOverlay.classList.add('hidden');
  }
});

window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dragOverlay.classList.add('hidden');
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    handleUploadedFile(file);
  }
});

els.navStep1.addEventListener('click', () => setStep(1));
els.navStep2.addEventListener('click', () => { if (state.analysis) setStep(2); });
els.navStep3.addEventListener('click', () => { if (state.output) setStep(3); });
els.btnNewPdf.addEventListener('click', resetAll);
els.btnBackToStep1.addEventListener('click', resetAll);
els.btnEditQuantities.addEventListener('click', () => setStep(2));

els.btnApplyAll.addEventListener('click', () => {
  if (!state.analysis) return;
  const val = Math.max(0, Math.min(50000, parseInt(els.bulkQtyInput.value, 10) || 0));
  getVisibleLabels().forEach((l) => { l.quantity = val; });
  renderStep2();
  showToast(`${formatNumber(val)} adet uygulandı.`);
});

els.bulkQtyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    els.btnApplyAll.click();
  }
});

els.btnUseReportQty.addEventListener('click', () => {
  if (!state.analysis) return;
  getVisibleLabels().forEach((l) => {
    l.quantity = l.reportQty > 0 ? l.reportQty : l.sourceCount;
  });
  renderStep2();
  showToast('PDF üzerindeki adetler geri yüklendi.');
});

els.btnZeroAll.addEventListener('click', () => {
  if (!state.analysis) return;
  getVisibleLabels().forEach((l) => { l.quantity = 0; });
  renderStep2();
  showToast('Adetler sıfırlandı.');
});

els.btnToggleAdvanced.addEventListener('click', () => {
  const isHidden = els.advancedPanel.classList.toggle('hidden');
  els.btnToggleAdvanced.setAttribute('aria-expanded', String(!isHidden));
});

els.btnResetDims.addEventListener('click', () => {
  if (!state.analysis) return;
  els.optWidthMm.value = state.analysis.widthMm;
  els.optHeightMm.value = state.analysis.heightMm;
  els.optOffsetX.value = 0;
  els.optOffsetY.value = 0;
  showToast('Varsayılana sıfırlandı.');
});

els.btnGoPreview.addEventListener('click', generateAndShowPreview);

els.btnPrevPage.addEventListener('click', () => renderPreviewPage(state.previewPage - 1));
els.btnNextPage.addEventListener('click', () => renderPreviewPage(state.previewPage + 1));
els.pageJumpInput.addEventListener('change', () => {
  const v = parseInt(els.pageJumpInput.value, 10) || 1;
  renderPreviewPage(v);
});

els.btnPrintNow.addEventListener('click', printOutputPdf);
els.btnDownloadPdf.addEventListener('click', downloadOutputPdf);
els.btnOpenSystemPdf.addEventListener('click', openInSystemPdfViewer);

els.btnCloseZoom.addEventListener('click', closeZoomModal);
els.zoomBackdrop.addEventListener('click', closeZoomModal);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !els.zoomModal.classList.contains('hidden')) {
    closeZoomModal();
  }
});

async function initDesktopLifecycle() {
  try {
    const resp = await fetch('/api/info', { cache: 'no-store' });
    if (resp.ok) {
      const info = await resp.json();
      if (info && info.desktop) {
        state.desktopMode = true;
        fetch('/api/ping').catch(() => {});
        setInterval(() => fetch('/api/ping').catch(() => {}), 3000);
        window.addEventListener('beforeunload', () => {
          navigator.sendBeacon('/api/close');
        });
      }
    }
  } catch (_) {
    state.desktopMode = false;
  }
}

initDesktopLifecycle();
