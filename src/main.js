// ============================================================
// main.js — punto de entrada. Orquesta módulos: carga de archivos,
// clasificación de columnas, generación del informe por sede, dashboard
// consolidado, y las tres exportaciones (Excel por sede, Excel consolidado,
// informe HTML interactivo).
// ============================================================

import './styles/theme-vars.css';
import './styles/main.css';

import * as XLSX from 'xlsx';
import Chart from 'chart.js/auto';
import { registerChartDownloadPlugin, registerChartGlowPlugin } from './theme/chartDownloadPlugin.js';
registerChartDownloadPlugin(Chart);
registerChartGlowPlugin(Chart);
import { SEDE_PALETTE, colorForSedeIndex } from './theme/sedePalette.js';
// Import "?raw" de Vite: incrusta el TEXTO del archivo como string en tiempo de
// build (no una URL). Es lo que necesitamos para pegarlo dentro de un <script>
// del informe HTML exportado, que debe quedar 100% autocontenido/offline.
import chartJsRawSource from './vendor/chart.umd.min.js?raw';

import { MASTER_CATALOG } from './data/masterCatalog.js';
import { buildCatalogIndex } from './core/catalog.js';
import { createSedeContext, guessSedeName, processRowsForSede, countAdditionalProducts, generateReportForSede, validateAgainstTotalRow } from './sede/sedeContext.js';
import { computeAggregate } from './core/aggregate.js';
import { computeDashboardData } from './dashboard/dashboardData.js';
import { exportSedeToExcel, exportConsolidatedToExcel } from './export/excelExport.js';
import { TEMPLATES, getTemplate, toExcelPalette, DEFAULT_TEMPLATE_ID } from './theme/templates.js';
import { applyTemplateToDOM } from './theme/applyTheme.js';
import { DASHBOARD_STYLES, DEFAULT_DASHBOARD_STYLE_ID } from './theme/dashboardStyles.js';

import {
  createBalanceContext, processFileA as processBalanceFileA,
  applyClassificationOverrides, setManualOverride, pendingLabelsForReview, collectLabelsToSave,
  needsManualInvInicial, generateBalance
} from './balance/balanceContext.js';
import { BALANCE_BUCKETS, BALANCE_BUCKET_LABELS } from './core/tipoDoctoClassify.js';
import { parseLocaleNumber } from './core/localeNumber.js';
import { groupBlocksIntoSections } from './core/balanceFormulas.js';
import * as balanceApi from './balance/balanceApi.js';
import { exportBalanceToExcel } from './export/balanceExcelExport.js';
import { LOGO_BRANGUS_BASE64 } from './assets/logoBrangusBase64.js';
import { aggregateByPeriod } from './balance/balanceDashboardData.js';
import { buildBalanceReportHtml } from './export/balanceHtmlReportExport.js';

import { parseFinalMovimientosFile } from './core/parseFinalMovimientos.js';
import { BLOQUES_CANONICOS } from './core/movimientosBloques.js';
import { guessWeekFromText } from './core/weekDateGuess.js';
import * as movimientosApi from './movimientos/movimientosApi.js';
import { aggregateByPeriod as aggregateMovByPeriod } from './movimientos/movimientosDashboardData.js';

import { AUDIT_BLOCKS, AUDIT_TOTAL_ITEMS, AUDIT_RESULT_OPTIONS } from './data/auditChecklist.js';
import * as auditoriasApi from './auditorias/auditoriasApi.js';
import { aggregateByPeriod as aggregateAudByPeriod, combineBlockPct } from './auditorias/auditoriasDashboardData.js';
import { buildAuditoriasReportHtml } from './export/auditoriasHtmlReportExport.js';

import { parseVentasDiariasSections, guessSedeFromVentasRows, matchKnownSede } from './core/ventasFileParse.js';
import { parsePresupuestoFile } from './core/presupuestoFileParse.js';
import * as ventasApi from './ventas/ventasApi.js';
import { aggregateByPeriod as aggregateVentByPeriod, computeProjection, periodLabel as ventaMonthLabel } from './ventas/ventasDashboardData.js';

import { removeAccents } from './core/normalize.js';
import { parsePdfEmpleados } from './horasExtras/horasExtrasPdfLoader.js';
import * as horasExtrasApi from './horasExtras/horasExtrasApi.js';
import * as horasExtrasPlantaApi from './horasExtras/horasExtrasPlantaApi.js';
import * as authClient from './auth/authClient.js';
import { buildHorasExtrasPlantaReportHtml } from './export/horasExtrasPlantaReportExport.js';
import {
  aggregateByEmpleado as aggregateHorasByEmpleado, aggregateBySede as aggregateHorasBySede,
  computeAlertas as computeHorasAlertas, sumDesglose, TIPOS_HORA_EXTRA, TIPOS_HORA_OTROS, findTopEmpleados, horaExtraDelDia, periodKeyFor as horasPeriodKeyFor, periodLabel as horasPeriodLabel, LIMITE_SEMANAL, UMBRAL_ALERTA, diaAnomalias, aggregateHorasByCargoQuincena, computeRachasHorasExtra, RACHA_CONSTANTE_MINIMA
} from './horasExtras/horasExtrasDashboardData.js';

const catalogInfo = buildCatalogIndex(MASTER_CATALOG);

const app = { sedes: [], activeTab: 'detalle', templateId: DEFAULT_TEMPLATE_ID, dashStyleId: DEFAULT_DASHBOARD_STYLE_ID, flow: 'choice' };
let balanceCtx = null;
const balancePendingOverrides = new Map(); // label -> override parcial mientras el usuario completa balde+lado
const el = (id) => document.getElementById(id);

function fmt(v) { if (v == null || isNaN(v)) return '0'; const r = Math.round(v * 100) / 100; return Number.isInteger(r) ? String(r) : r.toFixed(2); }
function fmtPct(v) { return (Math.round(v * 1000) / 10).toFixed(1) + '%'; }
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const APP_BUILD = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : 'dev';
// Si el navegador sirve una copia vieja de la app (caché del PWA), se detecta comparando contra
// /version.json del servidor y se recarga sin caché — así no hace falta Ctrl+Shift+R.
async function clearAppCachesAndReload() {
  const regs = (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) ? await navigator.serviceWorker.getRegistrations() : [];
  await Promise.all(regs.map(x => x.unregister()));
  if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
  location.reload();
}

// Al abrir la app (recién cargada, nada que perder todavía) se recarga sola
// UNA vez por versión detectada — sin pedirle nada al usuario. Pero esto
// solo revisa al momento de abrir: la app Instalada (PWA) de Chrome suele
// quedar abierta por horas/días sin volver a cargarse, así que alguien
// puede seguir generando reportes con una copia vieja del código sin
// enterarse (pasó de verdad: el mismo arreglo de minimarket se "perdió" en
// una sesión que llevaba abierta desde antes del despliegue). Por eso
// además se revisa cada 5 minutos mientras la app sigue abierta — pero esa
// revisión NO recarga sola (podría perder algo sin guardar a mitad de una
// carga de archivos), solo muestra un aviso con un botón para actualizar
// cuando el usuario quiera.
async function ensureLatestVersion(isInitialCheck) {
  if (typeof __BUILD_TIME__ === 'undefined' || location.protocol === 'file:') return;
  try {
    const r = await fetch('/version.json?ts=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const { build } = await r.json();
    if (!build || build === APP_BUILD) return;
    if (isInitialCheck) {
      if (sessionStorage.getItem('reloadedFor') === build) return;
      sessionStorage.setItem('reloadedFor', build);
      await clearAppCachesAndReload();
    } else {
      el('updateBanner').classList.remove('hidden-block');
    }
  } catch { /* sin conexión o sin version.json: se ignora */ }
}
ensureLatestVersion(true);
setInterval(() => ensureLatestVersion(false), 5 * 60 * 1000);
// La app instalada de Chrome se queda minimizada/en segundo plano por días
// (confirmado: así pasó lo del minimarket de Jamundí) — un navegador en
// segundo plano puede retrasar/saltarse el setInterval de arriba. Revisar
// también justo al volver a traerla al frente es más confiable: es el
// momento exacto en que la persona va a empezar a usarla.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') ensureLatestVersion(false); });
function stampName(base) { return base + '_' + new Date().toLocaleString('sv-SE').slice(0, 16).replace(' ', '_').replace(':', '-') + '.html'; }
function downloadBlob(buffer, filename, mime) {
  const blob = new Blob([buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---------------- Carga de archivos ----------------
function initDropzone() {
  const dz = el('dropzone'); const input = el('fileInput');
  dz.addEventListener('click', () => input.click());
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('drag'); if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files); });
  input.addEventListener('change', (e) => { if (e.target.files.length) handleFiles(e.target.files); });
}

function handleFiles(fileList) {
  el('errorBanner').classList.add('hidden-block');
  Array.from(fileList).forEach(file => {
    if (!/\.(xlsx|xls)$/i.test(file.name)) { showError(`"${file.name}" no es .xlsx ni .xls.`); return; }
    const ctx = createSedeContext(file.name, guessSedeName(file.name));
    app.sedes.push(ctx);
    renderSedeList();
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const wb = XLSX.read(data, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
        processRowsForSede(ctx, rows);
      } catch (err) { ctx.status = 'error'; ctx.errorMsg = 'No se pudo leer el archivo: ' + err.message; }
      renderSedeList(); updateGenerateButtonState();
    };
    reader.onerror = () => { ctx.status = 'error'; ctx.errorMsg = 'Error al leer el archivo.'; renderSedeList(); };
    reader.readAsArrayBuffer(file);
  });
}

function showError(msg) { const b = el('errorBanner'); b.classList.remove('hidden-block'); b.innerHTML += '<div>⚠ ' + escapeHtml(msg) + '</div>'; }
window.removeSede = function (id) {
  app.sedes = app.sedes.filter(s => s.id !== id);
  renderSedeList(); updateGenerateButtonState();
  el('reportCard').classList.add('hidden-block');
};

// ---------------- Lista de sedes + revisión de columnas ----------------
const openColumnPreviews = new Set(); // claves "sedeId:colIndex" con la vista previa abierta

function buildColumnPreviewHtml(ctx, mc) {
  // Lee el contenido CRUDO directo del archivo (ctx.rows), no el valor ya
  // convertido a número (ctx.products[].values) — si la columna trae texto,
  // fechas u otra cosa que no sea numérica, el valor "parseado" siempre da 0
  // y no deja ver qué hay realmente ahí para poder decidir si ignorarla.
  const headerInfo = ctx.headerInfo;
  const entries = [];
  for (let r = headerInfo.headerRowIndex + 1; r < ctx.rows.length; r++) {
    const row = ctx.rows[r] || [];
    const raw = row[mc.colIndex];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    entries.push({ code: row[headerInfo.codeCol], name: row[headerInfo.detCol], raw });
  }
  const numericVals = entries.map(e => (typeof e.raw === 'number') ? e.raw : parseFloat(String(e.raw).replace(/,/g, '')));
  const allNumeric = entries.length > 0 && numericVals.every(v => !isNaN(v));
  const summaryTail = allNumeric ? ` · Suma total: ${fmt(numericVals.reduce((a, v) => a + v, 0))}` : ' · Contenido no numérico (texto)';
  const shown = entries.slice(0, 25);
  const body = shown.map(e =>
    `<tr><td class="code">${escapeHtml(e.code == null ? '' : String(e.code))}</td><td>${escapeHtml(e.name == null ? '' : String(e.name))}</td><td style="text-align:right">${escapeHtml(String(e.raw))}</td></tr>`
  ).join('') || '<tr><td colspan="3" class="hint">Esta columna está vacía en todas las filas.</td></tr>';
  const moreNote = entries.length > shown.length
    ? `<p class="hint">Mostrando ${shown.length} de ${entries.length} fila(s) con contenido.</p>` : '';
  return `<div class="col-preview">
    <p class="hint">${entries.length} fila(s) tienen contenido en esta columna${summaryTail}</p>
    <table class="unrec-table"><thead><tr><th>Código</th><th>Producto</th><th style="text-align:right">Contenido</th></tr></thead><tbody>${body}</tbody></table>
    ${moreNote}
  </div>`;
}

window.toggleColumnPreview = function (sedeId, colIndex) {
  const key = sedeId + ':' + colIndex;
  if (openColumnPreviews.has(key)) openColumnPreviews.delete(key); else openColumnPreviews.add(key);
  renderSedeList();
};

function renderSedeList() {
  const card = el('sedeListCard');
  if (!app.sedes.length) { card.classList.add('hidden-block'); return; }
  card.classList.remove('hidden-block');
  const options = [['', '-- Selecciona --'], ['compra', 'Compra'], ['entrada', 'Entrada'], ['venta', 'Venta'], ['salida', 'Salida'], ['dev_compra', 'Devolución de Compra'], ['dev_venta', 'Devolución de Venta'], ['transformacion', 'Transformación'], ['ignore', 'Ignorar esta columna']];

  el('sedeListBody').innerHTML = app.sedes.map(ctx => {
    if (ctx.status === 'loading') return `<div class="sede-card"><div class="sede-head"><b>${escapeHtml(ctx.fileName)}</b><span class="badge">Cargando…</span></div></div>`;
    if (ctx.status === 'error') return `<div class="sede-card sede-error"><div class="sede-head"><b>${escapeHtml(ctx.fileName)}</b><span class="badge badge-err">Error</span><button class="btn-tiny" onclick="removeSede(${ctx.id})">Quitar</button></div><div class="banner error" style="margin-top:8px">${escapeHtml(ctx.errorMsg || '')}</div></div>`;

    const additionalCount = countAdditionalProducts(ctx, catalogInfo);
    const need = ctx.movementCols.filter(m => m.type === 'unrecognized' || m.uncertain);
    const statusBadge = ctx.status === 'needs_review' ? '<span class="badge badge-warn">Requiere revisión</span>' : '<span class="badge badge-ok">Listo</span>';
    let reviewHtml = '';
    if (need.length) {
      reviewHtml = `<table class="unrec-table"><thead><tr><th>Columna</th><th>Clasificación</th><th></th></tr></thead><tbody>` + need.map(mc => {
        const label = mc.header || '(sin encabezado)';
        const tag = mc.uncertain ? '<span class="badge">DEVOLUCIÓN ambigua</span>' : '<span class="badge badge-warn">No reconocida</span>';
        const opts = options.map(([v, l]) => `<option value="${v}" ${v === (mc.manualOverride || '') ? 'selected' : ''}>${l}</option>`).join('');
        const previewKey = ctx.id + ':' + mc.colIndex;
        const isOpen = openColumnPreviews.has(previewKey);
        const previewBtn = `<button type="button" class="btn-tiny" onclick="toggleColumnPreview(${ctx.id}, ${mc.colIndex})">${isOpen ? 'Ocultar' : '👁 Vista previa'}</button>`;
        const previewRow = isOpen ? `<tr><td colspan="3">${buildColumnPreviewHtml(ctx, mc)}</td></tr>` : '';
        return `<tr><td>${escapeHtml(label)} ${tag}</td><td><select data-sedeid="${ctx.id}" data-colindex="${mc.colIndex}" onchange="onOverrideChange(this)">${opts}</select></td><td>${previewBtn}</td></tr>${previewRow}`;
      }).join('') + '</tbody></table>';
    }
    return `<div class="sede-card"><div class="sede-head">
      <div class="field" style="max-width:260px;flex:none"><input type="text" value="${escapeHtml(ctx.sedeName)}" onchange="onSedeNameChange(${ctx.id}, this.value)"></div>
      <span class="badge">${escapeHtml(ctx.fileName)}</span><span class="badge">${ctx.products.length} producto(s)</span>
      <span class="badge">${additionalCount} fuera de catálogo</span>${statusBadge}
      <button class="btn-tiny" onclick="removeSede(${ctx.id})">Quitar</button></div>${reviewHtml}</div>`;
  }).join('');
}

window.onSedeNameChange = function (id, value) { const ctx = app.sedes.find(s => s.id === id); if (ctx) ctx.sedeName = value.trim() || ctx.fileName; };
window.onOverrideChange = function (sel) {
  const id = parseInt(sel.dataset.sedeid, 10); const colIndex = parseInt(sel.dataset.colindex, 10);
  const ctx = app.sedes.find(s => s.id === id); if (!ctx) return;
  const mc = ctx.movementCols.find(m => m.colIndex === colIndex); mc.manualOverride = sel.value || null;
  ctx.status = ctx.movementCols.some(m => m.type === 'unrecognized' && !m.manualOverride) ? 'needs_review' : 'ready';
  updateGenerateButtonState(); renderSedeList();
};
function updateGenerateButtonState() { el('genBtn').disabled = !(app.sedes.length && app.sedes.every(s => s.status === 'ready')); }

// ---------------- Generar informe ----------------
function generateReport() {
  const periodo = el('periodoInput').value.trim();
  app.sedes.forEach(ctx => { ctx.periodo = periodo; generateReportForSede(ctx, catalogInfo, MASTER_CATALOG); });
  renderDetalleTab(); renderDashboardTab();
  el('reportCard').classList.remove('hidden-block');
  el('downloadAllBtn').disabled = false;
  switchTab('detalle');
  el('reportCard').scrollIntoView({ behavior: 'smooth' });
}

function switchTab(tab) {
  app.activeTab = tab;
  el('tabDetalleBtn').classList.toggle('tab-active', tab === 'detalle');
  el('tabDashboardBtn').classList.toggle('tab-active', tab === 'dashboard');
  el('detalleView').classList.toggle('hidden-block', tab !== 'detalle');
  el('dashboardView').classList.toggle('hidden-block', tab !== 'dashboard');
}

function cellValue(col, item, totals, raw) {
  switch (col.kind) {
    case 'code': return item.code || ''; case 'text': return item.name || '';
    case 'invInicial': return fmt(totals.invInicial); case 'raw': return fmt(raw[col.colIndex] || 0);
    case 'totalCompras': return fmt(totals.totalCompras); case 'totalEntradas': return fmt(totals.totalEntradas);
    case 'totalVenta': return fmt(totals.totalVenta); case 'totalSalida': return fmt(totals.totalSalida);
    case 'teorico': return fmt(totals.teorico); case 'disponible': return fmt(totals.disponible);
    case 'invFinal': return fmt(totals.invFinal); case 'diferenciaKL': return fmt(totals.diferenciaKL);
    default: return '';
  }
}

function renderDetalleTab() {
  el('detalleView').innerHTML = app.sedes.map((ctx, sedeIdx) => {
    const plan = ctx.reportPlan; const cols = plan.cols;
    const thead = '<tr>' + cols.map(c => `<th class="${c.kind === 'text' || c.kind === 'code' ? 'left' : ''}">${escapeHtml(c.label)}</th>`).join('') + '</tr>';
    let bodyHtml = '';
    plan.sections.forEach((sec, secIdx) => {
      const uid = sedeIdx + '_' + secIdx;
      bodyHtml += `<tr class="cat-row" onclick="toggleCategory('${uid}')"><td colspan="${cols.length}"><span class="chev">▾</span>${escapeHtml(sec.category)} <span class="badge">${sec.itemsAgg.length} producto(s)</span></td></tr>`;
      sec.itemsAgg.forEach(entry => {
        const catDisp = sec.catAgg.totals.disponible;
        const pct = catDisp === 0 ? 0 : entry.totals.diferenciaKL / catDisp;
        bodyHtml += `<tr class="cat-body-${uid}${entry.item.merged ? ' merged-flag' : ''}">` + cols.map(c => {
          if (c.kind === 'pctDiferencia') return `<td>${fmtPct(pct)}</td>`;
          if (c.kind === 'diferenciaKL') { const v = entry.totals.diferenciaKL; const cls = Math.abs(v) < 0.01 ? 'diff-zero' : (v < 0 ? 'diff-neg' : ''); return `<td class="${cls}">${fmt(v)}</td>`; }
          const cls = c.kind === 'text' ? 'left' : (c.kind === 'code' ? 'left code' : '');
          return `<td class="${cls}">${escapeHtml(cellValue(c, entry.item, entry.totals, entry.raw))}</td>`;
        }).join('') + '</tr>';
      });
      const catDisp = sec.catAgg.totals.disponible; const pctCat = catDisp === 0 ? 0 : sec.catAgg.totals.diferenciaKL / catDisp;
      bodyHtml += '<tr class="subtotal-row">' + cols.map(c => {
        if (c.kind === 'pctDiferencia') return `<td>${fmtPct(pctCat)}</td>`;
        if (c.kind === 'text') return `<td class="left">${escapeHtml(sec.category)}</td>`;
        if (c.kind === 'code') return '<td></td>';
        if (c.kind === 'diferenciaKL') { const v = sec.catAgg.totals.diferenciaKL; const cls = Math.abs(v) < 0.01 ? 'diff-zero' : (v < 0 ? 'diff-neg' : ''); return `<td class="${cls}">${fmt(v)}</td>`; }
        return `<td>${escapeHtml(cellValue(c, {}, sec.catAgg.totals, sec.catAgg.raw))}</td>`;
      }).join('') + '</tr>';
    });

    const mismatches = validateAgainstTotalRow(ctx);
    let validationHtml = '';
    if (mismatches) {
      validationHtml = mismatches.length
        ? `<div class="banner warn"><b>La fila "TOTAL" del archivo no coincide en algunas columnas</b><ul>${mismatches.map(m => `<li>"${escapeHtml(m.header)}": archivo=${fmt(m.fileVal)}, calculado=${fmt(m.calc)}</li>`).join('')}</ul></div>`
        : `<div class="banner info">✓ La fila "TOTAL" del archivo coincide con las sumas calculadas.</div>`;
    }
    return `<div class="card"><div class="report-controls"><div><div class="report-title">${escapeHtml(ctx.sedeName)}</div><div class="report-sub">${escapeHtml(ctx.fileName)} ${ctx.periodo ? '· ' + escapeHtml(ctx.periodo) : ''}</div></div>
      <button class="btn-secondary" onclick="exportSede(${ctx.id})">⬇ Descargar Excel (esta sede)</button></div>
      ${validationHtml}<div class="table-scroll"><table class="report"><thead>${thead}</thead><tbody>${bodyHtml}</tbody></table></div></div>`;
  }).join('');
}

window.toggleCategory = function (uid) {
  const rows = document.querySelectorAll('.cat-body-' + uid); if (!rows.length) return;
  const nowHidden = !rows[0].classList.contains('hidden');
  rows.forEach(r => r.classList.toggle('hidden', nowHidden));
};

// ---------------- Plantilla visual ----------------
function initTemplateSelector() {
  const select = el('templateSelect');
  select.innerHTML = TEMPLATES.map(t => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join('');
  select.value = app.templateId;
  applyTemplateToDOM(getTemplate(app.templateId));
  select.addEventListener('change', () => {
    app.templateId = select.value;
    applyTemplateToDOM(getTemplate(app.templateId));
  });
}

// ---------------- Estilo del panel comparativo ----------------
function initDashboardStyleSelector() {
  const select = el('dashStyleSelect');
  select.innerHTML = DASHBOARD_STYLES.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
  select.value = app.dashStyleId;
  el('dashboardView').dataset.dashStyle = app.dashStyleId;
  select.addEventListener('change', () => {
    app.dashStyleId = select.value;
    el('dashboardView').dataset.dashStyle = app.dashStyleId;
    if (window.__dashData) {
      renderSedeChart(window.__dashData);
      renderCategoryChart(window.__dashData, el('filterSede').value);
    }
  });
}

// ---------------- Exportaciones ----------------
window.exportSede = async function (id) {
  const ctx = app.sedes.find(s => s.id === id); if (!ctx?.reportPlan) return;
  const palette = toExcelPalette(getTemplate(app.templateId));
  const buf = await exportSedeToExcel(ctx, palette);
  downloadBlob(buf, `tabla_movimientos_${safeName(ctx.sedeName)}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
};
async function exportAllExcel() {
  const palette = toExcelPalette(getTemplate(app.templateId));
  const buf = await exportConsolidatedToExcel(app.sedes, palette);
  downloadBlob(buf, 'tabla_movimientos_consolidado.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}
function safeName(name) { return (name || 'sede').replace(/[^a-z0-9áéíóúñ_\- ]/gi, '').trim().replace(/\s+/g, '_').slice(0, 25) || 'sede'; }

// ---------------- Dashboard ----------------
let chartSede, chartCat;
function renderDashboardTab() {
  const data = computeDashboardData(app.sedes);
  window.__dashData = data;
  el('kpiGrid').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Sedes analizadas</div><div class="kpi-value">${app.sedes.length}</div></div>
    <div class="kpi-card"><div class="kpi-label">Disponible total</div><div class="kpi-value">${fmt(data.totalDisponible)}</div></div>
    <div class="kpi-card ${data.totalDiferencia < 0 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">Diferencia KL total</div><div class="kpi-value">${fmt(data.totalDiferencia)}</div></div>
    <div class="kpi-card ${data.totalDiferencia < 0 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">% Diferencia global</div><div class="kpi-value">${data.totalDisponible === 0 ? '0.0%' : fmtPct(data.totalDiferencia / data.totalDisponible)}</div></div>
    <div class="kpi-card kpi-neg"><div class="kpi-label">Productos con faltante</div><div class="kpi-value">${data.totalProductosNeg}</div></div>`;
  el('filterSede').innerHTML = '<option value="">Todas las sedes</option>' + app.sedes.map(s => `<option>${escapeHtml(s.sedeName)}</option>`).join('');
  el('filterCategoria').innerHTML = '<option value="">Todas las categorías</option>' + Array.from(data.byCategory.keys()).map(c => `<option>${escapeHtml(c)}</option>`).join('');
  renderBlockGrid(data);
  renderSedeChart(data); renderCategoryChart(data); renderTopProductsTable(data, '', '');
}

// ---------------- Vista por bloque de categoría (con drill-down a producto) ----------------
let openBlock = null;
let blockGridClickBound = false;
function renderBlockGrid(data) {
  window.__dashData = data;
  const grid = el('blockGrid');
  const cards = Array.from(data.byCategory.entries()).map(([category, agg]) => {
    const pct = agg.disponible === 0 ? 0 : agg.diferenciaKL / agg.disponible;
    const cls = agg.diferenciaKL < -0.01 ? 'block-neg' : (Math.abs(agg.diferenciaKL) < 0.01 ? '' : 'block-pos');
    return `<div class="block-card ${cls}${openBlock === category ? ' block-open' : ''}" data-category="${escapeHtml(category)}">
      <div class="block-card-name">${escapeHtml(category)} <span class="chev">▾</span></div>
      <div class="block-card-row"><span>Disponible</span><b>${fmt(agg.disponible)}</b></div>
      <div class="block-card-row"><span>Diferencia KL</span><b class="diff">${fmt(agg.diferenciaKL)}</b></div>
      <div class="block-card-row"><span>% Diferencia</span><b class="diff">${fmtPct(pct)}</b></div>
    </div>${openBlock === category ? blockDetailHtml(data, category) : ''}`;
  });
  grid.innerHTML = cards.join('');
  if (!blockGridClickBound) {
    grid.addEventListener('click', (e) => {
      const card = e.target.closest('.block-card'); if (!card) return;
      const category = card.dataset.category;
      openBlock = openBlock === category ? null : category;
      renderBlockGrid(window.__dashData);
    });
    blockGridClickBound = true;
  }
}
function blockDetailHtml(data, category) {
  const rows = data.allProductRows.filter(r => r.category === category).slice().sort((a, b) => a.diferenciaKL - b.diferenciaKL);
  const body = rows.map(r => {
    const cls = r.diferenciaKL < -0.01 ? 'diff-neg' : (Math.abs(r.diferenciaKL) < 0.01 ? 'diff-zero' : '');
    return `<tr><td class="left">${escapeHtml(r.sede)}</td><td class="left code">${escapeHtml(r.code)}</td><td class="left">${escapeHtml(r.name)}</td><td>${fmt(r.disponible)}</td><td class="${cls}">${fmt(r.diferenciaKL)}</td><td>${fmtPct(r.pct)}</td></tr>`;
  }).join('') || '<tr><td colspan="6" class="left hint">Sin productos en este bloque.</td></tr>';
  return `<div class="block-detail"><table><thead><tr><th class="left">Sede</th><th class="left">Código</th><th class="left">Producto</th><th>Disponible</th><th>Diferencia KL</th><th>% Diferencia</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
window.onDashboardFilterChange = function () {
  const sede = el('filterSede').value, cat = el('filterCategoria').value;
  renderCategoryChart(window.__dashData, sede); renderTopProductsTable(window.__dashData, sede, cat);
};
function dashVar(name, scopeId) { return getComputedStyle(el(scopeId || 'dashboardView')).getPropertyValue(name).trim(); }
function chartColors(values, scopeId) {
  const neg = dashVar('--dv-neg', scopeId), pos = dashVar('--dv-pos', scopeId), chartPos = dashVar('--dv-chart-pos', scopeId);
  return values.map(v => v < -0.01 ? neg : (Math.abs(v) < 0.01 ? pos : chartPos));
}
// `tooltipFormatter(rawValue)` es opcional — sin ella, Chart.js muestra el
// número crudo al pasar el mouse (ej. "0.183" en vez de "18,3%"), que fue
// justo el reclamo del usuario en los gráficos de Margen %.
function dashboardChartOptions(title, scopeId, tooltipFormatter) {
  const text = dashVar('--dv-text', scopeId), textMuted = dashVar('--dv-text-muted', scopeId), grid = dashVar('--dv-divider-soft', scopeId);
  const opts = { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, title: { display: true, text: title, color: text } },
    scales: { x: { ticks: { color: textMuted }, grid: { color: grid } }, y: { ticks: { color: textMuted }, grid: { color: grid } } } };
  if (tooltipFormatter) {
    opts.plugins.tooltip = { callbacks: { label: (ctx) => {
      const v = ctx.parsed.y != null ? ctx.parsed.y : ctx.parsed.x;
      const prefix = ctx.dataset.label && ctx.chart.data.datasets.length > 1 ? ctx.dataset.label + ': ' : '';
      return prefix + tooltipFormatter(v);
    } } };
  }
  return opts;
}
function renderSedeChart(data) {
  if (chartSede) chartSede.destroy();
  const labels = data.bySede.map(s => s.sedeName), values = data.bySede.map(s => s.totals.diferenciaKL);
  chartSede = new Chart(el('chartSede').getContext('2d'), { type: 'bar', data: { labels, datasets: [{ data: values, backgroundColor: chartColors(values), borderRadius: 6 }] }, options: dashboardChartOptions('Diferencia KL por sede') });
}
function renderCategoryChart(data, sedeFilter) {
  if (chartCat) chartCat.destroy();
  let byCat;
  if (sedeFilter) {
    byCat = new Map();
    app.sedes.filter(s => s.sedeName === sedeFilter && s.reportPlan).forEach(ctx => ctx.reportPlan.sections.forEach(sec => {
      if (!byCat.has(sec.category)) byCat.set(sec.category, { diferenciaKL: 0 });
      byCat.get(sec.category).diferenciaKL += sec.catAgg.totals.diferenciaKL;
    }));
  } else byCat = data.byCategory;
  const labels = Array.from(byCat.keys()), values = labels.map(l => byCat.get(l).diferenciaKL);
  chartCat = new Chart(el('chartCategoria').getContext('2d'), { type: 'bar', data: { labels, datasets: [{ data: values, backgroundColor: chartColors(values), borderRadius: 6 }] }, options: Object.assign(dashboardChartOptions('Diferencia KL por categoría' + (sedeFilter ? ' — ' + sedeFilter : '')), { indexAxis: 'y' }) });
}
function renderTopProductsTable(data, sedeFilter, catFilter) {
  let rows = data.allProductRows;
  if (sedeFilter) rows = rows.filter(r => r.sede === sedeFilter);
  if (catFilter) rows = rows.filter(r => r.category === catFilter);
  rows = rows.slice().sort((a, b) => a.diferenciaKL - b.diferenciaKL).slice(0, 15);
  el('topProductsBody').innerHTML = rows.map(r => {
    const cls = r.diferenciaKL < -0.01 ? 'diff-neg' : (Math.abs(r.diferenciaKL) < 0.01 ? 'diff-zero' : '');
    return `<tr><td class="left">${escapeHtml(r.sede)}</td><td class="left">${escapeHtml(r.category)}</td><td class="left code">${escapeHtml(r.code)}</td><td class="left">${escapeHtml(r.name)}</td><td>${fmt(r.disponible)}</td><td class="${cls}">${fmt(r.diferenciaKL)}</td><td>${fmtPct(r.pct)}</td></tr>`;
  }).join('') || '<tr><td colspan="7" class="left hint">Sin datos.</td></tr>';
}

// ---------------- Elección inicial: Balance vs Tabla de Movimientos ----------------
// A dónde volver al salir del flujo de carga de Balance: 'choice' (menú
// principal, entrada normal) o 'reportes' (se abrió desde el botón "⬆ Cargar
// Balance" dentro de Reportes, así que el back debe regresar ahí en vez del
// menú principal).
let balanceReturnTo = 'choice';
function switchFlow(flow) {
  app.flow = flow;
  el('modeChoiceCard').classList.toggle('hidden-block', flow !== 'choice');
  el('movimientosFlow').classList.toggle('hidden-block', flow !== 'movimientos');
  el('balanceFlow').classList.toggle('hidden-block', flow !== 'balance');
  el('reportesFlow').classList.toggle('hidden-block', flow !== 'reportes');
  el('auditoriasFlow').classList.toggle('hidden-block', flow !== 'auditorias');
  el('ventasFlow').classList.toggle('hidden-block', flow !== 'ventas');
  el('horasExtrasFlow').classList.toggle('hidden-block', flow !== 'horasExtras');
  el('horasExtrasPlantaFlow').classList.toggle('hidden-block', flow !== 'horasExtrasPlanta');
  // El rol 'planta' no tiene acceso a /api/balance (403 del servidor) — para
  // ese rol "Reportes" solo debe cargar su propio historial (ver
  // applyRoleRestrictions/switchReportesType('horasPlanta')), nunca el
  // dashboard unificado de Balance.
  if (flow === 'reportes' && !reportesWeeks && (!currentUser || currentUser.role !== 'planta')) loadReportesData();
  if (flow === 'auditorias' && !auditBlocksRendered) { renderAuditBlocks(); auditBlocksRendered = true; }
  // El sondeo de "👥 Usuarios" solo debe correr con esa pestaña realmente a
  // la vista — se detiene al salir de Reportes y se reanuda si se vuelve
  // justo con esa pestaña ya seleccionada de antes.
  if (flow === 'reportes' && reportesType === 'usuarios') startUsuariosAutoRefresh(); else stopUsuariosAutoRefresh();
}

// ---------------- Balance semanal ----------------
function sheetsFromWorkbook(wb) {
  return wb.SheetNames.map((sheetName, sheetIndex) => ({
    sheetIndex, sheetName,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '', raw: true })
  }));
}

function ensureBalanceCtx() {
  if (!balanceCtx) balanceCtx = createBalanceContext(el('balanceSedeInput').value.trim() || 'Sede');
  return balanceCtx;
}

function showBalanceError(msg) {
  const b = el('balanceErrorBanner');
  b.classList.remove('hidden-block');
  b.innerHTML = '⚠ ' + escapeHtml(msg);
}

async function applySavedClassification(ctx) {
  try {
    const data = await balanceApi.getClassification(ctx.sedeName);
    applyClassificationOverrides(ctx, data.labels || {});
  } catch (err) {
    // Sin conexión a la API: se sigue solo con la heurística automática de clasificación.
  }
}

function initBalanceDropzones() {
  wireBalanceDropzone('balanceDropzoneA', 'balanceFileAInput', handleBalanceFileA);
}

function wireBalanceDropzone(dzId, inputId, onFile) {
  const dz = el(dzId); const input = el(inputId);
  dz.addEventListener('click', () => input.click());
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('drag'); if (e.dataTransfer.files.length) onFile(e.dataTransfer.files[0]); });
  input.addEventListener('change', (e) => { if (e.target.files.length) onFile(e.target.files[0]); });
}

// Igual que wireBalanceDropzone, pero pasa TODOS los archivos soltados/elegidos
// a la vez (uno por sede) — usado por las zonas de carga de Ventas Diarias.
function wireMultiFileDropzone(dzId, inputId, onFiles) {
  const dz = el(dzId); const input = el(inputId);
  dz.addEventListener('click', () => input.click());
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('drag'); if (e.dataTransfer.files.length) onFiles(Array.from(e.dataTransfer.files)); });
  input.addEventListener('change', (e) => { if (e.target.files.length) onFiles(Array.from(e.target.files)); });
}

function handleBalanceFileA(file) {
  if (!/\.(xlsx|xls)$/i.test(file.name)) { showBalanceError(`"${file.name}" no es .xlsx ni .xls.`); return; }
  const ctx = ensureBalanceCtx();
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
      processBalanceFileA(ctx, sheetsFromWorkbook(wb), file.name);
      if (ctx.status !== 'error') await applySavedClassification(ctx);
    } catch (err) { ctx.status = 'error'; ctx.errorMsg = 'No se pudo leer el archivo: ' + err.message; }
    await refreshInvInicialState();
    renderBalanceFlow();
  };
  reader.readAsArrayBuffer(file);
}

// Determina si esta sede ya tiene una semana guardada anterior a `weekStart`
// (para encadenar el Inventario Inicial) o si es la primera vez que se
// registra (y por lo tanto necesita que el usuario lo escriba a mano).
async function resolvePrevWeekInvFinal(sedeName, weekStart) {
  try {
    const { weeks } = await balanceApi.getWeeks(sedeName);
    const prior = (weeks || [])
      .filter(w => !weekStart || w.week_key < weekStart)
      .sort((a, b) => (a.week_key < b.week_key ? 1 : -1))[0];
    return prior ? prior.computed.invFinal : undefined;
  } catch (err) {
    return undefined;
  }
}

async function refreshInvInicialState() {
  const card = el('balanceInvInicialCard');
  if (!balanceCtx) { card.classList.add('hidden-block'); return; }
  const sedeName = el('balanceSedeInput').value.trim();
  if (!sedeName) { card.classList.add('hidden-block'); updateBalanceGenerateButtonState(); return; }
  balanceCtx.prevWeekInvFinal = await resolvePrevWeekInvFinal(sedeName, el('balanceWeekStartInput').value);
  card.classList.toggle('hidden-block', !needsManualInvInicial(balanceCtx));
  updateBalanceGenerateButtonState();
}

function renderBalanceFlow() {
  if (!balanceCtx) return;
  el('balanceFileAName').textContent = balanceCtx.fileAName ? '✓ ' + balanceCtx.fileAName : '';
  if (balanceCtx.status === 'error') showBalanceError(balanceCtx.errorMsg);
  renderBalanceReview();
  updateBalanceGenerateButtonState();
}

function renderBalanceReview() {
  const card = el('balanceReviewCard');
  if (!balanceCtx || !balanceCtx.classifiedBlocks.length) { card.classList.add('hidden-block'); return; }
  const pending = pendingLabelsForReview(balanceCtx);
  if (!pending.length) { card.classList.add('hidden-block'); return; }
  card.classList.remove('hidden-block');
  el('balanceReviewBody').innerHTML = pending.map(b => {
    const partial = balancePendingOverrides.get(b.label) || {};
    const bucketOpts = BALANCE_BUCKETS.map(k => `<option value="${k}" ${partial.bucket === k ? 'selected' : ''}>${escapeHtml(BALANCE_BUCKET_LABELS[k])}</option>`).join('');
    return `<div class="balance-review-row">
      <span class="balance-review-label">${escapeHtml(b.label)}</span>
      <select data-label="${escapeHtml(b.label)}" data-field="bucket" onchange="onBalanceOverrideChange(this)">
        <option value="">-- Balde --</option>${bucketOpts}
      </select>
      <select data-label="${escapeHtml(b.label)}" data-field="side" onchange="onBalanceOverrideChange(this)">
        <option value="">-- Lado --</option>
        <option value="compra" ${partial.side === 'compra' ? 'selected' : ''}>Compra / Entrada</option>
        <option value="venta" ${partial.side === 'venta' ? 'selected' : ''}>Venta / Salida</option>
      </select>
      <label style="font-size:12px;color:#666"><input type="checkbox" data-label="${escapeHtml(b.label)}" data-field="isDevolucion" ${partial.isDevolucion ? 'checked' : ''} onchange="onBalanceOverrideChange(this)"> Es devolución</label>
    </div>`;
  }).join('');
}

window.onBalanceOverrideChange = function (elm) {
  const label = elm.dataset.label;
  const partial = balancePendingOverrides.get(label) || {};
  if (elm.dataset.field === 'isDevolucion') partial.isDevolucion = elm.checked;
  else partial[elm.dataset.field] = elm.value;
  balancePendingOverrides.set(label, partial);
  if (partial.bucket && partial.side) {
    setManualOverride(balanceCtx, label, partial);
    balancePendingOverrides.delete(label);
  }
  renderBalanceReview();
  updateBalanceGenerateButtonState();
};

function updateBalanceGenerateButtonState() {
  const sedeOk = el('balanceSedeInput').value.trim().length > 0;
  const weekOk = !!(el('balanceWeekStartInput').value && el('balanceWeekEndInput').value);
  const invNeeded = !!(balanceCtx && needsManualInvInicial(balanceCtx));
  const invOk = !invNeeded || el('balanceInvInicialInput').value.trim() !== '';
  const fileOk = !!(balanceCtx && balanceCtx.status === 'ready');

  const missing = [];
  if (!balanceCtx || !fileOk) missing.push('cargar el archivo (y resolver la revisión de clasificación, si aplica)');
  if (!sedeOk) missing.push('el nombre de la sede');
  if (!weekOk) missing.push('las fechas de la semana');
  if (invNeeded && !invOk) missing.push('el Inventario Inicial (sede nueva)');
  el('balanceGenHint').textContent = missing.length ? 'Falta: ' + missing.join(', ') + '.' : 'Todo listo — puedes calcular el balance.';

  el('balanceGenBtn').disabled = !(fileOk && sedeOk && weekOk && invOk);
}

async function generateBalanceReport() {
  if (!balanceCtx) return;
  balanceCtx.sedeName = el('balanceSedeInput').value.trim() || balanceCtx.sedeName;
  balanceCtx.weekStart = el('balanceWeekStartInput').value;
  balanceCtx.weekEnd = el('balanceWeekEndInput').value;

  try { await balanceApi.saveClassification(balanceCtx.sedeName, collectLabelsToSave(balanceCtx)); }
  catch (err) { /* no bloquea el cálculo si la API todavía no responde */ }

  balanceCtx.prevWeekInvFinal = await resolvePrevWeekInvFinal(balanceCtx.sedeName, balanceCtx.weekStart);
  if (needsManualInvInicial(balanceCtx)) {
    balanceCtx.manualInvInicial = parseLocaleNumber(el('balanceInvInicialInput').value);
  }

  generateBalance(balanceCtx);
  renderBalanceResults();
  el('balanceResultsCard').classList.remove('hidden-block');
  el('balanceSaveBanner').classList.add('hidden-block');
  el('balanceResultsCard').scrollIntoView({ behavior: 'smooth' });
}

function fmtCOP(v) {
  if (v == null || isNaN(v)) return '$0';
  return '$' + Math.round(v).toLocaleString('es-CO');
}

function renderBalanceResults() {
  const b = balanceCtx.balance;
  const heroCls = b.utilidadBruta < 0 ? 'balance-neg' : (b.utilidadBruta > 0 ? 'balance-pos' : '');
  const warnings = balanceCtx.fileAWarnings;
  const invNote = b.invInicialFromChain
    ? 'Inventario Inicial tomado del historial de la semana anterior (encadenado automático).'
    : 'Inventario Inicial: valor escrito a mano (primera semana registrada para esta sede).';

  el('balanceResultsView').innerHTML = `
    <div class="balance-hero ${heroCls}">
      <div class="balance-hero-main">
        <div class="balance-hero-label">Margen</div>
        <div class="balance-hero-value">${fmtPct(b.margenPct)}</div>
      </div>
      <div class="balance-hero-sep"></div>
      <div class="balance-hero-secondary">
        <div class="balance-hero-label">Utilidad Bruta</div>
        <div class="balance-hero-value">${fmtCOP(b.utilidadBruta)}</div>
      </div>
    </div>
    <div class="balance-kpi-grid">
      <div class="balance-kpi"><div class="kpi-label">Total Ventas</div><div class="kpi-value">${fmtCOP(b.totalVentas)}</div></div>
      <div class="balance-kpi"><div class="kpi-label">Total Compras</div><div class="kpi-value">${fmtCOP(b.totalCompras)}</div></div>
      <div class="balance-kpi"><div class="kpi-label">Inventario Inicial</div><div class="kpi-value">${fmtCOP(b.invInicial)}</div></div>
      <div class="balance-kpi"><div class="kpi-label">Inventario Final</div><div class="kpi-value">${fmtCOP(b.invFinal)}</div></div>
      <div class="balance-kpi"><div class="kpi-label">CMV</div><div class="kpi-value">${fmtCOP(b.cmv)}</div></div>
    </div>
    <p class="hint">${escapeHtml(invNote)}</p>
    ${warnings.length ? `<div class="banner warn"><b>Avisos</b><ul>${warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>` : ''}
    ${renderBalanceSourcePreview(balanceCtx)}
  `;
}

// Vista previa (solo lectura) de la pestaña "Datos" del Excel exportado — para
// que el usuario revise, antes de descargar, de dónde sale cada valor del
// balance. Misma organización que la hoja exportada (ver groupBlocksIntoSections):
// cada balde junta primero su(s) base(s) y luego sus devoluciones, y muestra
// un solo "NETO" resaltado en amarillo (base menos devolución) — el ajuste
// real (si hace falta) se hace después, en Excel.
function renderBalanceBlockRows(block, uid, highlightSubtotal) {
  const itemRows = block.items.length
    ? block.items.map(it => `<tr class="cat-body-${uid}">
        <td class="left">${escapeHtml(it.producto)}</td>
        <td>${fmt(it.cantidad || 0)}</td>
        <td>${fmtCOP(it.valor || 0)}</td>
        <td>${fmtCOP(it.impuesto || 0)}</td>
        <td>${fmtCOP(it.neto || 0)}</td>
      </tr>`).join('')
    : '';
  const subtotalLabel = block.isDevolucion ? 'Subtotal (devolución)' : 'Subtotal';
  const subtotalCls = highlightSubtotal ? 'balance-used-cell' : '';
  return `<tr class="cat-row" onclick="toggleBalanceGroup('${uid}')"><td colspan="5"><span class="chev">▾</span>${escapeHtml(block.label)} <span class="badge">${block.items.length} producto(s)</span></td></tr>
    ${itemRows}
    <tr class="subtotal-row cat-body-${uid}">
      <td class="left">${subtotalLabel}</td><td></td>
      <td class="${subtotalCls}">${fmtCOP(block.valor)}</td>
      <td colspan="2"></td>
    </tr>`;
}

function renderBalanceSourcePreview(ctx) {
  const { sections, otros } = groupBlocksIntoSections(ctx.classifiedBlocks);

  const sectionsHtml = sections.map((section, si) => {
    const blocksHtml = section.members.map((block, bi) =>
      renderBalanceBlockRows(block, `bal${ctx.id}_${si}_${bi}`, !section.isNetted)).join('');
    const netoRow = section.isNetted ? `<tr class="subtotal-row">
      <td class="left">NETO</td><td></td>
      <td class="balance-used-cell">${fmtCOP(section.net)}</td>
      <td colspan="2"></td>
    </tr>` : '';
    return `<tr class="cat-row"><td colspan="5"><b>${escapeHtml(section.title)}</b></td></tr>${blocksHtml}${netoRow}`;
  }).join('');

  const otrosHtml = otros.length
    ? `<tr class="cat-row"><td colspan="5"><b>OTROS (inventario, transformaciones, no clasificados)</b></td></tr>` +
      otros.map((block, i) => renderBalanceBlockRows(block, `balOtros${ctx.id}_${i}`, block.type === 'inv_final' || block.type === 'inv_inicial')).join('')
    : '';

  return `
    <div class="balance-block-title">Datos usados para el balance</div>
    <p class="hint">Así queda la segunda pestaña del Excel descargado: cada balde junta su compra/venta con su devolución y resalta en amarillo el NETO que alimenta el balance. Si necesitas corregir algo, ábrelo en Excel y edítalo ahí: la primera pestaña se recalcula sola.</p>
    <div class="table-scroll" style="max-height:50vh">
      <table class="report">
        <thead><tr><th class="left">Producto</th><th>Cantidad</th><th>Valor</th><th>Impuesto</th><th>Neto</th></tr></thead>
        <tbody>${sectionsHtml}${otrosHtml}</tbody>
      </table>
    </div>`;
}

window.toggleBalanceGroup = function (uid) {
  const rows = document.querySelectorAll('.cat-body-' + uid); if (!rows.length) return;
  const nowHidden = !rows[0].classList.contains('hidden');
  rows.forEach(r => r.classList.toggle('hidden', nowHidden));
};

async function saveBalanceWeek() {
  if (!balanceCtx || !balanceCtx.balance) return;
  const banner = el('balanceSaveBanner');
  try {
    await balanceApi.saveWeek({
      sedeName: balanceCtx.sedeName,
      weekKey: balanceCtx.weekStart,
      weekStart: balanceCtx.weekStart,
      weekEnd: balanceCtx.weekEnd,
      inputs: { blocks: balanceCtx.classifiedBlocks.map(b => ({ label: b.label, valor: b.valor, bucket: b.bucket, side: b.side, isDevolucion: !!b.isDevolucion })) },
      computed: balanceCtx.balance
    });
    banner.className = 'banner info';
    banner.textContent = '✓ Semana guardada en el historial.';
    reportesWeeks = null; // fuerza recarga la próxima vez que se entre a Reportes
  } catch (err) {
    banner.className = 'banner error';
    banner.textContent = '⚠ No se pudo guardar: ' + err.message;
  }
  banner.classList.remove('hidden-block');
}

async function exportBalanceExcel() {
  if (!balanceCtx || !balanceCtx.balance) return;
  const buf = await exportBalanceToExcel(balanceCtx);
  downloadBlob(buf, `balance_${safeName(balanceCtx.sedeName)}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

async function downloadBalanceReport() {
  const banner = el('balanceSaveBanner');
  try {
    const [{ weeks }, diasResult, presResult, movResult, horasResult] = await Promise.all([
      balanceApi.getAllWeeks(),
      ventasApi.getAllDias().catch(() => ({ dias: [] })),
      ventasApi.getPresupuestos().catch(() => ({ presupuestos: [] })),
      movimientosApi.getAllWeeks().catch(() => ({ weeks: [] })),
      horasExtrasApi.getAllDias().catch(() => ({ dias: [] }))
    ]);
    const html = buildBalanceReportHtml(weeks, diasResult.dias || [], presResult.presupuestos || [], movResult.weeks || [], horasResult.dias || [], chartJsRawSource, {});
    downloadBlob(html, stampName('balance_comparativo'), 'text/html');
  } catch (err) {
    banner.className = 'banner error';
    banner.textContent = '⚠ No se pudo generar el informe comparativo: ' + err.message + ' (necesita conexión con el historial guardado).';
    banner.classList.remove('hidden-block');
  }
}

// ---------------- Reportes ----------------
let reportesWeeks = null; // filas crudas de balance_weeks (todas las sedes), cargadas una vez por visita
let chartReportesMargen, chartReportesUtilidad, chartReportesPresupuesto;
let reportesSelectedPeriods = null; // Set<periodKey> | null (null = todos los periodos disponibles)
// Mermas usa su PROPIO calendario de periodos (movimientos_weeks, distinto
// del de Balance/Ventas) — el botón "📅 Fechas" se reutiliza tal cual, pero
// necesita su propia selección para no mezclar periodos de una fuente con
// los de la otra (ver reportesActivePeriodsGet/Set más abajo).
let reportesMermasSelectedPeriods = null;
// Horas Extras también tiene su propio calendario (horas_extra_dias, día a día) — para poder ver quién hizo más horas extra en la semana elegida.
let reportesHorasSelectedPeriods = null;
// Selector de fechas EXACTAS (calendario Desde/Hasta) — UN SOLO par,
// compartido por las 5 sub-pestañas (Serie de tiempo/Comparativa/
// Presupuesto/Mermas/Horas Extras), a pedido explícito del usuario ("que
// funcionen todos los filtros para todos los reportes... deja uno solo que
// funcione para filtrar todos los reportes" — antes había dos pares
// distintos, uno compartido y otro propio de Horas Extras, que aunque solo
// se mostraba uno a la vez, el usuario lo seguía viendo como "duplicado").
// Acota el conjunto de días/semanas ANTES de agregar por semana/mes/año —
// los chips de "📅 Fechas" siguen funcionando dentro de ese rango.
let reportesFechaDesde = null, reportesFechaHasta = null;
// true si la semana [week_start, week_end] de una fila se TRASLAPA con el
// rango [desde, hasta] elegido (no exige que caiga completa adentro — una
// semana que arranca antes del rango pero sigue dentro cuenta igual).
function weekInRange(w, desde, hasta) {
  if (!desde && !hasta) return true;
  const ws = String(w.week_start).slice(0, 10), we = String(w.week_end).slice(0, 10);
  if (desde && we < desde) return false;
  if (hasta && ws > hasta) return false;
  return true;
}
function diaInRange(fecha, desde, hasta) {
  if (!desde && !hasta) return true;
  const f = String(fecha).slice(0, 10);
  return (!desde || f >= desde) && (!hasta || f <= hasta);
}
// Sub-vista activa del dashboard unificado: 'tiempo' | 'sedes' | 'ranking' | 'presupuesto'.
// "presupuesto" ignora el selector de métrica/granularidad (siempre es venta
// real del mes en curso contra la meta) — las otras 3 sí dependen de ellos.
let reportesSubView = 'tiempo';

async function loadReportesData() {
  el('reportesView').classList.add('hidden-block');
  el('reportesErrorBanner').classList.add('hidden-block');
  el('reportesLoadingHint').classList.remove('hidden-block');
  el('reportesLoadingHint').textContent = 'Cargando historial…';
  try {
    const { weeks, fromCache } = await balanceApi.getAllWeeks();
    reportesWeeks = weeks || [];
    if (!reportesWeeks.length) {
      el('reportesLoadingHint').textContent = 'Todavía no hay semanas guardadas en el historial.';
      return;
    }
    el('reportesLoadingHint').classList.toggle('hidden-block', !fromCache);
    if (fromCache) el('reportesLoadingHint').textContent = 'Mostrando el último historial disponible en este equipo (sin conexión con el servidor ahora mismo).';
    el('reportesView').classList.remove('hidden-block');
    el('reportesDownloadBtn').disabled = false;
    renderReportes();
  } catch (err) {
    el('reportesLoadingHint').classList.add('hidden-block');
    const b = el('reportesErrorBanner');
    b.classList.remove('hidden-block');
    b.innerHTML = '⚠ No se pudo cargar el historial: ' + escapeHtml(err.message);
    return;
  }

  // Ventas (ventas_dias) para el selector de métrica unificado — no bloquea
  // el render de Balance de arriba (es complementaria acá), pero se vuelve a
  // renderizar cuando llega para que la métrica "Ventas" quede disponible.
  if (!ventasAllDias) {
    try {
      const [diasResult, presResult] = await Promise.all([ventasApi.getAllDias(), ventasApi.getPresupuestos()]);
      ventasAllDias = diasResult.dias || [];
      ventasPresupuestos = presResult.presupuestos || [];
      renderReportes();
    } catch { /* silencioso: sin datos de ventas disponibles, el dashboard de Balance sigue funcionando igual */ }
  }

  // Tabla de Movimientos (mermas) para la sub-vista "📋 Mermas" — mismo
  // patrón silencioso que Ventas arriba: no bloquea el resto del dashboard.
  if (!movHistWeeks) {
    try {
      const { weeks } = await movimientosApi.getAllWeeks();
      movHistWeeks = weeks || [];
      renderReportes();
    } catch { /* silencioso: sin datos de mermas disponibles, el dashboard sigue funcionando igual */ }
  }

  // Horas Extras para la sub-vista "⏱ Horas Extras" — mismo patrón silencioso.
  if (!horasExtrasAllDias) {
    try {
      const { dias } = await horasExtrasApi.getAllDias();
      horasExtrasAllDias = dias || [];
      renderReportes();
    } catch { /* silencioso: sin datos de horas extra disponibles, el dashboard sigue funcionando igual */ }
  }
}

// Métricas disponibles en el dashboard unificado de Reportes > Balance: las
// dos que ya calculaba Balance (margen/utilidad, desde balance_weeks) más
// "venta" — a pedido explícito del usuario, esta NO sale del totalVentas de
// Balance (derivado del archivo de Movimiento), sino de la venta real
// guardada en ventas_dias (módulo Ventas) — mismo histórico que alimenta la
// pestaña Reportes > Presupuesto.
const REPORTES_METRIC_LABELS = { margenPct: 'Margen %', utilidadBruta: 'Utilidad Bruta', venta: 'Ventas' };

function renderReportes() {
  if (!reportesWeeks) return;
  const granularity = el('reportesGranularity').value;
  const metric = el('reportesMetrica').value;

  // Fechas exactas (Desde/Hasta) — acota ANTES de agregar por periodo, igual
  // que Horas Extras (ver weekInRange/diaInRange). Afecta Balance/Ventas acá
  // y Mermas en renderReportesMermasView — Horas Extras tiene su propio par
  // de fechas, no se toca desde acá.
  const baseWeeks = (reportesFechaDesde || reportesFechaHasta) ? reportesWeeks.filter(w => weekInRange(w, reportesFechaDesde, reportesFechaHasta)) : reportesWeeks;
  const baseVentaDias = (reportesFechaDesde || reportesFechaHasta) ? (ventasAllDias || []).filter(d => diaInRange(d.fecha, reportesFechaDesde, reportesFechaHasta)) : (ventasAllDias || []);
  const baseMovWeeks = (reportesFechaDesde || reportesFechaHasta) ? (movHistWeeks || []).filter(w => weekInRange(w, reportesFechaDesde, reportesFechaHasta)) : (movHistWeeks || []);

  const data = aggregateByPeriod(baseWeeks, granularity);
  window.__reportesData = data;

  const sedeSel = el('reportesSedeFilter');
  const prevSede = sedeSel.value;
  // Incluye también las sedes que SOLO tienen datos de Horas Extras (ej. una
  // sede sin Balance/Ventas/Mermas en el rango de fechas elegido) — si no,
  // el selector de sede no las mostraba y no se podía ver su acumulado por
  // esa sede específica.
  const allSedeNames = Array.from(new Set([...data.sedeNames, ...(baseVentaDias.map(d => d.sede_name)), ...(baseMovWeeks.map(w => w.sede_name)), ...((horasExtrasAllDias || []).map(r => r.sede_name))])).sort();
  sedeSel.innerHTML = '<option value="">Todas las sedes</option>' + allSedeNames.map(s => `<option>${escapeHtml(s)}</option>`).join('');
  if (allSedeNames.includes(prevSede)) sedeSel.value = prevSede;
  const sedeFilter = sedeSel.value;

  // Venta real (ventas_dias), mismo alcance de sede/granularidad. "Ventas"
  // usa su PROPIO calendario (llega al día, a diferencia de Balance que solo
  // tiene semanas ya cerradas) — por eso el listado de periodos a comparar
  // sale de ventaData cuando metric==='venta', y de data en cualquier otro caso.
  const ventaRows = sedeFilter ? baseVentaDias.filter(d => d.sede_name === sedeFilter) : baseVentaDias;
  const ventaData = aggregateVentByPeriod(ventaRows, granularity);

  const allPeriodKeys = metric === 'venta' ? ventaData.periodKeysSorted : data.periodKeysSorted;
  const periodLabelOf = (k) => metric === 'venta'
    ? ((ventaData.byPeriod.get(k) || [])[0]?.periodLabel || k)
    : ((data.byPeriod.get(k) || [])[0]?.periodLabel || k);
  // Mermas puebla el mismo popover con SU PROPIO calendario de periodos
  // (ver renderReportesMermasView) — no pisarlo aquí con los de Balance/Ventas.
  if (reportesSubView !== 'mermas' && reportesSubView !== 'horas') renderReportesPeriodChips(allPeriodKeys, periodLabelOf, granularity);
  const selectedSet = reportesSelectedPeriods || new Set(allPeriodKeys);
  const periodKeysInScope = allPeriodKeys.filter(k => selectedSet.has(k));

  const GRAN_LABEL = { week: 'semana', month: 'mes', year: 'año' };
  const lastPeriod = periodKeysInScope[periodKeysInScope.length - 1];
  // "Anterior" es el periodo previo DENTRO de lo seleccionado (filtro de
  // Fechas), no el periodo calendario inmediatamente anterior — si el
  // usuario elige puntualmente "agosto 2025" y "agosto 2026" (saltándose
  // todo lo del medio) para comparar año contra año, el crecimiento debe
  // salir de esos dos, no de agosto vs. julio 2026.
  const prevPeriod = periodKeysInScope.length > 1 ? periodKeysInScope[periodKeysInScope.length - 2] : null;

  const allPoints = Array.from(data.bySede.values()).flat().filter(p => !sedeFilter || p.sedeName === sedeFilter);
  const lastPoints = allPoints.filter(p => p.periodKey === lastPeriod);
  const lastVentasBalance = lastPoints.reduce((a, p) => a + p.totalVentas, 0);
  const lastUtilidad = lastPoints.reduce((a, p) => a + p.utilidadBruta, 0);
  const lastMargen = lastVentasBalance === 0 ? 0 : lastUtilidad / lastVentasBalance;
  const scopeUtilidad = allPoints.filter(p => periodKeysInScope.includes(p.periodKey)).reduce((a, p) => a + p.utilidadBruta, 0);

  const ventaLastPoints = Array.from(ventaData.bySede.values()).flat().filter(p => p.periodKey === lastPeriod);
  const ventaPrevPoints = prevPeriod ? Array.from(ventaData.bySede.values()).flat().filter(p => p.periodKey === prevPeriod) : [];
  const ventaLastValue = ventaLastPoints.reduce((a, p) => a + p.valorVenta, 0);
  const ventaPrevValue = ventaPrevPoints.reduce((a, p) => a + p.valorVenta, 0);
  const ventaCrecimiento = ventaPrevValue > 0 ? (ventaLastValue - ventaPrevValue) / ventaPrevValue : null;

  if (metric === 'venta') {
    el('reportesKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Sedes con historial</div><div class="kpi-value">${allSedeNames.length}</div></div>
      <div class="kpi-card"><div class="kpi-label">Días de venta guardados</div><div class="kpi-value">${baseVentaDias.length}</div></div>
      <div class="kpi-card kpi-pos"><div class="kpi-label">Ventas — último ${GRAN_LABEL[granularity]}</div><div class="kpi-value">${fmtCOP(ventaLastValue)}</div></div>
      <div class="kpi-card ${ventaCrecimiento == null ? '' : (ventaCrecimiento < 0 ? 'kpi-neg' : 'kpi-pos')}"><div class="kpi-label">Crecimiento vs. anterior</div><div class="kpi-value">${ventaCrecimiento == null ? 'n/d' : fmtPct(ventaCrecimiento)}</div></div>
      <div class="kpi-card ${lastMargen < 0 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">Margen (Balance) — mismo periodo</div><div class="kpi-value">${fmtPct(lastMargen)}</div></div>`;
  } else {
    el('reportesKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Sedes con historial</div><div class="kpi-value">${allSedeNames.length}</div></div>
      <div class="kpi-card"><div class="kpi-label">Semanas guardadas</div><div class="kpi-value">${baseWeeks.length}</div></div>
      <div class="kpi-card ${lastMargen < 0 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">Margen — último ${GRAN_LABEL[granularity]}</div><div class="kpi-value">${fmtPct(lastMargen)}</div></div>
      <div class="kpi-card ${lastUtilidad < 0 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">Utilidad — último ${GRAN_LABEL[granularity]}</div><div class="kpi-value">${fmtCOP(lastUtilidad)}</div></div>
      <div class="kpi-card ${scopeUtilidad < 0 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">Utilidad acumulada (periodos seleccionados)</div><div class="kpi-value">${fmtCOP(scopeUtilidad)}</div></div>`;
  }

  const ownDetailView = reportesSubView === 'presupuesto' || reportesSubView === 'mermas' || reportesSubView === 'horas';
  el('reportesDetalleWrap').classList.toggle('hidden-block', ownDetailView);
  if (reportesSubView === 'presupuesto') {
    renderReportesPresupuestoView(sedeFilter);
  } else if (reportesSubView === 'mermas') {
    renderReportesMermasView(sedeFilter, granularity);
  } else if (reportesSubView === 'horas') {
    renderReportesHorasView(sedeFilter, granularity);
  } else if (reportesSubView === 'sedes') {
    renderReportesSedesChart(metric, data, ventaData, sedeFilter, periodKeysInScope, periodLabelOf);
  } else {
    renderReportesTiempoChart(metric, data, ventaData, sedeFilter, periodKeysInScope, granularity, periodLabelOf);
  }
  if (!ownDetailView) renderReportesTable(metric, data, ventaData, sedeFilter, periodKeysInScope);
}

// Sub-pestañas DENTRO de "📋 Mermas" (a pedido del usuario, para no mostrar
// los 3 gráficos + tabla apilados a la vez): tiempo / sedes / bloques
// (bloques incluye también el drilldown de productos y "Detalle por
// periodo"). A diferencia de switchReportesSubView (las sub-vistas de
// arriba), acá el gráfico de cada panel se crea BAJO DEMANDA, solo cuando
// ese panel pasa a estar visible — nunca mientras está en display:none.
// (Un intento anterior creaba los 3 gráficos siempre y solo ocultaba el
// contenedor con CSS + un chart.resize() al mostrarlo, pero un canvas
// creado con su ancestro en display:none queda con tamaño 0 de forma
// permanente: ni el ResizeObserver interno de Chart.js ni un resize()
// manual lo corrigen después, porque en ese instante el elemento nunca
// tuvo layout real que medir. La única forma robusta es no construir el
// gráfico hasta que su panel ya esté en el DOM con tamaño real.)
let mermasSubView = 'tiempo';
function switchMermasSubView(view) {
  mermasSubView = view;
  document.querySelectorAll('#reportesMermasSubTabs .tab-btn').forEach(btn => btn.classList.toggle('tab-active', btn.dataset.mermasSubview === view));
  el('reportesMermasTiempoView').classList.toggle('hidden-block', view !== 'tiempo');
  el('reportesMermasSedesView').classList.toggle('hidden-block', view !== 'sedes');
  el('reportesMermasBloquesView').classList.toggle('hidden-block', view !== 'bloques');
  renderMermasActiveSubView();
}

function switchReportesSubView(view) {
  reportesSubView = view;
  document.querySelectorAll('#reportesSubViewTabs .tab-btn').forEach(btn => btn.classList.toggle('tab-active', btn.dataset.subview === view));
  el('reportesTiempoView').classList.toggle('hidden-block', view !== 'tiempo');
  el('reportesSedesView').classList.toggle('hidden-block', view !== 'sedes');
  el('reportesPresupuestoView').classList.toggle('hidden-block', view !== 'presupuesto');
  el('reportesMermasView').classList.toggle('hidden-block', view !== 'mermas');
  el('reportesHorasView').classList.toggle('hidden-block', view !== 'horas');
  // El selector Margen/Utilidad/Ventas solo aplica a Serie de tiempo y Comparativa entre sedes.
  el('reportesMetrica').classList.toggle('hidden-block', view === 'presupuesto' || view === 'mermas' || view === 'horas');
  if (reportesWeeks) renderReportes();
}

// Chips para elegir QUÉ periodos entran en la comparación (por defecto,
// todos). A pedido explícito del usuario: en "Mensual" debe poder elegir
// solo algunos meses; al dejar una sola semana seleccionada, el gráfico de
// tiempo hace drill-down a los días de esa semana (ver renderReportesCharts).
// Botón "📅 Fechas" con panel desplegable: casillas + "seleccionar todos" /
// "deseleccionar todos" — reemplaza la fila de chips (con muchas semanas se
// volvía una tira horizontal incómoda de recorrer).
// El botón "📅 Fechas" es UN SOLO popover compartido, pero su selección
// debe ir a una variable distinta según la sub-vista activa: Mermas tiene su
// propio calendario de periodos (movimientos_weeks), separado del de
// Balance/Ventas — mezclarlos en la misma Set rompería a ambos lados.
function reportesActivePeriodsGet() { return reportesSubView === 'mermas' ? reportesMermasSelectedPeriods : reportesSubView === 'horas' ? reportesHorasSelectedPeriods : reportesSelectedPeriods; }
function reportesActivePeriodsSet(v) { if (reportesSubView === 'mermas') reportesMermasSelectedPeriods = v; else if (reportesSubView === 'horas') reportesHorasSelectedPeriods = v; else reportesSelectedPeriods = v; }

function renderReportesPeriodChips(periodKeys, periodLabelOf, granularity) {
  const list = el('reportesPeriodList');
  list.innerHTML = periodKeys.slice().reverse().map(k => {
    const sel = reportesActivePeriodsGet();
    const checked = !sel || sel.has(k);
    return `<label><input type="checkbox" data-period="${escapeHtml(k)}" ${checked ? 'checked' : ''}> ${escapeHtml(periodLabelOf(k))}</label>`;
  }).join('');
  list.querySelectorAll('input[type=checkbox]').forEach(cb => {
    cb.addEventListener('change', () => {
      let sel = reportesActivePeriodsGet();
      if (!sel) { sel = new Set(periodKeys); reportesActivePeriodsSet(sel); }
      const k = cb.dataset.period;
      if (cb.checked) sel.add(k);
      else if (sel.size > 1) sel.delete(k); // no permitir dejar 0
      else cb.checked = true; // revertir: siempre debe quedar al menos 1 periodo
      if (sel.size === periodKeys.length) reportesActivePeriodsSet(null); // "todos" implícito
      renderReportes();
    });
  });

  const sel = reportesActivePeriodsGet();
  const n = sel ? sel.size : periodKeys.length;
  el('reportesPeriodBtn').textContent = n === periodKeys.length ? '📅 Fechas (todas)' : `📅 Fechas (${n})`;
  el('reportesPeriodHint').textContent = (granularity === 'week' && n === 1)
    ? '📅 Semana específica — "en el tiempo" muestra el detalle día a día (solo con la métrica Ventas).'
    : '';
}

function initPeriodPopover(btnId, popoverId, allBtnId, noneBtnId) {
  const btn = el(btnId), popover = el(popoverId);
  btn.addEventListener('click', (e) => { e.stopPropagation(); popover.classList.toggle('hidden-block'); });
  document.addEventListener('click', (e) => { if (!popover.contains(e.target) && e.target !== btn) popover.classList.add('hidden-block'); });
  el(allBtnId).addEventListener('click', () => {
    reportesActivePeriodsSet(null);
    popover.querySelectorAll('input[type=checkbox]').forEach(cb => { cb.checked = true; });
    renderReportes();
  });
  el(noneBtnId).addEventListener('click', () => {
    const boxes = Array.from(popover.querySelectorAll('input[type=checkbox]'));
    if (!boxes.length) return;
    reportesActivePeriodsSet(new Set([boxes[0].dataset.period])); // siempre queda al menos 1
    renderReportes();
  });
}

// Normaliza la métrica elegida a {seriesBySede} (Map sedeName -> Map
// periodKey -> valor) para que el resto del render sea el mismo sin importar
// si la fuente es balance_weeks o ventas_dias.
function reportesMetricSeries(metric, data, ventaData) {
  const seriesBySede = new Map();
  if (metric === 'venta') {
    ventaData.bySede.forEach((points, sedeName) => seriesBySede.set(sedeName, new Map(points.map(p => [p.periodKey, p.valorVenta]))));
  } else {
    data.bySede.forEach((points, sedeName) => seriesBySede.set(sedeName, new Map(points.map(p => [p.periodKey, p[metric]]))));
  }
  return { seriesBySede };
}

function renderReportesTiempoChart(metric, data, ventaData, sedeFilter, periodKeysInScope, granularity, periodLabelOf) {
  const palette = SEDE_PALETTE;
  const { seriesBySede } = reportesMetricSeries(metric, data, ventaData);
  const sedeNames = sedeFilter ? [sedeFilter] : Array.from(seriesBySede.keys());
  const metricLabel = REPORTES_METRIC_LABELS[metric];
  const isPercentMetric = metric === 'margenPct';
  const valueFmt = isPercentMetric ? fmtPct : fmtCOP;
  const singlePeriod = periodKeysInScope.length === 1 ? periodKeysInScope[0] : null;

  // ---- "... en el tiempo": drill-down a días cuando hay UNA sola semana
  // seleccionada y la métrica es Ventas (es la única con datos diarios reales) ----
  if (chartReportesMargen) chartReportesMargen.destroy();
  if (metric === 'venta' && granularity === 'week' && singlePeriod) {
    const dias = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(singlePeriod + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + i);
      dias.push(d.toISOString().slice(0, 10));
    }
    const rows = sedeFilter ? (ventasAllDias || []).filter(r => r.sede_name === sedeFilter) : (ventasAllDias || []);
    const datasets = sedeNames.map((sedeName, i) => {
      const byFecha = new Map(rows.filter(r => r.sede_name === sedeName).map(r => [String(r.fecha).slice(0, 10), Number(r.valor_venta)]));
      return { label: sedeName, data: dias.map(f => byFecha.has(f) ? byFecha.get(f) : null), borderColor: palette[i % palette.length], backgroundColor: palette[i % palette.length], spanGaps: true, tension: .25 };
    });
    const DIAS_SEMANA = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
    const diaLabels = dias.map(f => { const d = new Date(f + 'T00:00:00Z'); return DIAS_SEMANA[d.getUTCDay()] + ' ' + String(d.getUTCDate()).padStart(2, '0'); });
    const opts = dashboardChartOptions('Ventas por día — semana del ' + (periodLabelOf(singlePeriod) || singlePeriod), 'reportesView', valueFmt);
    opts.plugins.legend.display = datasets.length > 1;
    chartReportesMargen = new Chart(el('chartReportesMargen').getContext('2d'), { type: 'line', data: { labels: diaLabels, datasets }, options: opts });
  } else {
    const labels = periodKeysInScope.map(periodLabelOf);
    const tiempoDatasets = sedeNames.map((sedeName, i) => {
      const byPeriod = seriesBySede.get(sedeName) || new Map();
      return { label: sedeName, data: periodKeysInScope.map(k => byPeriod.has(k) ? byPeriod.get(k) : null), borderColor: palette[i % palette.length], backgroundColor: palette[i % palette.length], spanGaps: true, tension: .25 };
    });
    const tiempoOpts = dashboardChartOptions(metricLabel + ' en el tiempo', 'reportesView', valueFmt);
    tiempoOpts.plugins.legend.display = tiempoDatasets.length > 1;
    chartReportesMargen = new Chart(el('chartReportesMargen').getContext('2d'), { type: 'line', data: { labels, datasets: tiempoDatasets }, options: tiempoOpts });
  }
}

// "Comparativa entre sedes": suma (o margen ponderado) de los periodos
// seleccionados, ordenado de mayor a menor.
function renderReportesSedesChart(metric, data, ventaData, sedeFilter, periodKeysInScope, periodLabelOf) {
  const palette = SEDE_PALETTE;
  const { seriesBySede } = reportesMetricSeries(metric, data, ventaData);
  const sedeNames = sedeFilter ? [sedeFilter] : Array.from(seriesBySede.keys());
  const metricLabel = REPORTES_METRIC_LABELS[metric];
  const isPercentMetric = metric === 'margenPct';
  const valueFmt = isPercentMetric ? fmtPct : fmtCOP;
  const singlePeriod = periodKeysInScope.length === 1 ? periodKeysInScope[0] : null;

  if (chartReportesUtilidad) chartReportesUtilidad.destroy();
  let barPairs;
  if (isPercentMetric) {
    // Margen ponderado (utilidad total / venta total) — promediar el % de
    // cada periodo directamente sería matemáticamente incorrecto (mismo
    // criterio que aggregateByPeriod en balanceDashboardData.js).
    const rawPoints = Array.from(data.bySede.entries()).flatMap(([sedeName, points]) => points.filter(p => periodKeysInScope.includes(p.periodKey)).map(p => ({ ...p, sedeName })));
    barPairs = sedeNames.map(sedeName => {
      const pts = rawPoints.filter(p => p.sedeName === sedeName);
      const totalVentas = pts.reduce((a, p) => a + p.totalVentas, 0);
      const totalUtilidad = pts.reduce((a, p) => a + p.utilidadBruta, 0);
      return [sedeName, totalVentas === 0 ? 0 : totalUtilidad / totalVentas];
    });
  } else {
    barPairs = sedeNames.map(sedeName => {
      const byPeriod = seriesBySede.get(sedeName) || new Map();
      return [sedeName, periodKeysInScope.reduce((a, k) => a + (byPeriod.get(k) || 0), 0)];
    });
  }
  barPairs.sort((a, b) => b[1] - a[1]); // descendente: el mejor resultado primero (izquierda)
  const barLabels = barPairs.map(([s]) => s);
  const barValues = barPairs.map(([, v]) => v);
  // Un color por sede (no rojo/verde por signo, y el mismo color que en el
  // gráfico de tiempo) — el objetivo de este gráfico es distinguir SEDES
  // entre sí, no si el valor es positivo/negativo.
  const barColors = barLabels.map(sedeName => palette[sedeNames.indexOf(sedeName) % palette.length]);
  const scopeLabel = singlePeriod ? (periodLabelOf(singlePeriod) || singlePeriod) : periodKeysInScope.length + ' periodo(s) seleccionado(s)';
  // Barras verticales (indexAxis 'x', el default de dashboardChartOptions):
  // con 'y' (horizontal) el callback de tooltip de dashboardChartOptions lee
  // ctx.parsed.y, que en un bar horizontal es el índice de categoría (no el
  // valor) — mostraba el número equivocado al pasar el mouse.
  chartReportesUtilidad = new Chart(el('chartReportesUtilidad').getContext('2d'), {
    type: 'bar', data: { labels: barLabels, datasets: [{ data: barValues, backgroundColor: barColors, borderRadius: 6 }] },
    options: dashboardChartOptions(metricLabel + ' — ' + scopeLabel, 'reportesView', valueFmt)
  });
}

// "Presupuesto": a diferencia de las otras 2 sub-vistas, ignora el selector
// de métrica/granularidad/fechas — siempre es venta real del MES EN CURSO
// contra la meta que dio la empresa (ver computeProjection en
// src/ventas/ventasDashboardData.js), respetando solo el filtro de sede.
function renderReportesPresupuestoView(sedeFilter) {
  // La "Proyección de cierre" solo tiene sentido para el MES EN CURSO (no se
  // puede proyectar un mes ya cerrado) — si hay un rango de fechas exactas
  // elegido, se esconde esta sección y el histórico de abajo (que sí
  // respeta el rango) pasa a ser la respuesta. A pedido explícito del
  // usuario: antes el selector de fechas no afectaba Presupuesto en nada.
  const fechaFiltroActivo = Boolean(reportesFechaDesde || reportesFechaHasta);
  el('presupuestoMesActualSection').classList.toggle('hidden-block', fechaFiltroActivo);
  el('presupuestoFechaHint').classList.toggle('hidden-block', !fechaFiltroActivo);
  if (fechaFiltroActivo) { renderPresupuestoHistorico(sedeFilter); return; }

  const { anio, mes } = currentAnioMes();
  const mesPrefix = `${anio}-${String(mes).padStart(2, '0')}`;
  const diasDelMes = (ventasAllDias || []).filter(d => String(d.fecha).slice(0, 7) === mesPrefix);
  const sedesDelMes = (sedeFilter ? [sedeFilter] : Array.from(new Set(diasDelMes.map(d => d.sede_name)))).sort();

  const porSede = sedesDelMes.map(sedeName => {
    const proj = computeProjection(diasDelMes.filter(d => d.sede_name === sedeName), anio, mes);
    const presupuesto = Number((ventasPresupuestos || []).find(p => p.sede_name === sedeName && p.anio === anio && p.mes === mes)?.monto || 0);
    return { sedeName, proj, presupuesto };
  });

  const totalAcumulado = porSede.reduce((a, s) => a + (s.proj ? s.proj.acumulado : 0), 0);
  const totalProyeccion = porSede.reduce((a, s) => a + (s.proj ? s.proj.proyeccion : 0), 0);
  const totalPresupuesto = porSede.reduce((a, s) => a + s.presupuesto, 0);
  const pctProyectado = totalPresupuesto > 0 ? totalProyeccion / totalPresupuesto : null;
  const cumple = pctProyectado != null && pctProyectado >= 1;

  el('reportesPresupuestoKpiGrid').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Presupuesto del mes${sedeFilter ? '' : ' (total)'}</div><div class="kpi-value">${fmtCOP(totalPresupuesto)}</div></div>
    <div class="kpi-card"><div class="kpi-label">Acumulado del mes</div><div class="kpi-value">${fmtCOP(totalAcumulado)}</div></div>
    <div class="kpi-card ${pctProyectado == null ? '' : (cumple ? 'kpi-pos' : 'kpi-neg')}"><div class="kpi-label">Proyección de cierre</div><div class="kpi-value">${fmtCOP(totalProyeccion)}</div></div>
    <div class="kpi-card ${pctProyectado == null ? '' : (cumple ? 'kpi-pos' : 'kpi-neg')}"><div class="kpi-label">${pctProyectado == null ? 'Sin meta cargada' : (cumple ? '✓ Proyecta a CUMPLIR la meta' : '⚠ Proyecta a NO cumplir')}</div><div class="kpi-value">${pctProyectado == null ? '—' : fmtPct(pctProyectado)}</div></div>`;

  if (chartReportesPresupuesto) chartReportesPresupuesto.destroy();
  const acumPorSede = porSede.map(s => s.proj ? s.proj.acumulado : 0);
  const presPorSede = porSede.map(s => s.presupuesto);
  const opts = dashboardChartOptions('Acumulado vs. presupuesto — mes en curso', 'reportesView');
  opts.plugins.legend.display = true;
  chartReportesPresupuesto = new Chart(el('chartReportesPresupuesto').getContext('2d'), {
    type: 'bar',
    data: { labels: sedesDelMes, datasets: [
      { label: 'Acumulado del mes', data: acumPorSede, backgroundColor: dashVar('--dv-chart-pos', 'reportesView'), borderRadius: 6 },
      { label: 'Presupuesto', data: presPorSede, backgroundColor: dashVar('--dv-text-muted', 'reportesView'), borderRadius: 6 }
    ] },
    options: opts
  });

  el('reportesProyeccionTableBody').innerHTML = porSede.length ? porSede.map(s => {
    const pct = s.presupuesto > 0 && s.proj ? s.proj.proyeccion / s.presupuesto : null;
    const cls = pct == null ? '' : (pct >= 1 ? 'diff-zero' : (pct >= 0.9 ? '' : 'diff-neg'));
    return `<tr>
      <td class="left">${escapeHtml(s.sedeName)}</td>
      <td>${s.proj ? fmtCOP(s.proj.acumulado) : '—'}</td>
      <td>${s.proj ? fmtCOP(s.proj.proyeccion) : '—'}</td>
      <td>${s.presupuesto > 0 ? fmtCOP(s.presupuesto) : '—'}</td>
      <td class="${cls}">${pct == null ? '—' : fmtPct(pct)}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="5" class="left hint">Sin ventas del mes en curso todavía.</td></tr>';

  renderPresupuestoHistorico(sedeFilter);
}

// Histórico de cumplimiento (a pedido explícito del usuario: "quiero ver el
// cumplimiento del presupuesto del mes anterior... para comparar a través
// del tiempo por meses y años") — a diferencia de los KPI de arriba (que son
// SIEMPRE el mes en curso, con proyección porque todavía no cierra), esto
// mira los meses YA CERRADOS: venta real (no proyectada) contra la meta que
// se cargó ese mes. Solo entran meses con presupuesto cargado (sin meta no
// hay nada que evaluar) y se excluye el mes en curso (todavía no cierra,
// compararlo con venta parcial contra la meta completa sería injusto/falso).
let chartPresupuestoHistorico;
function renderPresupuestoHistorico(sedeFilter) {
  const { anio: curAnio, mes: curMes } = currentAnioMes();
  const curKey = `${curAnio}-${String(curMes).padStart(2, '0')}`;

  // Por SEDE, no combinado — a pedido explícito del usuario ("el
  // cumplimiento... de cada punto, no en general"): antes, con "Todas las
  // sedes" elegido, se sumaban todas las sedes en un solo número por mes.
  const ventaRows = sedeFilter ? (ventasAllDias || []).filter(d => d.sede_name === sedeFilter) : (ventasAllDias || []);
  const presRows = sedeFilter ? (ventasPresupuestos || []).filter(p => p.sede_name === sedeFilter) : (ventasPresupuestos || []);
  const sedesEnAlcance = (sedeFilter ? [sedeFilter] : Array.from(new Set([...ventaRows.map(d => d.sede_name), ...presRows.map(p => p.sede_name)]))).sort();

  const ventaByKey = new Map(); // "sede|YYYY-MM" -> venta real
  ventaRows.forEach(d => {
    const mes = String(d.fecha).slice(0, 7);
    const key = d.sede_name + '|' + mes;
    ventaByKey.set(key, (ventaByKey.get(key) || 0) + (Number(d.valor_venta) || 0));
  });
  const presByKey = new Map(); // "sede|YYYY-MM" -> presupuesto
  presRows.forEach(p => {
    const mes = `${p.anio}-${String(p.mes).padStart(2, '0')}`;
    const key = p.sede_name + '|' + mes;
    presByKey.set(key, (presByKey.get(key) || 0) + (Number(p.monto) || 0));
  });

  // Meses con meta cargada, excluyendo el mes en curso (todavía no cierra) —
  // y, si hay un rango de fechas exacto elegido, acotado a ese rango además.
  const mesRange = (reportesFechaDesde || reportesFechaHasta)
    ? { start: reportesFechaDesde ? reportesFechaDesde.slice(0, 7) : '0000-01', end: reportesFechaHasta ? reportesFechaHasta.slice(0, 7) : '9999-12' }
    : null;
  const allMonthKeys = Array.from(new Set(Array.from(presByKey.keys()).map(k => k.split('|')[1])))
    .filter(k => k < curKey && (!mesRange || (k >= mesRange.start && k <= mesRange.end)))
    .sort();

  const rows = [];
  allMonthKeys.forEach(mes => {
    sedesEnAlcance.forEach(sedeName => {
      const key = sedeName + '|' + mes;
      const presupuesto = presByKey.get(key) || 0;
      if (presupuesto <= 0) return; // sin meta cargada esa sede ese mes — nada que evaluar
      const ventaReal = ventaByKey.get(key) || 0;
      const pct = ventaReal / presupuesto;
      rows.push({ sedeName, periodKey: mes, periodLabel: ventaMonthLabel(mes, 'month'), ventaReal, presupuesto, pct, cumple: pct >= 1 });
    });
  });
  rows.sort((a, b) => (a.periodKey === b.periodKey ? a.sedeName.localeCompare(b.sedeName) : (a.periodKey < b.periodKey ? -1 : 1)));

  el('presupuestoHistoricoTableBody').innerHTML = rows.length ? rows.slice().reverse().map(r => {
    const cls = r.cumple ? 'diff-zero' : 'diff-neg';
    return `<tr><td class="left">${escapeHtml(r.sedeName)}</td><td class="left">${escapeHtml(r.periodLabel)}</td><td>${fmtCOP(r.ventaReal)}</td><td>${fmtCOP(r.presupuesto)}</td><td class="${cls}">${fmtPct(r.pct)}</td><td>${r.cumple ? '✓ Cumplió' : '✗ No cumplió'}</td></tr>`;
  }).join('') : '<tr><td colspan="6" class="left hint">Todavía no hay un mes cerrado con presupuesto cargado' + (mesRange ? ' en el rango de fechas elegido' : '') + '.</td></tr>';

  // Gráfico: una serie por sede (barras agrupadas por mes) si hay más de una
  // sede en el alcance; si hay solo una (o está filtrado a una), una sola serie.
  if (chartPresupuestoHistorico) chartPresupuestoHistorico.destroy();
  const labels = allMonthKeys.map(k => ventaMonthLabel(k, 'month'));
  const rowsByKey = new Map(rows.map(r => [r.sedeName + '|' + r.periodKey, r]));
  const datasets = sedesEnAlcance.map((sedeName, i) => ({
    label: sedeName,
    data: allMonthKeys.map(mes => {
      const r = rowsByKey.get(sedeName + '|' + mes);
      return r ? Math.round(r.pct * 1000) / 10 : null;
    }),
    backgroundColor: SEDE_PALETTE[i % SEDE_PALETTE.length],
    borderRadius: 6
  }));
  const histOpts = dashboardChartOptions(['% de cumplimiento del presupuesto por mes' + (sedeFilter ? ' — ' + sedeFilter : ' — por sede'), 'Meta = 100%'], 'reportesView', v => fmtPct(v / 100));
  histOpts.plugins.legend.display = sedesEnAlcance.length > 1;
  chartPresupuestoHistorico = new Chart(el('chartPresupuestoHistorico').getContext('2d'), {
    type: 'bar',
    data: { labels, datasets },
    options: histOpts
  });

  const byYear = new Map();
  rows.forEach(r => {
    const y = r.periodKey.slice(0, 4);
    if (!byYear.has(y)) byYear.set(y, { meses: 0, ventaReal: 0, presupuesto: 0 });
    const acc = byYear.get(y);
    acc.meses += 1; acc.ventaReal += r.ventaReal; acc.presupuesto += r.presupuesto;
  });
  const years = Array.from(byYear.keys()).sort().reverse();
  el('presupuestoAnualTableBody').innerHTML = years.length ? years.map(y => {
    const acc = byYear.get(y);
    const pct = acc.presupuesto > 0 ? acc.ventaReal / acc.presupuesto : null;
    const cumple = pct != null && pct >= 1;
    const cls = pct == null ? '' : (cumple ? 'diff-zero' : 'diff-neg');
    return `<tr><td class="left">${y}</td><td>${acc.meses}</td><td>${fmtCOP(acc.ventaReal)}</td><td>${acc.presupuesto > 0 ? fmtCOP(acc.presupuesto) : '—'}</td><td class="${cls}">${pct == null ? '—' : fmtPct(pct)}</td><td>${pct == null ? '—' : (cumple ? '✓ Cumplió' : '✗ No cumplió')}</td></tr>`;
  }).join('') : '<tr><td colspan="6" class="left hint">Todavía no hay años con meses cerrados.</td></tr>';
}

function renderReportesTable(metric, data, ventaData, sedeFilter, periodKeysInScope) {
  let rows;
  if (metric === 'venta') {
    // Ventas reales no traen Utilidad/Margen propios (esos son de Balance) —
    // se muestran en blanco en vez de inventar un cruce que no corresponde.
    rows = Array.from(ventaData.bySede.entries()).flatMap(([sedeName, points]) =>
      points.map(p => ({ sedeName, periodKey: p.periodKey, periodLabel: p.periodLabel, totalVentas: p.valorVenta, utilidadBruta: null, margenPct: null })));
  } else {
    rows = Array.from(data.bySede.values()).flat();
  }
  if (sedeFilter) rows = rows.filter(r => r.sedeName === sedeFilter);
  rows = rows.filter(r => periodKeysInScope.includes(r.periodKey));
  rows = rows.slice().sort((a, b) => (a.periodKey < b.periodKey ? 1 : -1));
  el('reportesTableBody').innerHTML = rows.map(r => {
    const cls = r.utilidadBruta == null ? '' : (r.utilidadBruta < 0 ? 'diff-neg' : (Math.abs(r.utilidadBruta) < 0.01 ? 'diff-zero' : ''));
    return `<tr><td class="left">${escapeHtml(r.sedeName)}</td><td class="left">${escapeHtml(r.periodLabel)}</td><td>${fmtCOP(r.totalVentas)}</td><td class="${cls}">${r.utilidadBruta == null ? '—' : fmtCOP(r.utilidadBruta)}</td><td>${r.margenPct == null ? '—' : fmtPct(r.margenPct)}</td></tr>`;
  }).join('') || '<tr><td colspan="5" class="left hint">Sin datos para este filtro.</td></tr>';
}

// Vuelve a pedir todo el historial a la API en vez de usar lo que ya está en
// memoria (reportesWeeks/ventasAllDias/movHistWeeks/horasExtrasAllDias) —
// si el usuario acaba de cargar algo nuevo desde otra pantalla sin volver a
// entrar a Informes, esas variables podían quedar desactualizadas y el
// informe descargado no reflejaba lo último guardado.
async function downloadReportesReport(initialView) {
  if (!reportesWeeks) return;
  const btn = el('reportesDownloadBtn');
  const originalText = btn.textContent;
  const errBanner = el('reportesErrorBanner');
  errBanner.classList.add('hidden-block');
  btn.disabled = true; btn.textContent = 'Generando…';
  try {
    // Sin .catch() a un respaldo viejo: si alguna de estas falla, es mejor
    // que la descarga falle con un aviso claro que entregar un informe que
    // "parece" generado pero le falta lo más reciente (ver caso real: PDF de
    // Horas Extras recién cargado que no aparecía en el informe descargado,
    // porque un fallo de red puntual caía en el respaldo en memoria —
    // posiblemente de antes de la carga — sin que se notara).
    const [{ weeks }, diasResult, presResult, movResult, horasResult] = await Promise.all([
      balanceApi.getAllWeeks(),
      ventasApi.getAllDias(),
      ventasApi.getPresupuestos(),
      movimientosApi.getAllWeeks(),
      horasExtrasApi.getAllDias()
    ]);
    reportesWeeks = weeks || reportesWeeks;
    const html = buildBalanceReportHtml(reportesWeeks, diasResult.dias || [], presResult.presupuestos || [], movResult.weeks || [], horasResult.dias || [], chartJsRawSource, { initialView: typeof initialView === 'string' ? initialView : reportesSubView, appBuild: APP_BUILD });
    downloadBlob(html, stampName('reportes_brangus'), 'text/html');
  } catch (err) {
    errBanner.classList.remove('hidden-block');
    errBanner.innerHTML = '⚠ No se pudo generar el informe con los datos más recientes del servidor (' + escapeHtml(err.message) + '). Vuelve a intentarlo — así se evita descargar un informe incompleto.';
  } finally {
    btn.disabled = false; btn.textContent = originalText;
  }
}

// ---------------- Reportes: tipo Balance vs Tabla de Movimientos ----------------
let reportesType = 'balance';
function switchReportesType(type) {
  reportesType = type;
  el('reportesTypeBalanceBtn').classList.toggle('tab-active', type === 'balance');
  el('reportesTypeHorasPlantaBtn').classList.toggle('tab-active', type === 'horasPlanta');
  el('reportesTypeMovimientosBtn').classList.toggle('tab-active', type === 'movimientos');
  el('reportesTypeAuditoriasBtn').classList.toggle('tab-active', type === 'auditorias');
  el('reportesTypeVentasBtn').classList.toggle('tab-active', type === 'ventas');
  el('reportesTypeUsuariosBtn').classList.toggle('tab-active', type === 'usuarios');
  el('reportesCard').classList.toggle('hidden-block', type !== 'balance');
  el('reportesHorasPlantaCard').classList.toggle('hidden-block', type !== 'horasPlanta');
  el('reportesMovCard').classList.toggle('hidden-block', type !== 'movimientos');
  el('reportesAudCard').classList.toggle('hidden-block', type !== 'auditorias');
  el('reportesVentCard').classList.toggle('hidden-block', type !== 'ventas');
  el('reportesUsuariosCard').classList.toggle('hidden-block', type !== 'usuarios');
  if (type === 'auditorias' && !audHistAudits) loadAudReportesData();
  if (type === 'ventas' && !ventasAllDias) loadVentReportesData();
  if (type === 'horasPlanta' && !horasPlantaAllDias) loadHorasPlantaReportesData();
  // "En línea" solo se refresca sola mientras esta pestaña está abierta — al
  // salir se detiene el polling (evita llamadas de fondo innecesarias).
  if (type === 'usuarios') { loadUsuariosReportesData(); startUsuariosAutoRefresh(); } else { stopUsuariosAutoRefresh(); }
}

// ---------------- Reportes de Tabla de Movimientos ----------------
let movHistWeeks = null;    // filas crudas de movimientos_weeks (todas las sedes)
let chartMovDiferencia, chartMovSedes, chartMovBloques;
let movBloqueFilter = ''; // '' = todos los bloques sumados (comportamiento de siempre)

// Carga de Tabla de Movimientos (una o varias sedes a la vez, igual que
// Ventas Diarias) — a diferencia de Ventas, la fecha de la semana no viene
// clara en el archivo (ver scripts/import_movimientos_history.cjs), así que
// se adivina con guessWeekFromText pero SIEMPRE queda editable antes de guardar.
function createMovUploader(ids, onSaved) {
  let entries = []; // { fileName, sedeName, weekStart, weekEnd, parsed, error }
  let cachedSedeNames = null;

  async function knownSedeNames() {
    if (movHistWeeks && movHistWeeks.length) return Array.from(new Set(movHistWeeks.map(w => w.sede_name)));
    if (!cachedSedeNames) {
      try {
        const { sedes } = await movimientosApi.getSedesConHistorial();
        cachedSedeNames = (sedes || []).map(s => s.sede_name);
      } catch { cachedSedeNames = []; }
    }
    return cachedSedeNames;
  }

  function render() {
    el(ids.filesList).innerHTML = entries.map((e, i) => {
      if (e.error) {
        return `<div class="vent-file-row vent-file-error">
          <div class="vent-file-name">${escapeHtml(e.fileName)}</div>
          <div class="vent-file-summary">⚠ ${escapeHtml(e.error)}</div>
          <button type="button" class="btn-tiny" data-remove="${i}">Quitar</button>
        </div>`;
      }
      const pctGlobal = e.parsed.totalDisponible === 0 ? 0 : e.parsed.totalDiferencia / e.parsed.totalDisponible;
      return `<div class="vent-file-row">
        <div class="vent-file-name">${escapeHtml(e.fileName)}</div>
        <input type="text" data-sede-idx="${i}" value="${escapeHtml(e.sedeName)}" placeholder="Sede">
        <input type="date" data-start-idx="${i}" value="${e.weekStart || ''}" title="Semana — inicio">
        <input type="date" data-end-idx="${i}" value="${e.weekEnd || ''}" title="Semana — fin">
        <div class="vent-file-summary">${e.parsed.byCategory.size} bloques · Disponible ${fmt(e.parsed.totalDisponible)} · Diferencia ${fmt(e.parsed.totalDiferencia)} KL (${fmtPct(pctGlobal)})</div>
        <button type="button" class="btn-tiny" data-remove="${i}">Quitar</button>
      </div>`;
    }).join('') || '<p class="hint">No hay archivos cargados.</p>';
    el(ids.filesList).querySelectorAll('input[data-sede-idx]').forEach(inp => {
      inp.addEventListener('input', () => { entries[+inp.dataset.sedeIdx].sedeName = inp.value.trim(); });
    });
    el(ids.filesList).querySelectorAll('input[data-start-idx]').forEach(inp => {
      inp.addEventListener('input', () => { entries[+inp.dataset.startIdx].weekStart = inp.value; });
    });
    el(ids.filesList).querySelectorAll('input[data-end-idx]').forEach(inp => {
      inp.addEventListener('input', () => { entries[+inp.dataset.endIdx].weekEnd = inp.value; });
    });
    el(ids.filesList).querySelectorAll('button[data-remove]').forEach(btn => {
      btn.addEventListener('click', () => { entries.splice(+btn.dataset.remove, 1); render(); });
    });
    el(ids.previewCard).classList.toggle('hidden-block', entries.length === 0);
  }

  function handleFiles(files) {
    el(ids.errorBanner).classList.add('hidden-block');
    let pending = files.length;
    files.forEach(file => {
      if (!/\.(xlsx|xls)$/i.test(file.name)) {
        entries.push({ fileName: file.name, error: `"${file.name}" no es .xlsx ni .xls.` });
        if (--pending === 0) render();
        return;
      }
      const reader = new FileReader();
      reader.onload = async (ev) => {
        try {
          const wb = XLSX.read(new Uint8Array(ev.target.result), { type: 'array' });
          const sheetName = wb.SheetNames[0];
          const ws = wb.Sheets[sheetName];
          const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
          const rawGuess = guessSedeName(file.name.replace(/\b(tabla|movimientos?|por|producto)\b/gi, '').trim() || file.name);
          const names = await knownSedeNames();
          const contentGuess = guessSedeFromVentasRows(rows, names); // mismo cruce contra sedes conocidas, ver ventasFileParse.js
          const sedeName = contentGuess || matchKnownSede(rawGuess, names) || rawGuess;
          const parsed = parseFinalMovimientosFile(rows, sedeName);
          if (!parsed) {
            entries.push({ fileName: file.name, error: 'No se encontraron las columnas "Disponible"/"Diferencia KL" en este archivo — debe ser el Excel ya generado por la herramienta (ya editado/corregido).' });
          } else {
            const week = guessWeekFromText(sheetName) || guessWeekFromText(file.name);
            entries.push({ fileName: file.name, sedeName, weekStart: week ? week.weekStart : '', weekEnd: week ? week.weekEnd : '', parsed });
          }
        } catch (err) {
          entries.push({ fileName: file.name, error: 'No se pudo leer el archivo: ' + err.message });
        }
        if (--pending === 0) render();
      };
      reader.readAsArrayBuffer(file);
    });
  }

  async function saveAll() {
    const valid = entries.filter(e => !e.error && e.sedeName && e.weekStart);
    const banner = el(ids.saveBanner);
    if (!valid.length) {
      banner.className = 'banner error'; banner.classList.remove('hidden-block');
      banner.textContent = '⚠ No hay archivos listos para guardar (revisa que cada fila tenga sede y fecha de inicio de semana).';
      return;
    }
    const btn = el(ids.saveBtn);
    const originalText = btn.textContent;
    btn.disabled = true;
    for (let i = 0; i < valid.length; i++) {
      const e = valid[i];
      btn.textContent = `Guardando ${i + 1}/${valid.length}…`;
      banner.className = 'banner info'; banner.classList.remove('hidden-block');
      banner.textContent = `Guardando ${i + 1} de ${valid.length}: ${e.sedeName} (semana del ${e.weekStart})…`;
      try {
        const computed = {
          totalDisponible: e.parsed.totalDisponible,
          totalDiferencia: e.parsed.totalDiferencia,
          totalProductosNeg: e.parsed.totalProductosNeg,
          byCategory: Array.from(e.parsed.byCategory.entries()).map(([category, v]) => ({ category, ...v })),
          allProductRows: e.parsed.allProductRows // para el detalle de productos por bloque en el histórico
        };
        await movimientosApi.saveWeek({ sedeName: e.sedeName, weekKey: e.weekStart, weekStart: e.weekStart, weekEnd: e.weekEnd || null, computed });
      } catch (err) {
        btn.disabled = false; btn.textContent = originalText;
        banner.className = 'banner error';
        banner.textContent = `⚠ Error guardando ${e.sedeName}: ${err.message}`;
        return;
      }
    }
    btn.disabled = false; btn.textContent = originalText;
    banner.className = 'banner info';
    banner.textContent = `✓ ${valid.length} semana(s) guardada(s) en el historial.`;
    entries = [];
    render();
    movHistWeeks = null; // fuerza recarga
    if (onSaved) await onSaved();
  }

  return { handleFiles, saveAll };
}

const movUploader = createMovUploader({
  errorBanner: 'movErrorBanner', previewCard: 'movPreviewCard', filesList: 'movFilesList',
  saveBtn: 'movSaveWeekBtn', saveBanner: 'movSaveBanner'
}, async () => {
  try {
    const { weeks } = await movimientosApi.getAllWeeks();
    movHistWeeks = weeks || [];
  } catch { /* silencioso: el histórico se refresca solo la próxima vez que cargue */ }
  if (reportesWeeks) renderReportes(); // refresca la sub-vista "📋 Mermas" si está unificada y visible
});

// Valor a graficar/tabular para un punto ya agregado: el total (todos los
// bloques sumados) o un bloque específico — ver selector "Bloque" agregado
// a pedido explícito del usuario para comparar Finas/Pulpas/Segundas/...
// entre sedes y en el tiempo, no solo el total de mermas.
function movMetricFor(point) {
  if (!movBloqueFilter) return { disponible: point.disponible, diferenciaKL: point.diferenciaKL, pctDiferencia: point.pctDiferencia };
  const b = (point.byBloque || []).find(x => x.bloque === movBloqueFilter);
  return b ? { disponible: b.disponible, diferenciaKL: b.diferenciaKL, pctDiferencia: b.pctDiferencia } : { disponible: 0, diferenciaKL: 0, pctDiferencia: 0 };
}

// Sub-vista "📋 Mermas" del dashboard unificado de Reportes > Balance —
// unificada junto a Margen/Utilidad/Ventas/Presupuesto a pedido explícito
// del usuario (antes vivía en su propia pestaña "Tabla de Movimientos",
// que ahora solo sirve para cargar archivos). Respeta el filtro de sede y
// la granularidad compartidos (semana/mes/año); ignora el selector de
// "Métrica" (no aplica a mermas) y tiene su propio selector de "Bloque".
// El popover "📅 Fechas" SÍ aplica acá — usa su propio calendario de
// periodos (movimientos_weeks, ver reportesMermasSelectedPeriods) en vez
// del de Balance/Ventas, porque las semanas guardadas no son las mismas.
// Estado de la última llamada a renderReportesMermasView, para poder
// re-renderizar SOLO el gráfico de la sub-pestaña activa cuando el usuario
// cambia de tiempo/sedes/bloques (ver renderMermasActiveSubView) sin volver
// a agregar los datos desde cero.
let mermasCurrentData = null, mermasCurrentSedeFilter = '', mermasCurrentLastPeriod = null, mermasCurrentGranLabel = '', mermasCurrentPeriodKeysInScope = null;

function renderReportesMermasView(sedeFilter, granularity) {
  if (!movHistWeeks || !movHistWeeks.length) return;
  const baseMovWeeks = (reportesFechaDesde || reportesFechaHasta) ? movHistWeeks.filter(w => weekInRange(w, reportesFechaDesde, reportesFechaHasta)) : movHistWeeks;
  const data = aggregateMovByPeriod(baseMovWeeks, granularity);

  const bloqueSel = el('reportesMermasBloque');
  if (bloqueSel.options.length <= 1) {
    bloqueSel.innerHTML = '<option value="">Todos los bloques</option>' + BLOQUES_CANONICOS.map(b => `<option>${escapeHtml(b)}</option>`).join('');
  }
  bloqueSel.value = movBloqueFilter;

  const periodLabelOf = (k) => (data.byPeriod.get(k) || [])[0]?.periodLabel || k;
  renderReportesPeriodChips(data.periodKeysSorted, periodLabelOf, granularity);
  const selectedSet = reportesMermasSelectedPeriods || new Set(data.periodKeysSorted);
  const periodKeysInScope = data.periodKeysSorted.filter(k => selectedSet.has(k));

  const allPoints = Array.from(data.bySede.values()).flat().filter(p => !sedeFilter || p.sedeName === sedeFilter);
  const lastPeriod = periodKeysInScope[periodKeysInScope.length - 1];
  const lastPoints = allPoints.filter(p => p.periodKey === lastPeriod);
  const lastMetrics = lastPoints.map(movMetricFor);
  const lastDisponible = lastMetrics.reduce((a, m) => a + m.disponible, 0);
  const lastDiferencia = lastMetrics.reduce((a, m) => a + m.diferenciaKL, 0);
  const lastPct = lastDisponible === 0 ? 0 : lastDiferencia / lastDisponible;
  const GRAN_LABEL = { week: 'semana', month: 'mes', year: 'año' };
  const bloqueLabel = movBloqueFilter ? ' — ' + movBloqueFilter : '';
  el('reportesMermasKpiGrid').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Sedes con historial</div><div class="kpi-value">${data.sedeNames.length}</div></div>
    <div class="kpi-card"><div class="kpi-label">Semanas guardadas</div><div class="kpi-value">${baseMovWeeks.length}</div></div>
    <div class="kpi-card ${lastDiferencia < 0 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">Diferencia KL — último ${GRAN_LABEL[granularity]}${bloqueLabel}</div><div class="kpi-value">${fmt(lastDiferencia)}</div></div>
    <div class="kpi-card ${lastDiferencia < 0 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">% Diferencia — último ${GRAN_LABEL[granularity]}${bloqueLabel}</div><div class="kpi-value">${fmtPct(lastPct)}</div></div>`;

  mermasCurrentData = data;
  mermasCurrentSedeFilter = sedeFilter;
  mermasCurrentLastPeriod = lastPeriod;
  mermasCurrentGranLabel = GRAN_LABEL[granularity];
  mermasCurrentPeriodKeysInScope = periodKeysInScope;
  renderMermasActiveSubView();
  renderMermasTable(data, sedeFilter);
}

// Renderiza SOLO el gráfico de la sub-pestaña actualmente visible
// (mermasSubView) — nunca los 3 a la vez. Un gráfico de Chart.js creado con
// su canvas en display:none queda con tamaño 0 para siempre (no se corrige
// solo, ni con resize(), al mostrarse después); la única forma robusta de
// evitarlo es no crearlo mientras está oculto. Se llama tanto al cambiar de
// filtro/granularidad (renderReportesMermasView) como al cambiar de
// sub-pestaña (switchMermasSubView), en ambos casos con el panel destino ya
// visible en el DOM.
function renderMermasActiveSubView() {
  if (!mermasCurrentData) return;
  if (mermasSubView === 'sedes') renderMermasSedesChart(mermasCurrentData, mermasCurrentSedeFilter, mermasCurrentPeriodKeysInScope);
  else if (mermasSubView === 'bloques') renderMermasBloquesChart(mermasCurrentData, mermasCurrentSedeFilter, mermasCurrentLastPeriod, mermasCurrentGranLabel);
  else renderMermasTiempoChart(mermasCurrentData, mermasCurrentSedeFilter, mermasCurrentPeriodKeysInScope);
}

function renderMermasTiempoChart(data, sedeFilter, periodKeysInScope) {
  const series = sedeFilter ? [[sedeFilter, data.bySede.get(sedeFilter) || []]] : Array.from(data.bySede.entries());
  const labels = periodKeysInScope.map(k => (data.byPeriod.get(k) || [])[0]?.periodLabel || k);
  const palette = SEDE_PALETTE;
  const metricLabel = movBloqueFilter ? 'Diferencia KL' + ' — ' + movBloqueFilter : 'Diferencia KL';

  if (chartMovDiferencia) chartMovDiferencia.destroy();
  const diffDatasets = series.map(([sedeName, points], i) => {
    const byPeriod = new Map(points.map(p => [p.periodKey, movMetricFor(p).diferenciaKL]));
    return { label: sedeName, data: periodKeysInScope.map(k => byPeriod.has(k) ? byPeriod.get(k) : null), borderColor: palette[i % palette.length], backgroundColor: palette[i % palette.length], spanGaps: true, tension: .25 };
  });
  const diffOpts = dashboardChartOptions(metricLabel + ' en el tiempo', 'reportesView');
  diffOpts.plugins.legend.display = series.length > 1;
  chartMovDiferencia = new Chart(el('chartReportesMermasTiempo').getContext('2d'), { type: 'line', data: { labels, datasets: diffDatasets }, options: diffOpts });
}

function renderMermasSedesChart(data, sedeFilter, periodKeysInScope) {
  const series = sedeFilter ? [[sedeFilter, data.bySede.get(sedeFilter) || []]] : Array.from(data.bySede.entries());
  const metricLabel = movBloqueFilter ? 'Diferencia KL' + ' — ' + movBloqueFilter : 'Diferencia KL';
  const scopeSet = new Set(periodKeysInScope);

  if (chartMovSedes) chartMovSedes.destroy();
  const diffBySede = series.map(([sedeName, points]) => [sedeName, points.filter(p => scopeSet.has(p.periodKey)).reduce((a, p) => a + movMetricFor(p).diferenciaKL, 0)]);
  const sedeLabels = diffBySede.map(([s]) => s), sedeValues = diffBySede.map(([, v]) => v);
  // Todas las barras crecen hacia arriba desde cero (magnitud del faltante/
  // sobrante) en vez de que las negativas cuelguen hacia abajo del eje — el
  // usuario lo veía como "barras al revés". El signo se sigue distinguiendo
  // por color (rojo = faltante) y el tooltip muestra el valor real con signo.
  const sedesOpts = dashboardChartOptions(metricLabel + ' acumulada por sede', 'reportesView');
  sedesOpts.plugins.tooltip = { callbacks: { label: (ctx) => fmt(sedeValues[ctx.dataIndex]) } };
  chartMovSedes = new Chart(el('chartReportesMermasSedes').getContext('2d'), {
    type: 'bar', data: { labels: sedeLabels, datasets: [{ data: sedeValues.map(v => Math.abs(v)), backgroundColor: chartColors(sedeValues, 'reportesView'), borderRadius: 6 }] },
    options: sedesOpts
  });
}

// "Diferencia KL por bloque": ranking de los 12 bloques (Finas/Pulpas/
// Segundas/...) del ÚLTIMO periodo (semana/mes/año, según la granularidad
// elegida) — antes sumaba TODO el historial cargado, lo que hacía que el
// tooltip de una barra no coincidiera con la fila de esa misma semana en
// "Detalle por periodo" (confundía al usuario: parecían datos distintos).
// Ahora usa el mismo alcance "último periodo" que ya muestran los KPI de
// arriba, así el número siempre es el mismo en ambos lados.
// Clic en una barra abre el detalle de productos de ese bloque (semana más
// reciente con datos guardados, ver renderMermasProductDrilldown).
function renderMermasBloquesChart(data, sedeFilter, lastPeriod, granLabel) {
  if (chartMovBloques) chartMovBloques.destroy();
  const points = Array.from(data.bySede.entries())
    .filter(([sedeName]) => !sedeFilter || sedeName === sedeFilter)
    .flatMap(([, pts]) => pts)
    .filter(p => p.periodKey === lastPeriod);
  const acc = new Map();
  points.forEach(p => (p.byBloque || []).forEach(b => {
    if (!acc.has(b.bloque)) acc.set(b.bloque, { disponible: 0, diferenciaKL: 0 });
    const a = acc.get(b.bloque);
    a.disponible += b.disponible;
    a.diferenciaKL += b.diferenciaKL;
  }));
  const pairs = BLOQUES_CANONICOS
    .map(bloque => [bloque, (acc.get(bloque) || { diferenciaKL: 0 }).diferenciaKL])
    .sort((a, b) => a[1] - b[1]); // ascendente: el bloque con mayor faltante primero
  const labels = pairs.map(p => p[0]);
  const values = pairs.map(p => p[1]);
  const title = 'Diferencia KL por bloque — último ' + granLabel + (sedeFilter ? ' — ' + sedeFilter : ' — todas las sedes');
  const opts = Object.assign(dashboardChartOptions(title, 'reportesView'), {
    indexAxis: 'y',
    onClick: (evt, elements) => {
      if (!elements.length) return;
      renderMermasProductDrilldown(labels[elements[0].index], sedeFilter);
    }
  });
  chartMovBloques = new Chart(el('chartReportesMermasBloques').getContext('2d'), {
    type: 'bar', data: { labels, datasets: [{ data: values, backgroundColor: chartColors(values, 'reportesView'), borderRadius: 6 }] }, options: opts
  });
  el('reportesMermasDrillHint').classList.toggle('hidden-block', !!sedeFilter);
}

// Detalle de productos de un bloque, de la semana más reciente guardada
// para esa sede — "ver las diferencias internas de cada bloque" que pidió
// el usuario, sin tener que descargar de nuevo el Excel de esa semana.
function renderMermasProductDrilldown(bloque, sedeFilter) {
  const wrap = el('reportesMermasDrillWrap');
  wrap.classList.remove('hidden-block');
  if (!sedeFilter) {
    el('reportesMermasDrillTitle').textContent = 'Elige una sede específica (no "todas las sedes") para ver el detalle de productos de este bloque.';
    el('reportesMermasDrillTableBody').innerHTML = '';
    return;
  }
  const weeksSede = (movHistWeeks || []).filter(w => w.sede_name === sedeFilter).slice().sort((a, b) => (String(a.week_start) < String(b.week_start) ? 1 : -1));
  const latest = weeksSede[0];
  const rows = latest?.computed?.allProductRows;
  if (!latest || !rows) {
    el('reportesMermasDrillTitle').textContent = `Sin detalle de productos guardado para ${sedeFilter} todavía.`;
    el('reportesMermasDrillTableBody').innerHTML = '';
    return;
  }
  const productos = rows.filter(p => p.category === bloque).sort((a, b) => a.diferenciaKL - b.diferenciaKL);
  const weekLabel = String(latest.week_start).slice(0, 10) + (latest.week_end ? ' → ' + String(latest.week_end).slice(0, 10) : '');
  el('reportesMermasDrillTitle').textContent = `Detalle de productos — ${bloque} en ${sedeFilter}, semana ${weekLabel}`;
  el('reportesMermasDrillTableBody').innerHTML = productos.map(p => {
    const cls = p.diferenciaKL < -0.01 ? 'diff-neg' : (Math.abs(p.diferenciaKL) < 0.01 ? 'diff-zero' : '');
    const pct = p.disponible === 0 ? 0 : p.diferenciaKL / p.disponible;
    return `<tr><td class="left code">${escapeHtml(p.code)}</td><td class="left">${escapeHtml(p.name)}</td><td>${fmt(p.disponible)}</td><td class="${cls}">${fmt(p.diferenciaKL)}</td><td>${fmtPct(pct)}</td></tr>`;
  }).join('') || '<tr><td colspan="5" class="left hint">Sin productos con diferencia en este bloque esa semana.</td></tr>';
}

function renderMermasTable(data, sedeFilter) {
  const scopeSet = new Set(mermasCurrentPeriodKeysInScope || data.periodKeysSorted);
  let rows = Array.from(data.bySede.values()).flat().filter(r => scopeSet.has(r.periodKey));
  if (sedeFilter) rows = rows.filter(r => r.sedeName === sedeFilter);
  rows = rows.slice().sort((a, b) => (a.periodKey < b.periodKey ? 1 : -1));
  el('reportesMermasTableBody').innerHTML = rows.map(r => {
    const m = movMetricFor(r);
    const cls = m.diferenciaKL < -0.01 ? 'diff-neg' : (Math.abs(m.diferenciaKL) < 0.01 ? 'diff-zero' : '');
    return `<tr><td class="left">${escapeHtml(r.sedeName)}</td><td class="left">${escapeHtml(r.periodLabel)}</td><td>${fmt(m.disponible)}</td><td class="${cls}">${fmt(m.diferenciaKL)}</td><td>${fmtPct(m.pctDiferencia)}</td></tr>`;
  }).join('') || '<tr><td colspan="5" class="left hint">Sin datos para este filtro.</td></tr>';
}

// ---------------- Auditorías PDV ----------------
let auditBlocksRendered = false;
let auditState = {}; // { [blockId]: { checks: [bool,...], obs: '' } }
let audHistAudits = null; // filas crudas de pdv_audits (todas las sedes)
let chartAudCumplimiento, chartAudBloques;

function renderAuditBlocks() {
  AUDIT_BLOCKS.forEach(b => { auditState[b.id] = { checks: b.items.map(() => false), obs: '' }; });
  el('auditBlocksContainer').innerHTML = AUDIT_BLOCKS.map(b => `
    <div class="card audit-block-card">
      <div class="audit-block-head"><span class="audit-block-num">${b.id}</span>${escapeHtml(b.title)}</div>
      <div class="audit-check-grid">
        ${b.items.map((item, i) => `
          <label class="audit-check-item">
            <input type="checkbox" data-block="${b.id}" data-item="${i}">
            <span>${escapeHtml(item)}</span>
          </label>`).join('')}
      </div>
      <div class="field audit-obs-field">
        <label>Observaciones</label>
        <input type="text" data-block-obs="${b.id}" placeholder="Opcional">
      </div>
    </div>
  `).join('');
  el('auditBlocksContainer').addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('input[type=checkbox]')) {
      auditState[t.dataset.block].checks[Number(t.dataset.item)] = t.checked;
      updateAuditProgress();
    } else if (t.matches('input[data-block-obs]')) {
      auditState[t.dataset.blockObs].obs = t.value;
    }
  });
  updateAuditProgress();
}

function updateAuditProgress() {
  const checked = Object.values(auditState).reduce((a, b) => a + b.checks.filter(Boolean).length, 0);
  el('audProgressHint').textContent = `${checked} de ${AUDIT_TOTAL_ITEMS} ítems marcados`;
  updateAuditSaveState();
}

function updateAuditSaveState() {
  const ready = !!el('audSedeInput').value.trim() && !!el('audDateInput').value;
  el('audSaveBtn').disabled = !ready;
}

// Foto de evidencia: se redimensiona/comprime en el navegador (canvas) antes
// de guardarla — una foto de celular sin tocar puede pesar varios MB, y acá
// se guarda directo en la base de datos (sin almacenamiento de archivos
// aparte), así que conviene dejarla liviana.
let auditFotoDataUrl = null;
function handleAuditFoto(file) {
  const hint = el('audFotoHint');
  if (!file) return;
  if (!/^image\//.test(file.type)) { hint.textContent = '⚠ Elige un archivo de imagen.'; return; }
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      const MAX_W = 1280;
      const scale = img.width > MAX_W ? MAX_W / img.width : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      auditFotoDataUrl = canvas.toDataURL('image/jpeg', 0.75);
      const kb = Math.round(auditFotoDataUrl.length * 0.75 / 1024);
      hint.textContent = `✓ Foto lista (${kb} KB)`;
      const preview = el('audFotoPreview');
      preview.src = auditFotoDataUrl;
      preview.classList.remove('hidden-block');
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

async function saveAudit() {
  const sedeName = el('audSedeInput').value.trim();
  const auditDate = el('audDateInput').value;
  const banner = el('audSaveBanner');
  if (!sedeName || !auditDate) {
    banner.className = 'banner error'; banner.classList.remove('hidden-block');
    banner.textContent = '⚠ Escribe la sede y la fecha antes de guardar.';
    return;
  }
  const items = {};
  let checkedItems = 0;
  AUDIT_BLOCKS.forEach(b => {
    const st = auditState[b.id];
    items[b.id] = { title: b.title, checks: st.checks, observaciones: st.obs };
    checkedItems += st.checks.filter(Boolean).length;
  });
  const pctCumplimiento = AUDIT_TOTAL_ITEMS === 0 ? 0 : checkedItems / AUDIT_TOTAL_ITEMS;
  try {
    await auditoriasApi.saveAudit({
      sedeName, auditDate, auditTime: el('audTimeInput').value || null, auditorName: el('audAuditorInput').value.trim() || null,
      items, totalItems: AUDIT_TOTAL_ITEMS, checkedItems, pctCumplimiento,
      resultado: el('audResultadoInput').value, hallazgos: el('audHallazgosInput').value.trim() || null,
      planAccion: el('audPlanInput').value.trim() || null, fechaSeguimiento: el('audSeguimientoInput').value || null,
      fotoDataUrl: auditFotoDataUrl
    });
    banner.className = 'banner info'; banner.classList.remove('hidden-block');
    banner.textContent = '✓ Auditoría guardada en el historial.';
    audHistAudits = null; // fuerza recarga la próxima vez que se muestre Reportes > Auditorías
    // La foto es específica de ESTA visita — se limpia para que la próxima
    // auditoría (de la misma sede u otra) no reenvíe la misma imagen sin querer.
    auditFotoDataUrl = null;
    el('audFotoInput').value = '';
    el('audFotoHint').textContent = '';
    el('audFotoPreview').classList.add('hidden-block');
  } catch (err) {
    banner.className = 'banner error'; banner.classList.remove('hidden-block');
    banner.textContent = '⚠ No se pudo guardar: ' + err.message;
  }
}

async function loadAudReportesData() {
  el('reportesAudView').classList.add('hidden-block');
  el('audReportesLoadingHint').classList.remove('hidden-block');
  el('audReportesLoadingHint').textContent = 'Cargando historial…';
  try {
    const { audits, fromCache } = await auditoriasApi.getAllAudits();
    audHistAudits = audits || [];
    if (!audHistAudits.length) {
      el('audReportesLoadingHint').textContent = 'Todavía no hay auditorías guardadas en el historial.';
      return;
    }
    el('audReportesLoadingHint').classList.toggle('hidden-block', !fromCache);
    if (fromCache) el('audReportesLoadingHint').textContent = 'Mostrando el último historial disponible en este equipo (sin conexión con el servidor ahora mismo).';
    el('reportesAudView').classList.remove('hidden-block');
    el('audReportesDownloadBtn').disabled = false;
    renderAudReportes();
  } catch (err) {
    el('audReportesLoadingHint').textContent = '⚠ No se pudo cargar el historial: ' + err.message;
  }
}

function renderAudReportes() {
  if (!audHistAudits) return;
  const granularity = el('audReportesGranularity').value;
  const data = aggregateAudByPeriod(audHistAudits, granularity);

  const sedeSel = el('audReportesSedeFilter');
  const prevSede = sedeSel.value;
  sedeSel.innerHTML = '<option value="">Todas las sedes</option>' + data.sedeNames.map(s => `<option>${escapeHtml(s)}</option>`).join('');
  if (data.sedeNames.includes(prevSede)) sedeSel.value = prevSede;
  const sedeFilter = sedeSel.value;

  const series = sedeFilter ? [[sedeFilter, data.bySede.get(sedeFilter) || []]] : Array.from(data.bySede.entries());
  const allPoints = series.flatMap(([, points]) => points);
  const lastPeriod = data.periodKeysSorted[data.periodKeysSorted.length - 1];
  const lastPoints = allPoints.filter(p => p.periodKey === lastPeriod);
  const totalItems = lastPoints.reduce((a, p) => a + p.totalItems, 0);
  const checkedItems = lastPoints.reduce((a, p) => a + p.checkedItems, 0);
  const pct = totalItems === 0 ? 0 : checkedItems / totalItems;
  const totalAudits = allPoints.reduce((a, p) => a + p.audits, 0);
  const blockPct = combineBlockPct(lastPoints);
  let worstBlock = null, worstVal = 2;
  AUDIT_BLOCKS.forEach(b => { const v = blockPct[String(b.id)]; if (v != null && v < worstVal) { worstVal = v; worstBlock = b.title; } });
  const GRAN_LABEL = { week: 'semana', month: 'mes', year: 'año' };
  el('audReportesKpiGrid').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Sedes con historial</div><div class="kpi-value">${data.sedeNames.length}</div></div>
    <div class="kpi-card"><div class="kpi-label">Auditorías guardadas</div><div class="kpi-value">${audHistAudits.length}</div></div>
    <div class="kpi-card ${pct < 0.9 ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">Cumplimiento — último ${GRAN_LABEL[granularity]}</div><div class="kpi-value">${fmtPct(pct)}</div></div>
    <div class="kpi-card kpi-neg"><div class="kpi-label">Bloque más débil</div><div class="kpi-value" style="font-size:16px">${escapeHtml(worstBlock || '—')}</div></div>
    <div class="kpi-card"><div class="kpi-label">Auditorías — último ${GRAN_LABEL[granularity]}</div><div class="kpi-value">${totalAudits}</div></div>`;

  renderAudReportesCharts(data, sedeFilter);
  renderAudReportesTable(data, sedeFilter);
  renderAudHistorial(sedeFilter);
}

// Histórico de novedades por punto: cada VISITA por separado (no agregada
// por periodo como la tabla de arriba) — a pedido explícito del usuario,
// para poder abrir una visita puntual y ver su checklist, hallazgos y foto.
let audVisitaAbierta = null;
function renderAudHistorial(sedeFilter) {
  let rows = sedeFilter ? audHistAudits.filter(a => a.sede_name === sedeFilter) : audHistAudits;
  rows = rows.slice().sort((a, b) => (a.audit_date < b.audit_date ? 1 : -1));
  el('audHistorialTableBody').innerHTML = rows.map(a => {
    const cls = a.pct_cumplimiento < 0.7 ? 'diff-neg' : (a.pct_cumplimiento >= 0.9 ? 'diff-zero' : '');
    const resultadoLabel = (AUDIT_RESULT_OPTIONS.find(o => o.value === a.resultado) || {}).label || a.resultado || '—';
    return `<tr class="row-click" data-audit="${a.id}" title="Ver el detalle de esta visita">
      <td class="left">${escapeHtml(a.sede_name)}</td>
      <td class="left">${escapeHtml(String(a.audit_date).slice(0, 10))}</td>
      <td class="left">${escapeHtml(a.auditor_name || '—')}</td>
      <td class="${cls}">${fmtPct(a.pct_cumplimiento)}</td>
      <td class="left">${escapeHtml(resultadoLabel)}</td>
      <td class="left">${escapeHtml(a.hallazgos || '—')}</td>
      <td>${a.tiene_foto ? '📷' : '—'}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="left hint">Sin auditorías guardadas para este filtro.</td></tr>';
  if (audVisitaAbierta && !rows.some(a => String(a.id) === String(audVisitaAbierta))) {
    audVisitaAbierta = null;
    el('audVisitaDetalle').classList.add('hidden-block');
  }
}

async function renderAudVisitaDetalle(auditId) {
  const box = el('audVisitaDetalle');
  const audit = (audHistAudits || []).find(a => String(a.id) === String(auditId));
  if (!audit) { box.classList.add('hidden-block'); return; }
  const resultadoLabel = (AUDIT_RESULT_OPTIONS.find(o => o.value === audit.resultado) || {}).label || audit.resultado || '—';
  const bloques = AUDIT_BLOCKS.map(b => {
    const st = audit.items && audit.items[b.id];
    if (!st) return '';
    const itemsHtml = b.items.map((label, i) => {
      const ok = !!(st.checks && st.checks[i]);
      return `<li class="${ok ? '' : 'diff-neg'}">${ok ? '✓' : '✕'} ${escapeHtml(label)}</li>`;
    }).join('');
    return `<div class="audit-block-card" style="margin-bottom:10px">
      <div class="audit-block-head"><span class="audit-block-num">${b.id}</span>${escapeHtml(b.title)}</div>
      <ul style="margin:8px 0 0 18px;padding:0">${itemsHtml}</ul>
      ${st.observaciones ? `<p class="hint" style="margin-top:6px">Observaciones: ${escapeHtml(st.observaciones)}</p>` : ''}
    </div>`;
  }).join('');
  box.innerHTML = `<div class="dash-table-title">Visita del ${escapeHtml(String(audit.audit_date).slice(0, 10))} — ${escapeHtml(audit.sede_name)}${audit.auditor_name ? ' · ' + escapeHtml(audit.auditor_name) : ''}
      <button type="button" class="btn-tiny" id="audVisitaCerrar" style="float:right">✕ Cerrar</button></div>
    <p><b>Resultado:</b> ${escapeHtml(resultadoLabel)} · <b>% Cumplimiento:</b> ${fmtPct(audit.pct_cumplimiento)}</p>
    ${audit.hallazgos ? `<p><b>Hallazgos:</b> ${escapeHtml(audit.hallazgos)}</p>` : ''}
    ${audit.plan_accion ? `<p><b>Plan de acción:</b> ${escapeHtml(audit.plan_accion)}</p>` : ''}
    ${audit.fecha_seguimiento ? `<p><b>Fecha de seguimiento:</b> ${escapeHtml(String(audit.fecha_seguimiento).slice(0, 10))}</p>` : ''}
    <div id="audVisitaFoto">${audit.tiene_foto ? '<p class="hint">Cargando foto…</p>' : ''}</div>
    ${bloques}`;
  box.classList.remove('hidden-block');
  el('audVisitaCerrar').addEventListener('click', () => { audVisitaAbierta = null; box.classList.add('hidden-block'); });
  if (audit.tiene_foto) {
    try {
      const { fotoDataUrl } = await auditoriasApi.getFoto(audit.id);
      el('audVisitaFoto').innerHTML = fotoDataUrl ? `<img src="${fotoDataUrl}" style="max-width:320px;border-radius:8px;margin:8px 0">` : '';
    } catch {
      el('audVisitaFoto').innerHTML = '<p class="hint">⚠ No se pudo cargar la foto.</p>';
    }
  }
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderAudReportesCharts(data, sedeFilter) {
  const series = sedeFilter ? [[sedeFilter, data.bySede.get(sedeFilter) || []]] : Array.from(data.bySede.entries());
  const labels = data.periodKeysSorted.map(k => (data.byPeriod.get(k) || [])[0]?.periodLabel || k);
  const palette = SEDE_PALETTE;

  if (chartAudCumplimiento) chartAudCumplimiento.destroy();
  const datasets = series.map(([sedeName, points], i) => {
    const byPeriod = new Map(points.map(p => [p.periodKey, p.pctCumplimiento]));
    return { label: sedeName, data: data.periodKeysSorted.map(k => byPeriod.has(k) ? byPeriod.get(k) : null), borderColor: palette[i % palette.length], backgroundColor: palette[i % palette.length], spanGaps: true, tension: .25 };
  });
  const opts = dashboardChartOptions('% Cumplimiento en el tiempo', 'reportesAudView');
  opts.plugins.legend.display = series.length > 1;
  opts.scales.y.min = 0; opts.scales.y.max = 1;
  chartAudCumplimiento = new Chart(el('chartAudCumplimiento').getContext('2d'), { type: 'line', data: { labels, datasets }, options: opts });

  if (chartAudBloques) chartAudBloques.destroy();
  const lastPeriod = data.periodKeysSorted[data.periodKeysSorted.length - 1];
  const lastPoints = series.flatMap(([, points]) => points).filter(p => p.periodKey === lastPeriod);
  const blockPct = combineBlockPct(lastPoints);
  const blockLabels = AUDIT_BLOCKS.map(b => b.title);
  const blockValues = AUDIT_BLOCKS.map(b => blockPct[String(b.id)] ?? 0);
  const blockColors = blockValues.map(v => v < 0.7 ? dashVar('--dv-neg', 'reportesAudView') : (v < 0.9 ? '#f0b429' : dashVar('--dv-pos', 'reportesAudView')));
  chartAudBloques = new Chart(el('chartAudBloques').getContext('2d'), {
    type: 'bar', data: { labels: blockLabels, datasets: [{ data: blockValues, backgroundColor: blockColors, borderRadius: 6 }] },
    options: Object.assign(dashboardChartOptions('Cumplimiento por bloque — último periodo', 'reportesAudView'), { indexAxis: 'y', scales: { x: { min: 0, max: 1 }, y: {} } })
  });
}

function renderAudReportesTable(data, sedeFilter) {
  let rows = Array.from(data.bySede.values()).flat();
  if (sedeFilter) rows = rows.filter(r => r.sedeName === sedeFilter);
  rows = rows.slice().sort((a, b) => (a.periodKey < b.periodKey ? 1 : -1));
  el('audReportesTableBody').innerHTML = rows.map(r => {
    const cls = r.pctCumplimiento < 0.7 ? 'diff-neg' : (r.pctCumplimiento >= 0.9 ? 'diff-zero' : '');
    return `<tr><td class="left">${escapeHtml(r.sedeName)}</td><td class="left">${escapeHtml(r.periodLabel)}</td><td>${r.audits}</td><td class="${cls}">${fmtPct(r.pctCumplimiento)}</td></tr>`;
  }).join('') || '<tr><td colspan="4" class="left hint">Sin datos para este filtro.</td></tr>';
}

async function downloadAudReportesReport() {
  if (!audHistAudits) return;
  const html = buildAuditoriasReportHtml(audHistAudits, chartJsRawSource, {});
  downloadBlob(html, 'auditorias_brangus.html', 'text/html');
}

// ---------------- Ventas Diarias (carga desde la pantalla inicial y desde Presupuesto) ----------------
// La comparativa de venta/margen/utilidad vive unificada en Reportes >
// Balance (ver renderReportes/renderReportesCharts arriba, que ya leen
// ventasAllDias) — esta pestaña/sección solo carga los archivos diarios y
// gestiona el presupuesto mensual por sede.
let ventasAllDias = null;       // filas crudas de ventas_dias (todas las sedes) — compartido con Reportes > Balance
let ventasPresupuestos = null;  // filas crudas de presupuestos_mensuales

// Fábrica reusada por las 2 zonas de carga de ventas (pantalla inicial y
// pestaña Presupuesto): acepta VARIOS archivos a la vez (uno por sede),
// detecta la sede de cada uno, y guarda todo en lote con progreso visible —
// antes solo aceptaba un archivo, y con historiales largos (1000+ días) el
// guardado tardaba minutos SIN ninguna señal, así que parecía que "no hacía
// nada" (ver server/routes/ventas.js, ahora hace upsert por lotes en vez de
// una consulta por día).
function createVentUploader(ids, onSaved) {
  let entries = []; // { fileName, sedeName, parsed, error }
  let cachedSedeNames = null; // respaldo cuando ventasAllDias todavía no se cargó (ver knownSedeNames)

  // Nombres de sede ya conocidos, para que guessSedeFromVentasRows/matchKnownSede
  // puedan reconocer un nombre "sucio" (con dirección o rango de fechas pegado,
  // ej. "DECEPAZ CALLE 123 # 25B -08" o "DECEPAZ 14-20 SEPTIEMBRE.xls") y
  // reusar la sede real en vez de crear una nueva. Antes esto dependía
  // solo de ventasAllDias, que normalmente está vacío en la pantalla de
  // carga inicial "Ventas Diarias" (no se ha visitado Reportes todavía) —
  // eso fue justo lo que causó sedes duplicadas como "DECEPAZ 14 20
  // septiembre" (ver server/slug.js#resolveCanonicalSedeName, que solo
  // ayuda si el slug ya coincide, no si el nombre detectado es otro texto).
  async function knownSedeNames() {
    if (ventasAllDias && ventasAllDias.length) return Array.from(new Set(ventasAllDias.map(d => d.sede_name)));
    if (!cachedSedeNames) {
      try {
        const { sedes } = await ventasApi.getSedesConHistorial();
        cachedSedeNames = (sedes || []).map(s => s.sede_name);
      } catch { cachedSedeNames = []; }
    }
    return cachedSedeNames;
  }

  function render() {
    el(ids.filesList).innerHTML = entries.map((e, i) => {
      if (e.error) {
        return `<div class="vent-file-row vent-file-error">
          <div class="vent-file-name">${escapeHtml(e.fileName)}</div>
          <div class="vent-file-summary">⚠ ${escapeHtml(e.error)}</div>
          <button type="button" class="btn-tiny" data-remove="${i}">Quitar</button>
        </div>`;
      }
      const total = e.parsed.dias.reduce((a, d) => a + d.valorVenta, 0);
      return `<div class="vent-file-row">
        <div class="vent-file-name">${escapeHtml(e.fileName)}</div>
        <input type="text" data-sede-idx="${i}" value="${escapeHtml(e.sedeName)}" placeholder="Sede">
        <div class="vent-file-summary">${e.parsed.dias.length} días · ${e.parsed.dias[0].fecha} → ${e.parsed.dias[e.parsed.dias.length - 1].fecha} · ${fmtCOP(total)}</div>
        <button type="button" class="btn-tiny" data-remove="${i}">Quitar</button>
      </div>`;
    }).join('') || '<p class="hint">No hay archivos cargados.</p>';
    el(ids.filesList).querySelectorAll('input[data-sede-idx]').forEach(inp => {
      inp.addEventListener('input', () => { entries[+inp.dataset.sedeIdx].sedeName = inp.value.trim(); });
    });
    el(ids.filesList).querySelectorAll('button[data-remove]').forEach(btn => {
      btn.addEventListener('click', () => { entries.splice(+btn.dataset.remove, 1); render(); });
    });
    el(ids.previewCard).classList.toggle('hidden-block', entries.length === 0);
  }

  function handleFiles(files) {
    el(ids.errorBanner).classList.add('hidden-block');
    let pending = files.length;
    files.forEach(file => {
      if (!/\.(xlsx|xls)$/i.test(file.name)) {
        entries.push({ fileName: file.name, error: `"${file.name}" no es .xlsx ni .xls.` });
        if (--pending === 0) render();
        return;
      }
      const reader = new FileReader();
      reader.onload = async (ev) => {
        try {
          const wb = XLSX.read(new Uint8Array(ev.target.result), { type: 'array' });
          const ws = wb.Sheets[wb.SheetNames[0]];
          const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
          const sections = parseVentasDiariasSections(rows);
          if (!sections) {
            entries.push({ fileName: file.name, error: 'No se encontró la fila de encabezado ("Fecha"/"Valor Venta" o "Fecha"/"Venta neta") — debe ser el reporte "Ventas Netas Por Dia" de Tecnocarnes, o el nuevo formato "Venta neta por día".' });
          } else {
            const names = await knownSedeNames();
            const guessedFromContent = guessSedeFromVentasRows(rows, names);
            const rawGuessFromName = guessSedeName(file.name.replace(/\b(ventas?|netas?|dia|por)\b/gi, '').trim() || file.name);
            // El nombre de archivo también puede traer texto extra pegado
            // (ej. "DECEPAZ 14-20 SEPTIEMBRE.xls") — si coincide con una sede
            // ya conocida se usa esa, en vez de guardar el nombre sucio tal cual.
            const guessedFromName = matchKnownSede(rawGuessFromName, names) || rawGuessFromName;
            // Caso normal: una sola tanda -> mismo comportamiento de siempre.
            // Caso real (casona.xls, dic/2026): el archivo trae MÁS de una
            // tanda (dos centros de costo en un solo reporte, ej. "CASONA" y
            // "PLANTA DE PROCESADOS") — antes se mezclaban en un solo arreglo
            // con fechas duplicadas, lo que Postgres rechazaba al guardar (ON
            // CONFLICT no puede afectar la misma fila 2 veces). Ahora cada
            // tanda se muestra como su propia fila, con su propio nombre de
            // sede editable — el usuario decide si la segunda tanda es una
            // sede real a guardar o si no aplica y la quita con "Quitar".
            sections.forEach((section, i) => {
              const sedeName = i === 0
                ? (guessedFromContent || guessedFromName || '')
                : (matchKnownSede(section.nombre, names) || section.nombre || '');
              entries.push({
                fileName: sections.length > 1 ? `${file.name} (${section.nombre || 'sección ' + (i + 1)})` : file.name,
                sedeName,
                parsed: { dias: section.dias, warnings: section.warnings }
              });
            });
          }
        } catch (err) {
          entries.push({ fileName: file.name, error: 'No se pudo leer el archivo: ' + err.message });
        }
        if (--pending === 0) render();
      };
      reader.readAsArrayBuffer(file);
    });
  }

  async function saveAll() {
    const valid = entries.filter(e => !e.error && e.sedeName);
    const banner = el(ids.saveBanner);
    if (!valid.length) {
      banner.className = 'banner error'; banner.classList.remove('hidden-block');
      banner.textContent = '⚠ No hay archivos con sede válida para guardar (revisa el campo "Sede" de cada fila).';
      return;
    }
    const btn = el(ids.saveBtn);
    const originalText = btn.textContent;
    btn.disabled = true;
    let totalUpserted = 0;
    for (let i = 0; i < valid.length; i++) {
      const e = valid[i];
      btn.textContent = `Guardando ${i + 1}/${valid.length}…`;
      banner.className = 'banner info'; banner.classList.remove('hidden-block');
      banner.textContent = `Guardando ${i + 1} de ${valid.length}: ${e.sedeName} (${e.parsed.dias.length} días)…`;
      try {
        const result = await ventasApi.saveDias(e.sedeName, e.parsed.dias);
        totalUpserted += result.upserted;
      } catch (err) {
        btn.disabled = false; btn.textContent = originalText;
        banner.className = 'banner error';
        banner.textContent = `⚠ Error guardando ${e.sedeName}: ${err.message}`;
        return;
      }
    }
    btn.disabled = false; btn.textContent = originalText;
    banner.className = 'banner info';
    banner.textContent = `✓ ${valid.length} sede(s) guardada(s) — ${totalUpserted} día(s) en total.`;
    entries = [];
    render();
    ventasAllDias = null; // fuerza recarga
    if (onSaved) await onSaved();
  }

  return { handleFiles, saveAll };
}

// Carga del archivo "PRESUPUESTO.xlsx" (una fila por sede con la meta
// mensual que da la empresa) — llena presupuestos_mensuales de TODAS las
// sedes del mes en curso de una sola vez, en vez de digitarlas una por una
// en la tabla manual de abajo (que sigue disponible para ajustes puntuales).
function createPresupuestoUploader(ids, onSaved) {
  let parsed = null; // { sedes: [{ sedeName, monto }] } | null
  let fileName = '';
  let error = '';

  function render() {
    if (error) {
      el(ids.filesList).innerHTML = `<div class="vent-file-row vent-file-error">
        <div class="vent-file-name">${escapeHtml(fileName)}</div>
        <div class="vent-file-summary">⚠ ${escapeHtml(error)}</div>
      </div>`;
    } else if (parsed) {
      el(ids.filesList).innerHTML = `<div class="vent-file-row">
        <div class="vent-file-name">${escapeHtml(fileName)}</div>
        <div class="vent-file-summary">${parsed.sedes.length} sede(s): ${parsed.sedes.map(s => `${escapeHtml(s.sedeName)} ${fmtCOP(s.monto)}`).join(' · ')}</div>
      </div>`;
    } else {
      el(ids.filesList).innerHTML = '';
    }
    el(ids.previewCard).classList.toggle('hidden-block', !parsed && !error);
  }

  function handleFiles(files) {
    const file = files[0];
    if (!file) return;
    fileName = file.name; error = ''; parsed = null;
    if (!/\.(xlsx|xls)$/i.test(file.name)) { error = `"${file.name}" no es .xlsx ni .xls.`; render(); return; }
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const wb = XLSX.read(new Uint8Array(ev.target.result), { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
        const result = parsePresupuestoFile(rows);
        if (!result) error = 'No se encontró la columna "PRESUPUESTO" — debe ser el archivo con la meta mensual por sede.';
        else parsed = result;
      } catch (err) {
        error = 'No se pudo leer el archivo: ' + err.message;
      }
      render();
    };
    reader.readAsArrayBuffer(file);
  }

  async function saveAll() {
    if (!parsed) return;
    const { anio, mes } = currentAnioMes();
    const btn = el(ids.saveBtn);
    const originalText = btn.textContent;
    const banner = el(ids.saveBanner);
    btn.disabled = true;
    for (let i = 0; i < parsed.sedes.length; i++) {
      const s = parsed.sedes[i];
      btn.textContent = `Guardando ${i + 1}/${parsed.sedes.length}…`;
      banner.className = 'banner info'; banner.classList.remove('hidden-block');
      banner.textContent = `Guardando ${i + 1} de ${parsed.sedes.length}: ${s.sedeName}…`;
      try {
        await ventasApi.savePresupuesto(s.sedeName, anio, mes, s.monto);
      } catch (err) {
        btn.disabled = false; btn.textContent = originalText;
        banner.className = 'banner error';
        banner.textContent = `⚠ Error guardando ${s.sedeName}: ${err.message}`;
        return;
      }
    }
    btn.disabled = false; btn.textContent = originalText;
    banner.className = 'banner info';
    banner.textContent = `✓ Presupuesto de ${parsed.sedes.length} sede(s) actualizado para ${anio}-${String(mes).padStart(2, '0')}.`;
    parsed = null; fileName = ''; render();
    if (onSaved) await onSaved();
  }

  return { handleFiles, saveAll };
}

const ventUploader = createVentUploader({
  errorBanner: 'ventErrorBanner', previewCard: 'ventPreviewCard', filesList: 'ventFilesList',
  saveBtn: 'ventSaveBtn', saveBanner: 'ventSaveBanner'
});
const presuUploader = createPresupuestoUploader({
  previewCard: 'presuPreviewCard', filesList: 'presuFilesList',
  saveBtn: 'presuSaveBtn', saveBanner: 'presuSaveBanner'
}, async () => {
  const presResult = await ventasApi.getPresupuestos();
  ventasPresupuestos = presResult.presupuestos || [];
  renderPresupuestoTable();
  if (reportesWeeks) renderReportes(); // refresca la sub-vista "🎯 Presupuesto" si está unificada y visible
});

async function loadVentReportesData() {
  el('ventReportesErrorBanner').classList.add('hidden-block');
  el('ventReportesLoadingHint').classList.remove('hidden-block');
  el('ventReportesLoadingHint').textContent = 'Cargando historial…';
  try {
    const [diasResult, presResult] = await Promise.all([ventasApi.getAllDias(), ventasApi.getPresupuestos()]);
    ventasAllDias = diasResult.dias || [];
    ventasPresupuestos = presResult.presupuestos || [];
    if (!ventasAllDias.length) {
      el('ventReportesLoadingHint').textContent = 'Todavía no hay ventas guardadas en el historial.';
      renderPresupuestoTable();
      return;
    }
    el('ventReportesLoadingHint').classList.toggle('hidden-block', !diasResult.fromCache);
    if (diasResult.fromCache) el('ventReportesLoadingHint').textContent = 'Mostrando el último historial disponible en este equipo (sin conexión con el servidor ahora mismo).';
    renderPresupuestoTable();
    if (reportesWeeks) renderReportes(); // refresca la sub-vista "🎯 Presupuesto" si está unificada y visible
  } catch (err) {
    el('ventReportesLoadingHint').classList.add('hidden-block');
    const b = el('ventReportesErrorBanner');
    b.classList.remove('hidden-block');
    b.innerHTML = '⚠ No se pudo cargar el historial: ' + escapeHtml(err.message);
  }
}

function currentAnioMes() {
  const now = new Date();
  return { anio: now.getFullYear(), mes: now.getMonth() + 1 };
}

function renderPresupuestoTable() {
  const { anio, mes } = currentAnioMes();
  const mesPrefix = `${anio}-${String(mes).padStart(2, '0')}`;
  const sedeNames = Array.from(new Set([
    ...(ventasAllDias || []).map(d => d.sede_name),
    ...(ventasPresupuestos || []).map(p => p.sede_name)
  ])).sort();
  const MESES_LARGO = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  el('presupuestoTableBody').innerHTML = sedeNames.length ? sedeNames.map(sedeName => {
    const existing = (ventasPresupuestos || []).find(p => p.sede_name === sedeName && p.anio === anio && p.mes === mes);
    const monto = existing ? Number(existing.monto) : 0;
    const uid = 'pres_' + sedeName.replace(/[^a-z0-9]/gi, '_');
    // Barra gris con el avance del mes en curso contra la meta (a pedido
    // explícito del usuario: "ponle la barra gris al lado para identificar
    // como van" — antes esta tabla solo mostraba el input, sin ninguna
    // señal visual de cumplimiento).
    const diasDelMes = (ventasAllDias || []).filter(d => d.sede_name === sedeName && String(d.fecha).slice(0, 7) === mesPrefix);
    const proj = monto > 0 ? computeProjection(diasDelMes, anio, mes) : null;
    const pct = proj && monto > 0 ? proj.acumulado / monto : null;
    const pctClamped = pct == null ? 0 : Math.max(0, Math.min(1, pct));
    const barColor = pct == null ? 'var(--dv-text-muted)' : (pct >= 1 ? 'var(--dv-pos)' : (pct >= 0.7 ? '#d9a500' : 'var(--dv-neg)'));
    const barHtml = monto > 0
      ? `<div class="pres-bar-track" title="${fmtCOP(proj ? proj.acumulado : 0)} de ${fmtCOP(monto)} (${pct == null ? '—' : fmtPct(pct)})">
          <div class="pres-bar-fill" style="width:${(pctClamped * 100).toFixed(1)}%;background:${barColor}"></div>
        </div>
        <span class="pres-bar-label">${pct == null ? '—' : fmtPct(pct)}</span>`
      : '<span class="hint">Sin meta cargada</span>';
    return `<tr>
      <td class="left">${escapeHtml(sedeName)}</td>
      <td><input type="text" inputmode="decimal" id="${uid}" value="${existing ? existing.monto : ''}" placeholder="0" style="width:140px;text-align:right"></td>
      <td class="left">${barHtml}</td>
      <td><button class="btn-tiny" data-sede="${escapeHtml(sedeName)}" data-uid="${uid}">Guardar</button></td>
    </tr>`;
  }).join('') : `<tr><td colspan="4" class="left hint">Sin sedes todavía — carga ventas primero.</td></tr>`;
  el('presupuestoTableBody').querySelectorAll('button[data-sede]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const monto = parseLocaleNumber(el(btn.dataset.uid).value);
      if (monto == null) return;
      await ventasApi.savePresupuesto(btn.dataset.sede, anio, mes, monto);
      const presResult = await ventasApi.getPresupuestos();
      ventasPresupuestos = presResult.presupuestos || [];
      if (reportesWeeks) renderReportes(); // el presupuesto también alimenta la sub-vista "🎯 Presupuesto" unificada
    });
  });
}

// ---------------- Horas Extras (carga desde la pantalla inicial) ----------------
// Hasta el 2026-10-21 cada PDF traía la sede explícita por empleado
// ("Sucursal: ..."), no había que adivinarla. Desde el 2026-10-22 RH cambió
// el formato del reporte y ese campo desapareció del PDF por completo — así
// que ahora se adivina por el NOMBRE DEL ARCHIVO (siempre arranca con la
// sede: "ALAMEDA ...", "CHIMI ...") y queda editable por archivo, igual que
// Movimientos/Ventas hacen con su propio campo de sede.
const HORAS_SEDE_ALIASES = {
  ALAMEDA: 'Alameda', CASONA: 'Casona', CHIMI: 'Chiminangos', CHIMINANGOS: 'Chiminangos',
  DECEPAZ: 'Decepaz', JAMUNDI: 'Jamundí', NARANJOS: 'Los Naranjos', VILLA: 'Villa del Lago'
};
function guessSedeFromHorasFileName(fileName) {
  const firstWord = fileName.replace(/\.pdf$/i, '').trim().split(/\s+/)[0] || '';
  const key = removeAccents(firstWord).toUpperCase();
  if (HORAS_SEDE_ALIASES[key]) return HORAS_SEDE_ALIASES[key];
  return firstWord.charAt(0).toUpperCase() + firstWord.slice(1).toLowerCase();
}

// `api` es horasExtrasApi (PDV) u horasExtrasPlantaApi (Planta) — mismo
// parser/validación, solo cambia a qué historial (y por lo tanto a qué
// tabla en el backend) se guarda.
function createHorasUploader(ids, api, onSaved) {
  let entries = []; // { fileName, error?, empleados, omitidas, sedeName }

  function render() {
    el(ids.filesList).innerHTML = entries.map((e, i) => {
      if (e.error) {
        return `<div class="vent-file-row vent-file-error">
          <div class="vent-file-name">${escapeHtml(e.fileName)}</div>
          <div class="vent-file-summary">⚠ ${escapeHtml(e.error)}</div>
          <button type="button" class="btn-tiny" data-remove="${i}">Quitar</button>
        </div>`;
      }
      const totalDias = e.empleados.reduce((a, emp) => a + emp.dias.length, 0);
      const horaExtraTotal = e.empleados.reduce((a, emp) => a + emp.dias.reduce((b, d) => b + horaExtraDelDia(d), 0), 0);
      const omitidasTxt = e.omitidas ? ` · ⚠ ${e.omitidas} página(s) sin reconocer` : '';
      return `<div class="vent-file-row">
        <div class="vent-file-name">${escapeHtml(e.fileName)}</div>
        <input type="text" data-sede-idx="${i}" value="${escapeHtml(e.sedeName)}" placeholder="Sede">
        <div class="vent-file-summary">${e.empleados.length} empleado(s) · ${totalDias} día(s) · Horas extra ${fmt(horaExtraTotal)}${omitidasTxt}</div>
        <button type="button" class="btn-tiny" data-remove="${i}">Quitar</button>
      </div>`;
    }).join('') || '<p class="hint">No hay archivos cargados.</p>';
    el(ids.filesList).querySelectorAll('input[data-sede-idx]').forEach(inp => {
      inp.addEventListener('input', () => { entries[+inp.dataset.sedeIdx].sedeName = inp.value.trim(); });
    });
    el(ids.filesList).querySelectorAll('button[data-remove]').forEach(btn => {
      btn.addEventListener('click', () => { entries.splice(+btn.dataset.remove, 1); render(); });
    });
    el(ids.previewCard).classList.toggle('hidden-block', entries.length === 0);
  }

  function handleFiles(files) {
    el(ids.errorBanner).classList.add('hidden-block');
    files.forEach(async file => {
      if (!/\.pdf$/i.test(file.name)) {
        entries.push({ fileName: file.name, error: `"${file.name}" no es un PDF.` });
        render();
        return;
      }
      try {
        const { empleados, omitidas } = await parsePdfEmpleados(file);
        if (!empleados.length) {
          entries.push({ fileName: file.name, error: 'No se reconoció ninguna página como "Liquidación Detallada" en este PDF.' });
        } else {
          // Si el PDF (formato viejo) sí trae la sede explícita, se usa esa
          // como sugerencia inicial; si no (formato nuevo, desde 2026-10-22),
          // se adivina por el nombre del archivo — en ambos casos queda editable.
          const sedeName = empleados.find(emp => emp.sede)?.sede || guessSedeFromHorasFileName(file.name);
          entries.push({ fileName: file.name, empleados, omitidas, sedeName });
        }
      } catch (err) {
        entries.push({ fileName: file.name, error: 'No se pudo leer el archivo: ' + err.message });
      }
      render();
    });
  }

  async function saveAll() {
    const valid = entries.filter(e => !e.error);
    const banner = el(ids.saveBanner);
    if (!valid.length) {
      banner.className = 'banner error'; banner.classList.remove('hidden-block');
      banner.textContent = '⚠ No hay archivos listos para guardar.';
      return;
    }
    const dias = [];
    valid.forEach(e => e.empleados.forEach(emp => emp.dias.forEach(d => {
      dias.push({
        sedeName: e.sedeName || emp.sede, empleadoId: emp.empleadoId, empleadoNombre: emp.nombre, cargo: emp.cargo,
        fecha: d.fecha, estadoDia: d.estadoDia, total: d.total, comida: d.comida, f: d.f, hdo: d.hdo,
        rn: d.rn, rndyf: d.rndyf, dom: d.dom, d: d.d, hefd: d.hefd, hefn: d.hefn, he: d.he, hen: d.hen,
        entrada1: d.entrada1, salida1: d.salida1, entrada2: d.entrada2, salida2: d.salida2,
        entrada3: d.entrada3, salida3: d.salida3, entrada4: d.entrada4, salida4: d.salida4
      });
    })));
    const btn = el(ids.saveBtn);
    const originalText = btn.textContent;
    btn.disabled = true; btn.textContent = 'Guardando…';
    banner.className = 'banner info'; banner.classList.remove('hidden-block');
    banner.textContent = `Guardando ${dias.length} registro(s)…`;
    try {
      await api.saveDias(dias);
    } catch (err) {
      btn.disabled = false; btn.textContent = originalText;
      banner.className = 'banner error';
      banner.textContent = '⚠ Error guardando: ' + err.message;
      return;
    }
    btn.disabled = false; btn.textContent = originalText;
    banner.className = 'banner info';
    banner.textContent = `✓ ${dias.length} registro(s) guardado(s) en el historial.`;
    entries = [];
    render();
    if (onSaved) await onSaved();
  }

  return { handleFiles, saveAll };
}

const horasUploader = createHorasUploader({
  filesList: 'horasFilesList', previewCard: 'horasPreviewCard', errorBanner: 'horasErrorBanner',
  saveBtn: 'horasSaveBtn', saveBanner: 'horasSaveBanner'
}, horasExtrasApi, async () => {
  try {
    const { dias } = await horasExtrasApi.getAllDias();
    horasExtrasAllDias = dias || [];
  } catch { /* silencioso: el histórico se refresca solo la próxima vez que cargue */ }
  if (reportesWeeks) renderReportes(); // refresca la sub-vista "⏱ Horas Extras" si está unificada y visible
});

// Horas Extras Planta: mismo uploader (mismo PDF, mismo parser), apuntando
// al historial y endpoint separados — ver src/horasExtras/horasExtrasPlantaApi.js.
const horasPlantaUploader = createHorasUploader({
  filesList: 'horasPlantaFilesList', previewCard: 'horasPlantaPreviewCard', errorBanner: 'horasPlantaErrorBanner',
  saveBtn: 'horasPlantaSaveBtn', saveBanner: 'horasPlantaSaveBanner'
}, horasExtrasPlantaApi, async () => {
  try {
    const { dias } = await horasExtrasPlantaApi.getAllDias();
    horasPlantaAllDias = dias || [];
  } catch { /* silencioso: el histórico se refresca solo la próxima vez que cargue */ }
  if (horasPlantaAllDias) renderReportesHorasPlantaView();
});

// ---------------- Reportes de Horas Extras (unificado en "📊 Informes", junto a Mermas) ----------------
let horasExtrasAllDias = null; // filas crudas de horas_extra_dias (todas las sedes)
let chartHorasTiempo, chartHorasRanking, chartHorasSedes;

// Sub-vista "⏱ Horas Extras" del dashboard unificado — mismo patrón que
// renderReportesMermasView: respeta el filtro de sede compartido (el de
// granularidad NO, porque las alertas siempre son semanales por ley) y
// tiene su propio selector de "Empleado".
// Último día real con horas extra cargadas — "con qué corte" está el informe.
function horasCorteLabel(rows) {
  const max = rows.reduce((m, r) => { const f = String(r.fecha).slice(0, 10); return !m || f > m ? f : m; }, null);
  if (!max) return '—';
  const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
  const d = new Date(max + 'T00:00:00Z');
  return d.getUTCDate() + ' de ' + MESES[d.getUTCMonth()] + ' de ' + d.getUTCFullYear();
}
// "Por cargo y quincena" — reproduce el consolidado mensual que Gestión
// Humana arma a mano (ver aggregateHorasByCargoQuincena), reusado por PDV y
// Planta (mismos ids con prefijo distinto en el HTML).
function renderHorasCargoQuincenaTable(rows, sedeFilter, ids) {
  const { cargos, totalQ1, totalQ2, total } = aggregateHorasByCargoQuincena(rows, sedeFilter);
  el(ids.tableBody).innerHTML = cargos.length ? cargos.map(c =>
    `<tr><td class="left">${escapeHtml(c.cargo)}</td><td>${fmt(c.q1)}</td><td>${fmt(c.q2)}</td><td>${fmt(c.total)}</td></tr>`
  ).join('') : '<tr><td colspan="4" class="left hint">Sin horas extra en el alcance elegido.</td></tr>';
  el(ids.totalQ1).textContent = fmt(totalQ1);
  el(ids.totalQ2).textContent = fmt(totalQ2);
  el(ids.total).textContent = fmt(total);
}
// "🔁 Constantes" — a pedido explícito del usuario ("necesito saber si un
// colaborador es CONSTANTE haciendo horas extra, no sé cómo hacerlo"):
// cuántas semanas SEGUIDAS lleva cada persona en alerta (ver
// computeRachasHorasExtra), para distinguir un patrón de un pico puntual —
// reusado por PDV y Planta.
function renderHorasRachasTable(rows, sedeFilter, tableBodyId) {
  // Una sola semana en alerta ya se ve en "Alertas" de arriba — acá solo
  // interesa el patrón (2+ semanas seguidas).
  const { lastWeek, rachas: todasLasRachas } = computeRachasHorasExtra(rows, sedeFilter);
  const rachas = todasLasRachas.filter(r => r.racha >= 2);
  el(tableBodyId).innerHTML = rachas.length ? rachas.map(r => {
    const cls = r.racha >= RACHA_CONSTANTE_MINIMA ? 'diff-neg' : '';
    const badge = r.racha >= RACHA_CONSTANTE_MINIMA ? ' <span class="badge-anomalia badge-doble">🔁 Constante</span>' : '';
    // Clic en una racha: el detalle debe acotarse a TODAS las semanas de la
    // racha (no solo la última), para poder revisar el patrón completo.
    const desde = new Date(lastWeek + 'T00:00:00Z'); desde.setUTCDate(desde.getUTCDate() - (r.racha - 1) * 7);
    const periodoDesde = desde.toISOString().slice(0, 10);
    return `<tr class="row-click" data-emp="${escapeHtml(r.empleadoId)}" data-period-desde="${escapeHtml(periodoDesde)}" data-period-hasta="${escapeHtml(lastWeek)}" data-period-gran="week" title="Ver el detalle de esta persona">
      <td class="left">${escapeHtml(r.nombre)}</td><td class="left">${escapeHtml(r.sedeName)}</td><td class="left">${escapeHtml(r.cargo || '—')}</td>
      <td class="${cls}">${r.racha}${badge}</td><td class="${r.nivelUltimaSemana === 'rojo' ? 'diff-neg' : ''}">${fmt(r.horaExtraUltimaSemana)}</td><td>${fmt(r.promedioHoraExtra)}</td>
    </tr>`;
  }).join('') : `<tr><td colspan="6" class="left hint">Nadie lleva 2+ semanas seguidas en alerta.</td></tr>`;
}
function renderReportesHorasView(sedeFilter, granularity) {
  // Horas Extras es el ÚLTIMO dato en cargar (Balance -> Ventas -> Mermas ->
  // Horas, en ese orden, ver loadReportesData) — sin este aviso, cambiar a
  // esta pestaña ANTES de que termine de llegar mostraba todo en blanco
  // (parecía roto) en vez de "está cargando".
  const yaCargado = Boolean(horasExtrasAllDias && horasExtrasAllDias.length);
  el('horasReportesLoadingHint').classList.toggle('hidden-block', yaCargado);
  if (!yaCargado) return;

  // Calendario EXACTO (Desde/Hasta) — el mismo selector compartido de arriba
  // (reportesFechaDesde/Hasta), acota los días ANTES de agregar por
  // semana/mes/año, para poder elegir un rango puntual (ej. "del 5 al 10")
  // en vez de solo semanas/meses/años completos.
  const baseDias = (reportesFechaDesde || reportesFechaHasta)
    ? horasExtrasAllDias.filter(r => {
        const f = String(r.fecha).slice(0, 10);
        return (!reportesFechaDesde || f >= reportesFechaDesde) && (!reportesFechaHasta || f <= reportesFechaHasta);
      })
    : horasExtrasAllDias;

  // Calendario propio (el botón "📅 Fechas"): con un solo mes/año cargado se baja a semanas.
  let gran = granularity;
  let cal = aggregateHorasBySede(baseDias, gran);
  if (cal.periodKeysSorted.length < 2 && gran !== 'week') { gran = 'week'; cal = aggregateHorasBySede(baseDias, gran); }
  renderReportesPeriodChips(cal.periodKeysSorted, k => (cal.byPeriod.get(k) || [])[0]?.periodLabel || k, gran);
  const selectedSet = reportesHorasSelectedPeriods || new Set(cal.periodKeysSorted);
  const scopedAll = baseDias.filter(r => selectedSet.has(horasPeriodKeyFor(r.fecha, gran)));
  const rowsInSede = sedeFilter ? scopedAll.filter(r => r.sede_name === sedeFilter) : scopedAll;
  // Caja de texto con sugerencias (datalist) en vez de un <select> — con
  // 100+ empleados, buscar por nombre escribiendo es mucho más rápido que
  // desplazarse por una lista larga. Filtra por coincidencia parcial
  // (sin acentos/mayúsculas) apenas se escribe, no hace falta elegir una
  // sugerencia exacta.
  const empleadoNames = Array.from(new Map(rowsInSede.map(r => [r.empleado_id, r.empleado_nombre])).entries());
  el('horasEmpleadoList').innerHTML = empleadoNames.map(([, nombre]) => `<option value="${escapeHtml(nombre)}">`).join('');
  const empleadoQuery = removeAccents(el('horasReportesEmpleadoFilter').value.trim()).toLowerCase();

  const rows = empleadoQuery ? rowsInSede.filter(r => removeAccents(r.empleado_nombre || '').toLowerCase().includes(empleadoQuery)) : rowsInSede;

  const { lastWeek, alertas } = computeHorasAlertas(scopedAll, sedeFilter);
  // Rango exacto (no solo el lunes) — a pedido explícito del usuario: "poner
  // la fecha exacta desde que dia hasta que dia va de acuerdo al filtro" (ver
  // horasPeriodLabel, que ya arma "semana del DD al DD de mes" a partir del
  // lunes de la semana).
  const lastWeekLabel = lastWeek ? horasPeriodLabel(lastWeek, 'week') : null;
  const corte = horasCorteLabel(horasExtrasAllDias);
  const rojos = alertas.filter(a => a.nivel === 'rojo');
  const amarillos = alertas.filter(a => a.nivel === 'amarillo');
  const topEmpleado = alertas[0];
  // Total acumulado de TODOS los colaboradores juntos (en el alcance de
  // fechas/sede elegido, sin el filtro de empleado) — a pedido explícito
  // del usuario: el listado por persona ya existía, pero faltaba la suma de
  // todos. Mismo alcance (sede + periodos seleccionados) que el gráfico
  // "Horas extra acumuladas por sede".
  const totalHorasExtraAcumulado = rowsInSede.reduce((a, r) => a + horaExtraDelDia(r), 0);

  el('horasReportesKpiGrid').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Horas extra acumuladas${sedeFilter ? ' — ' + escapeHtml(sedeFilter) : ' (total, todas las sedes)'}</div><div class="kpi-value">${fmt(totalHorasExtraAcumulado)}</div></div>
    <div class="kpi-card"><div class="kpi-label">Empleados con historial</div><div class="kpi-value">${new Set(rowsInSede.map(r => r.empleado_id)).size}</div></div>
    <div class="kpi-card ${rojos.length ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">🔴 Pasados del límite (${LIMITE_SEMANAL}h/semana)</div><div class="kpi-value">${rojos.length}</div></div>
    <div class="kpi-card ${amarillos.length ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">🟡 Por pasarse (≥ ${UMBRAL_ALERTA}h/semana)</div><div class="kpi-value">${amarillos.length}</div></div>
    <div class="kpi-card"><div class="kpi-label">Más horas extra — ${lastWeekLabel || 'última semana'}</div><div class="kpi-value" style="font-size:15px">${topEmpleado ? escapeHtml(topEmpleado.nombre) + ' — ' + fmt(topEmpleado.horaExtraSemana) + 'h' : '—'}</div></div>`;

  el('horasAlertasTitle').textContent = 'Alertas — ' + (lastWeekLabel || 'última semana completa con datos');
  el('horasAlertasTableBody').innerHTML = alertas.filter(a => a.nivel !== 'verde').map(a => {
    const icon = a.nivel === 'rojo' ? '🔴 Pasado' : '🟡 Por pasarse';
    const cls = a.nivel === 'rojo' ? 'diff-neg' : '';
    return `<tr class="row-click" data-emp="${escapeHtml(a.empleadoId)}" data-period-desde="${escapeHtml(lastWeek || '')}" data-period-hasta="${escapeHtml(lastWeek || '')}" data-period-gran="week" title="Ver el detalle de esta persona"><td class="left">${escapeHtml(a.nombre)}</td><td class="left">${escapeHtml(a.sedeName)}</td><td class="left">${escapeHtml(a.cargo || '—')}</td><td class="${cls}">${fmt(a.horaExtraSemana)}</td><td>${icon}</td></tr>`;
  }).join('') || `<tr><td colspan="5" class="left hint">Nadie en alerta en ${lastWeekLabel ? 'la ' + lastWeekLabel : 'la última semana con datos'}.</td></tr>`;

  renderHorasRachasTable(scopedAll, sedeFilter, 'horasRachasTableBody');

  // "Acumulado por sede" (cada punto) — a pedido explícito del usuario, para
  // ver de un vistazo el total de horas extra de CADA sede en el alcance de
  // fechas elegido (semana/mes/año, según el selector de arriba), sin tener
  // que sumar fila por fila en "Detalle por periodo". Usa `cal` (ya agregado
  // por sede con la granularidad activa) filtrado a los periodos
  // seleccionados en "📅 Fechas" — independiente del filtro de empleado
  // (no aplica a una comparación entre sedes).
  // Con una sola sede filtrada esta comparación queda en una sola barra,
  // repitiendo el mismo número que ya muestra el KPI "Horas extra acumuladas"
  // de arriba — a pedido explícito del usuario, se esconde en ese caso (solo
  // aporta algo cuando compara VARIAS sedes, con "Todas las sedes").
  el('chartHorasSedesWrap').classList.toggle('hidden-block', Boolean(sedeFilter));
  if (chartHorasSedes) { chartHorasSedes.destroy(); chartHorasSedes = null; }
  if (!sedeFilter) {
    const sedesAcc = Array.from(cal.bySede.entries())
      .map(([sedeName, points]) => [sedeName, points.filter(p => selectedSet.has(p.periodKey)).reduce((a, p) => a + p.horaExtra, 0)])
      .sort((a, b) => b[1] - a[1]);
    chartHorasSedes = new Chart(el('chartHorasSedes').getContext('2d'), {
      type: 'bar', data: { labels: sedesAcc.map(([s]) => s), datasets: [{ data: sedesAcc.map(([, v]) => v), backgroundColor: chartColors(sedesAcc.map(([, v]) => v), 'reportesView'), borderRadius: 6 }] },
      options: dashboardChartOptions(['Horas extra acumuladas por sede', 'Informe con corte a ' + corte], 'reportesView')
    });
  }

  renderHorasCargoQuincenaTable(scopedAll, sedeFilter, {
    tableBody: 'horasCargoQuincenaTableBody', totalQ1: 'horasCargoQuincenaTotalQ1', totalQ2: 'horasCargoQuincenaTotalQ2', total: 'horasCargoQuincenaTotal'
  });

  // "En el tiempo": suma de horas extra por periodo, todas las sedes/empleados en el alcance filtrado.
  const sedeData = aggregateHorasBySede(rows, gran);
  const tiempoLabels = sedeData.periodKeysSorted.map(k => (sedeData.byPeriod.get(k) || [])[0]?.periodLabel || k);
  const tiempoValues = sedeData.periodKeysSorted.map(k => (sedeData.byPeriod.get(k) || []).reduce((a, p) => a + p.horaExtra, 0));
  if (chartHorasTiempo) chartHorasTiempo.destroy();
  chartHorasTiempo = new Chart(el('chartHorasTiempo').getContext('2d'), {
    type: 'line', data: { labels: tiempoLabels, datasets: [{ label: 'Horas extra', data: tiempoValues, borderColor: SEDE_PALETTE[0], backgroundColor: SEDE_PALETTE[0], tension: .25 }] },
    options: dashboardChartOptions(['Horas extra en el tiempo' + (sedeFilter ? ' — ' + sedeFilter : ''), 'Informe con corte a ' + corte], 'reportesView')
  });

  // Ranking por empleado (horas extra acumuladas en el alcance filtrado).
  const top = findTopEmpleados(rows, 12);
  const rankLabels = top.map(e => e.nombre);
  const rankValues = top.map(e => e.horaExtra);
  if (chartHorasRanking) chartHorasRanking.destroy();
  chartHorasRanking = new Chart(el('chartHorasRanking').getContext('2d'), {
    type: 'bar', data: { labels: rankLabels, datasets: [{ data: rankValues, backgroundColor: chartColors(rankValues, 'reportesView'), borderRadius: 6 }] },
    options: Object.assign(dashboardChartOptions(['Ranking de horas extra por empleado' + (sedeFilter ? ' — ' + sedeFilter : ''), 'Informe con corte a ' + corte], 'reportesView'), { indexAxis: 'y', onClick: (evt, els) => { if (els.length) { horasEmpleadoSel = top[els[0].index].empleadoId; horasEmpleadoPeriodoDesde = horasEmpleadoPeriodoHasta = horasEmpleadoPeriodoGran = null; renderHorasEmpleadoDetalle(); el('horasEmpleadoDetalle').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } } })
  });

  // Detalle por periodo.
  const empData = aggregateHorasByEmpleado(rows, gran);
  const detalleRows = [];
  empData.byEmpleado.forEach(entry => entry.points.forEach(p => detalleRows.push({ ...p })));
  detalleRows.sort((a, b) => (a.periodKey < b.periodKey ? 1 : -1));
  el('horasReportesTableBody').innerHTML = detalleRows.map(r => {
    const cls = r.horaExtra > LIMITE_SEMANAL && gran === 'week' ? 'diff-neg' : '';
    return `<tr class="row-click" data-emp="${escapeHtml(r.empleadoId)}" data-period-desde="${escapeHtml(r.periodKey)}" data-period-hasta="${escapeHtml(r.periodKey)}" data-period-gran="${gran}" title="Ver el detalle de esta persona"><td class="left">${escapeHtml(r.nombre)}</td><td class="left">${escapeHtml(r.sedeName)}</td><td class="left">${escapeHtml(r.periodLabel)}</td><td>${fmt(r.he)}</td><td>${fmt(r.hen)}</td><td>${fmt(r.hefd)}</td><td>${fmt(r.hefn)}</td><td class="${cls}"><b>${fmt(r.horaExtra)}</b></td><td>${fmt(r.total)}</td></tr>`;
  }).join('') || '<tr><td colspan="9" class="left hint">Sin datos para este filtro.</td></tr>';
  horasCtx = { scopedAll, gran };
  renderHorasEmpleadoDetalle();
}

// Al hacer clic en una persona (alertas, detalle o ranking): desglose de a qué
// corresponde cada hora (diurna, nocturna, festiva...) dentro de las fechas elegidas.
// horasEmpleadoPeriodo* (opcional): acota el detalle al rango exacto de la
// fila en la que se hizo clic (su semana de Alertas, su racha de semanas, su
// periodo de "Detalle por periodo") — a pedido explícito del usuario: ver
// TODO el historial de la persona al hacer clic "se vuelve confuso". null =
// sin acotar (ej. clic desde el ranking, que ya resume el alcance filtrado
// en pantalla).
let horasEmpleadoSel = null, horasCtx = null;
let horasEmpleadoPeriodoDesde = null, horasEmpleadoPeriodoHasta = null, horasEmpleadoPeriodoGran = null;
// Fila de detalle por día, compartida entre el detalle PDV y Planta (y el
// mismo criterio se repite en los informes descargables, ver
// src/export/horasExtrasPlantaReportExport.js/balanceHtmlReportExport.js,
// que son HTML autocontenido y no pueden importar de acá).
//
// Resalta visualmente, a pedido explícito del usuario, 2 anomalías que
// necesita identificar "de inmediato" sin tener que leer cifra por cifra:
// - Turno doble (🔁): el día trajo una fila de continuación en el PDF (3ra/
//   4ta marcación) — típicamente un 2do turno nocturno el mismo día.
// - Hora extra nocturna (🌙): el día generó Hen y/o Hefn > 0.
const HORAS_DIA_TABLE_HEADER = '<tr><th class="left">Día</th><th>Entrada 1</th><th>Salida 1</th><th>Entrada 2</th><th>Salida 2</th><th>Entrada 3</th><th>Salida 3</th><th>Entrada 4</th><th>Salida 4</th><th>Total trabajado</th><th>Extra diurna</th><th>Extra nocturna</th><th>Extra festiva diurna</th><th>Extra festiva nocturna</th><th>Total extra del día</th><th class="left">Estado</th></tr>';

function horasDiaRowHtml(r) {
  const d = new Date(String(r.fecha).slice(0, 10) + 'T00:00:00Z');
  const nom = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][d.getUTCDay()];
  const estado = r.estado_dia === 'inasistencia' ? 'Inasistencia' : r.estado_dia === 'descanso' ? 'Descanso' : '';
  const { turnoDoble, horaNocturna } = diaAnomalias(r);
  // Marcaciones reales (a pedido explícito del usuario, para identificar
  // anomalías: entradas tarde, salidas muy tempranas, marcaciones
  // faltantes) — se resalta en rojo cuando falta Entrada 1/Salida 1 en un
  // día "trabajado" (en descanso/inasistencia es normal que no haya
  // ninguna; que falte Entrada 2/Salida 2 también es normal — la mayoría
  // de los días no tienen un segundo turno marcado).
  const marcacionCell = (v) => v ? `<td>${escapeHtml(v)}</td>` : (estado ? '<td>—</td>' : '<td class="diff-neg">⚠ falta</td>');
  // Entrada/Salida 3-4 solo existen cuando el PDF trajo una fila de
  // continuación (turno doble) — si hay valor, se resalta (es justamente la
  // marcación que antes se perdía/no se veía).
  const extraCell = (v) => v ? `<td class="marcacion-extra">${escapeHtml(v)}</td>` : '<td>—</td>';
  const badges = (turnoDoble ? ' <span class="badge-anomalia badge-doble" title="Más de un turno el mismo día (fila de continuación en el PDF)">🔁 2º turno</span>' : '')
    + (horaNocturna ? ' <span class="badge-anomalia badge-nocturna" title="Generó horas extra nocturnas (Hen/Hefn)">🌙 Nocturna</span>' : '');
  const rowCls = [turnoDoble ? 'anomalia-doble' : '', horaNocturna ? 'anomalia-nocturna' : ''].filter(Boolean).join(' ');
  return `<tr class="${rowCls}"><td class="left">${nom} ${String(r.fecha).slice(0, 10)}${badges}</td>${marcacionCell(r.entrada1)}${marcacionCell(r.salida1)}<td>${r.entrada2 || '—'}</td><td>${r.salida2 || '—'}</td>${extraCell(r.entrada3)}${extraCell(r.salida3)}${extraCell(r.entrada4)}${extraCell(r.salida4)}<td>${fmt(r.total)}</td><td>${fmt(r.he)}</td><td>${fmt(r.hen)}</td><td>${fmt(r.hefd)}</td><td>${fmt(r.hefn)}</td><td><b>${fmt(horaExtraDelDia(r))}</b></td><td class="left">${estado}</td></tr>`;
}

// Texto del rango acotado ("semana del X al Y", o "mes1 a mes2" si la racha
// cruza varios periodos) para mostrarlo en el título del detalle — así queda
// claro que NO es todo el historial de la persona.
function horasPeriodoRangoLabel(desde, hasta, gran) {
  if (!gran || !desde || !hasta) return '';
  const a = horasPeriodLabel(desde, gran);
  return desde === hasta ? a : `${a} a ${horasPeriodLabel(hasta, gran)}`;
}

function renderHorasEmpleadoDetalle() {
  const box = el('horasEmpleadoDetalle');
  let rows = (horasEmpleadoSel && horasCtx) ? horasCtx.scopedAll.filter(r => r.empleado_id === horasEmpleadoSel) : [];
  // Acota al rango exacto de la fila en la que se hizo clic (ver
  // horasEmpleadoPeriodo* más arriba) — a pedido explícito del usuario, en
  // vez de mostrar todo el historial de la persona.
  if (rows.length && horasEmpleadoPeriodoGran && horasEmpleadoPeriodoDesde && horasEmpleadoPeriodoHasta) {
    rows = rows.filter(r => {
      const k = horasPeriodKeyFor(r.fecha, horasEmpleadoPeriodoGran);
      return k >= horasEmpleadoPeriodoDesde && k <= horasEmpleadoPeriodoHasta;
    });
  }
  if (!rows.length) { box.classList.add('hidden-block'); return; }
  const last = rows.reduce((m, r) => (String(r.fecha) > String(m.fecha) ? r : m), rows[0]);
  const t = sumDesglose(rows);
  const fila = ([k, label]) => `<tr><td class="left">${label}</td><td>${fmt(t[k])}</td></tr>`;
  const dias = rows.slice().sort((a, b) => (String(a.fecha) < String(b.fecha) ? -1 : 1)).map(horasDiaRowHtml).join('');
  const rangoLabel = horasPeriodoRangoLabel(horasEmpleadoPeriodoDesde, horasEmpleadoPeriodoHasta, horasEmpleadoPeriodoGran);
  box.innerHTML = `<div class="dash-table-title">Detalle de ${escapeHtml(last.empleado_nombre)} — ${escapeHtml(last.sede_name)}${last.cargo ? ' · ' + escapeHtml(last.cargo) : ''}${rangoLabel ? ' · ' + escapeHtml(rangoLabel) : ''} <button type="button" class="btn-tiny" id="horasEmpleadoCerrar" style="float:right">✕ Cerrar</button></div>
    <div class="dash-charts">
      <div class="table-scroll"><table class="dash-table"><thead><tr><th class="left">Hora extra</th><th>Total</th></tr></thead><tbody>${TIPOS_HORA_EXTRA.map(fila).join('')}<tr><td class="left"><b>Total general horas extra</b></td><td><b>${fmt(t.extra)}</b></td></tr></tbody></table></div>
      <div class="table-scroll"><table class="dash-table"><thead><tr><th class="left">Otras horas del documento</th><th>Total</th></tr></thead><tbody>${TIPOS_HORA_OTROS.map(fila).join('')}<tr><td class="left"><b>Total trabajado</b></td><td><b>${fmt(t.total)}</b></td></tr></tbody></table></div>
    </div>
    <div class="dash-table-legend"><span class="badge-anomalia badge-doble">🔁 2º turno</span> día con más de un turno marcado (revisar si es correcto) · <span class="badge-anomalia badge-nocturna">🌙 Nocturna</span> generó hora extra nocturna</div>
    <div class="table-scroll" style="max-height:340px"><table class="dash-table"><thead>${HORAS_DIA_TABLE_HEADER}</thead><tbody>${dias}</tbody></table></div>`;
  box.classList.remove('hidden-block');
  el('horasEmpleadoCerrar').addEventListener('click', () => { horasEmpleadoSel = null; horasEmpleadoPeriodoDesde = horasEmpleadoPeriodoHasta = horasEmpleadoPeriodoGran = null; renderHorasEmpleadoDetalle(); });
}

// ---------------- "Informe H.E Planta" (tarjeta standalone en Reportes) ----------------
// A diferencia de "⏱ Horas Extras" (PDV), que vive DENTRO del dashboard
// unificado de "📊 Informes" como una sub-vista más, este informe es su
// PROPIA tarjeta (reportesHorasPlantaCard, al lado de "📊 Informes" en
// reportesTypeTabs) — precisamente para poder restringirlo por separado: el
// rol 'planta' solo tiene acceso a /api/horas-extras-planta (ver
// server/index.js), así que no puede cargar el resto del dashboard unificado
// (balance/ventas/mermas) aunque solo fuera para mostrar en blanco las otras
// sub-vistas. Mismo patrón visual/alertas que renderReportesHorasView, con
// su propio estado (no comparte reportesHorasSelectedPeriods ni el popover
// de fechas de Balance/Mermas/Horas PDV).
let horasPlantaAllDias = null; // filas crudas de horas_extra_planta_dias (todas las sedes)
let chartHorasPlantaTiempo, chartHorasPlantaRanking, chartHorasPlantaSedes;
let horasPlantaSelectedPeriods = null; // Set<periodKey> | null (null = todos)
let horasPlantaFechaDesde = null, horasPlantaFechaHasta = null; // calendario Desde/Hasta exacto
let horasPlantaEmpleadoSel = null, horasPlantaCtx = null;
let horasPlantaEmpleadoPeriodoDesde = null, horasPlantaEmpleadoPeriodoHasta = null, horasPlantaEmpleadoPeriodoGran = null;

async function loadHorasPlantaReportesData() {
  el('reportesHorasPlantaView').classList.add('hidden-block');
  el('horasPlantaReportesErrorBanner').classList.add('hidden-block');
  el('horasPlantaReportesLoadingHint').classList.remove('hidden-block');
  el('horasPlantaReportesLoadingHint').textContent = 'Cargando historial…';
  try {
    const { dias, fromCache } = await horasExtrasPlantaApi.getAllDias();
    horasPlantaAllDias = dias || [];
    if (!horasPlantaAllDias.length) {
      el('horasPlantaReportesLoadingHint').textContent = 'Todavía no hay horas extra de planta guardadas en el historial.';
      return;
    }
    el('horasPlantaReportesLoadingHint').classList.toggle('hidden-block', !fromCache);
    if (fromCache) el('horasPlantaReportesLoadingHint').textContent = 'Mostrando el último historial disponible en este equipo (sin conexión con el servidor ahora mismo).';
    el('reportesHorasPlantaView').classList.remove('hidden-block');
    el('horasPlantaDownloadBtn').disabled = false;
    renderReportesHorasPlantaView();
  } catch (err) {
    el('horasPlantaReportesLoadingHint').classList.add('hidden-block');
    const b = el('horasPlantaReportesErrorBanner');
    b.classList.remove('hidden-block');
    b.innerHTML = '⚠ No se pudo cargar el historial: ' + escapeHtml(err.message);
  }
}

function renderHorasPlantaPeriodPopover(periodKeys, periodLabelOf) {
  const list = el('horasPlantaPeriodList');
  list.innerHTML = periodKeys.slice().reverse().map(k => {
    const checked = !horasPlantaSelectedPeriods || horasPlantaSelectedPeriods.has(k);
    return `<label><input type="checkbox" data-period="${escapeHtml(k)}" ${checked ? 'checked' : ''}> ${escapeHtml(periodLabelOf(k))}</label>`;
  }).join('');
  list.querySelectorAll('input[type=checkbox]').forEach(cb => {
    cb.addEventListener('change', () => {
      if (!horasPlantaSelectedPeriods) horasPlantaSelectedPeriods = new Set(periodKeys);
      const k = cb.dataset.period;
      if (cb.checked) horasPlantaSelectedPeriods.add(k);
      else if (horasPlantaSelectedPeriods.size > 1) horasPlantaSelectedPeriods.delete(k);
      else cb.checked = true; // siempre debe quedar al menos 1 periodo
      if (horasPlantaSelectedPeriods.size === periodKeys.length) horasPlantaSelectedPeriods = null;
      renderReportesHorasPlantaView();
    });
  });
  const n = horasPlantaSelectedPeriods ? horasPlantaSelectedPeriods.size : periodKeys.length;
  el('horasPlantaPeriodBtn').textContent = n === periodKeys.length ? '📅 Fechas (todas)' : `📅 Fechas (${n})`;
}

function initHorasPlantaPeriodPopover() {
  const btn = el('horasPlantaPeriodBtn'), popover = el('horasPlantaPeriodPopover');
  btn.addEventListener('click', (e) => { e.stopPropagation(); popover.classList.toggle('hidden-block'); });
  document.addEventListener('click', (e) => { if (!popover.contains(e.target) && e.target !== btn) popover.classList.add('hidden-block'); });
  el('horasPlantaPeriodAllBtn').addEventListener('click', () => {
    horasPlantaSelectedPeriods = null;
    popover.querySelectorAll('input[type=checkbox]').forEach(cb => { cb.checked = true; });
    renderReportesHorasPlantaView();
  });
  el('horasPlantaPeriodNoneBtn').addEventListener('click', () => {
    const boxes = Array.from(popover.querySelectorAll('input[type=checkbox]'));
    if (!boxes.length) return;
    horasPlantaSelectedPeriods = new Set([boxes[0].dataset.period]); // siempre queda al menos 1
    renderReportesHorasPlantaView();
  });
}

function renderReportesHorasPlantaView() {
  if (!horasPlantaAllDias || !horasPlantaAllDias.length) return;

  // Calendario EXACTO (Desde/Hasta) — ver renderReportesHorasView (PDV).
  const baseDias = (horasPlantaFechaDesde || horasPlantaFechaHasta)
    ? horasPlantaAllDias.filter(r => {
        const f = String(r.fecha).slice(0, 10);
        return (!horasPlantaFechaDesde || f >= horasPlantaFechaDesde) && (!horasPlantaFechaHasta || f <= horasPlantaFechaHasta);
      })
    : horasPlantaAllDias;

  // Calendario propio (el botón "📅 Fechas"): con un solo mes/año cargado se baja a semanas.
  let gran = el('horasPlantaReportesGranularity').value;
  let cal = aggregateHorasBySede(baseDias, gran);
  if (cal.periodKeysSorted.length < 2 && gran !== 'week') { gran = 'week'; cal = aggregateHorasBySede(baseDias, gran); }
  renderHorasPlantaPeriodPopover(cal.periodKeysSorted, k => (cal.byPeriod.get(k) || [])[0]?.periodLabel || k);
  const selectedSet = horasPlantaSelectedPeriods || new Set(cal.periodKeysSorted);
  const scopedAll = baseDias.filter(r => selectedSet.has(horasPeriodKeyFor(r.fecha, gran)));

  const sedeSel = el('horasPlantaReportesSedeFilter');
  const prevSede = sedeSel.value;
  const allSedeNames = Array.from(new Set(horasPlantaAllDias.map(r => r.sede_name))).sort();
  sedeSel.innerHTML = '<option value="">Todas las sedes</option>' + allSedeNames.map(s => `<option>${escapeHtml(s)}</option>`).join('');
  if (allSedeNames.includes(prevSede)) sedeSel.value = prevSede;
  const sedeFilter = sedeSel.value;

  const rowsInSede = sedeFilter ? scopedAll.filter(r => r.sede_name === sedeFilter) : scopedAll;
  const empleadoNames = Array.from(new Map(rowsInSede.map(r => [r.empleado_id, r.empleado_nombre])).entries());
  el('horasPlantaEmpleadoList').innerHTML = empleadoNames.map(([, nombre]) => `<option value="${escapeHtml(nombre)}">`).join('');
  const empleadoQuery = removeAccents(el('horasPlantaReportesEmpleadoFilter').value.trim()).toLowerCase();
  const rows = empleadoQuery ? rowsInSede.filter(r => removeAccents(r.empleado_nombre || '').toLowerCase().includes(empleadoQuery)) : rowsInSede;

  const { lastWeek, alertas } = computeHorasAlertas(scopedAll, sedeFilter);
  const lastWeekLabel = lastWeek ? horasPeriodLabel(lastWeek, 'week') : null;
  const corte = horasCorteLabel(horasPlantaAllDias);
  const rojos = alertas.filter(a => a.nivel === 'rojo');
  const amarillos = alertas.filter(a => a.nivel === 'amarillo');
  const topEmpleado = alertas[0];
  const totalHorasExtraAcumulado = rowsInSede.reduce((a, r) => a + horaExtraDelDia(r), 0);

  el('horasPlantaReportesKpiGrid').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Horas extra acumuladas${sedeFilter ? ' — ' + escapeHtml(sedeFilter) : ' (total, todas las sedes)'}</div><div class="kpi-value">${fmt(totalHorasExtraAcumulado)}</div></div>
    <div class="kpi-card"><div class="kpi-label">Empleados con historial</div><div class="kpi-value">${new Set(rowsInSede.map(r => r.empleado_id)).size}</div></div>
    <div class="kpi-card ${rojos.length ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">🔴 Pasados del límite (${LIMITE_SEMANAL}h/semana)</div><div class="kpi-value">${rojos.length}</div></div>
    <div class="kpi-card ${amarillos.length ? 'kpi-neg' : 'kpi-pos'}"><div class="kpi-label">🟡 Por pasarse (≥ ${UMBRAL_ALERTA}h/semana)</div><div class="kpi-value">${amarillos.length}</div></div>
    <div class="kpi-card"><div class="kpi-label">Más horas extra — ${lastWeekLabel || 'última semana'}</div><div class="kpi-value" style="font-size:15px">${topEmpleado ? escapeHtml(topEmpleado.nombre) + ' — ' + fmt(topEmpleado.horaExtraSemana) + 'h' : '—'}</div></div>`;

  el('horasPlantaAlertasTitle').textContent = 'Alertas — ' + (lastWeekLabel || 'última semana completa con datos');
  el('horasPlantaAlertasTableBody').innerHTML = alertas.filter(a => a.nivel !== 'verde').map(a => {
    const icon = a.nivel === 'rojo' ? '🔴 Pasado' : '🟡 Por pasarse';
    const cls = a.nivel === 'rojo' ? 'diff-neg' : '';
    return `<tr class="row-click" data-emp="${escapeHtml(a.empleadoId)}" data-period-desde="${escapeHtml(lastWeek || '')}" data-period-hasta="${escapeHtml(lastWeek || '')}" data-period-gran="week" title="Ver el detalle de esta persona"><td class="left">${escapeHtml(a.nombre)}</td><td class="left">${escapeHtml(a.sedeName)}</td><td class="left">${escapeHtml(a.cargo || '—')}</td><td class="${cls}">${fmt(a.horaExtraSemana)}</td><td>${icon}</td></tr>`;
  }).join('') || `<tr><td colspan="5" class="left hint">Nadie en alerta en ${lastWeekLabel ? 'la ' + lastWeekLabel : 'la última semana con datos'}.</td></tr>`;

  renderHorasRachasTable(scopedAll, sedeFilter, 'horasPlantaRachasTableBody');

  // "Acumulado por sede" (cada punto) — mismo criterio que renderReportesHorasView
  // (PDV): con una sola sede filtrada repite el KPI de arriba, se esconde.
  el('chartHorasPlantaSedesWrap').classList.toggle('hidden-block', Boolean(sedeFilter));
  if (chartHorasPlantaSedes) { chartHorasPlantaSedes.destroy(); chartHorasPlantaSedes = null; }
  if (!sedeFilter) {
    const sedesAcc = Array.from(cal.bySede.entries())
      .map(([sedeName, points]) => [sedeName, points.filter(p => selectedSet.has(p.periodKey)).reduce((a, p) => a + p.horaExtra, 0)])
      .sort((a, b) => b[1] - a[1]);
    chartHorasPlantaSedes = new Chart(el('chartHorasPlantaSedes').getContext('2d'), {
      type: 'bar', data: { labels: sedesAcc.map(([s]) => s), datasets: [{ data: sedesAcc.map(([, v]) => v), backgroundColor: chartColors(sedesAcc.map(([, v]) => v), 'reportesHorasPlantaView'), borderRadius: 6 }] },
      options: dashboardChartOptions(['Horas extra acumuladas por sede', 'Informe con corte a ' + corte], 'reportesHorasPlantaView')
    });
  }

  renderHorasCargoQuincenaTable(scopedAll, sedeFilter, {
    tableBody: 'horasPlantaCargoQuincenaTableBody', totalQ1: 'horasPlantaCargoQuincenaTotalQ1', totalQ2: 'horasPlantaCargoQuincenaTotalQ2', total: 'horasPlantaCargoQuincenaTotal'
  });

  const sedeData = aggregateHorasBySede(rows, gran);
  const tiempoLabels = sedeData.periodKeysSorted.map(k => (sedeData.byPeriod.get(k) || [])[0]?.periodLabel || k);
  const tiempoValues = sedeData.periodKeysSorted.map(k => (sedeData.byPeriod.get(k) || []).reduce((a, p) => a + p.horaExtra, 0));
  if (chartHorasPlantaTiempo) chartHorasPlantaTiempo.destroy();
  chartHorasPlantaTiempo = new Chart(el('chartHorasPlantaTiempo').getContext('2d'), {
    type: 'line', data: { labels: tiempoLabels, datasets: [{ label: 'Horas extra', data: tiempoValues, borderColor: SEDE_PALETTE[0], backgroundColor: SEDE_PALETTE[0], tension: .25 }] },
    options: dashboardChartOptions(['Horas extra en el tiempo' + (sedeFilter ? ' — ' + sedeFilter : ''), 'Informe con corte a ' + corte], 'reportesHorasPlantaView')
  });

  const top = findTopEmpleados(rows, 12);
  const rankLabels = top.map(e => e.nombre);
  const rankValues = top.map(e => e.horaExtra);
  if (chartHorasPlantaRanking) chartHorasPlantaRanking.destroy();
  chartHorasPlantaRanking = new Chart(el('chartHorasPlantaRanking').getContext('2d'), {
    type: 'bar', data: { labels: rankLabels, datasets: [{ data: rankValues, backgroundColor: chartColors(rankValues, 'reportesHorasPlantaView'), borderRadius: 6 }] },
    options: Object.assign(dashboardChartOptions(['Ranking de horas extra por empleado' + (sedeFilter ? ' — ' + sedeFilter : ''), 'Informe con corte a ' + corte], 'reportesHorasPlantaView'), { indexAxis: 'y', onClick: (evt, els) => { if (els.length) { horasPlantaEmpleadoSel = top[els[0].index].empleadoId; horasPlantaEmpleadoPeriodoDesde = horasPlantaEmpleadoPeriodoHasta = horasPlantaEmpleadoPeriodoGran = null; renderHorasPlantaEmpleadoDetalle(); el('horasPlantaEmpleadoDetalle').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } } })
  });

  const empData = aggregateHorasByEmpleado(rows, gran);
  const detalleRows = [];
  empData.byEmpleado.forEach(entry => entry.points.forEach(p => detalleRows.push({ ...p })));
  detalleRows.sort((a, b) => (a.periodKey < b.periodKey ? 1 : -1));
  el('horasPlantaReportesTableBody').innerHTML = detalleRows.map(r => {
    const cls = r.horaExtra > LIMITE_SEMANAL && gran === 'week' ? 'diff-neg' : '';
    return `<tr class="row-click" data-emp="${escapeHtml(r.empleadoId)}" data-period-desde="${escapeHtml(r.periodKey)}" data-period-hasta="${escapeHtml(r.periodKey)}" data-period-gran="${gran}" title="Ver el detalle de esta persona"><td class="left">${escapeHtml(r.nombre)}</td><td class="left">${escapeHtml(r.sedeName)}</td><td class="left">${escapeHtml(r.periodLabel)}</td><td>${fmt(r.he)}</td><td>${fmt(r.hen)}</td><td>${fmt(r.hefd)}</td><td>${fmt(r.hefn)}</td><td class="${cls}"><b>${fmt(r.horaExtra)}</b></td><td>${fmt(r.total)}</td></tr>`;
  }).join('') || '<tr><td colspan="9" class="left hint">Sin datos para este filtro.</td></tr>';
  horasPlantaCtx = { scopedAll, gran };
  renderHorasPlantaEmpleadoDetalle();
}

function renderHorasPlantaEmpleadoDetalle() {
  const box = el('horasPlantaEmpleadoDetalle');
  let rows = (horasPlantaEmpleadoSel && horasPlantaCtx) ? horasPlantaCtx.scopedAll.filter(r => r.empleado_id === horasPlantaEmpleadoSel) : [];
  if (rows.length && horasPlantaEmpleadoPeriodoGran && horasPlantaEmpleadoPeriodoDesde && horasPlantaEmpleadoPeriodoHasta) {
    rows = rows.filter(r => {
      const k = horasPeriodKeyFor(r.fecha, horasPlantaEmpleadoPeriodoGran);
      return k >= horasPlantaEmpleadoPeriodoDesde && k <= horasPlantaEmpleadoPeriodoHasta;
    });
  }
  if (!rows.length) { box.classList.add('hidden-block'); return; }
  const last = rows.reduce((m, r) => (String(r.fecha) > String(m.fecha) ? r : m), rows[0]);
  const t = sumDesglose(rows);
  const fila = ([k, label]) => `<tr><td class="left">${label}</td><td>${fmt(t[k])}</td></tr>`;
  const dias = rows.slice().sort((a, b) => (String(a.fecha) < String(b.fecha) ? -1 : 1)).map(horasDiaRowHtml).join('');
  const rangoLabel = horasPeriodoRangoLabel(horasPlantaEmpleadoPeriodoDesde, horasPlantaEmpleadoPeriodoHasta, horasPlantaEmpleadoPeriodoGran);
  box.innerHTML = `<div class="dash-table-title">Detalle de ${escapeHtml(last.empleado_nombre)} — ${escapeHtml(last.sede_name)}${last.cargo ? ' · ' + escapeHtml(last.cargo) : ''}${rangoLabel ? ' · ' + escapeHtml(rangoLabel) : ''} <button type="button" class="btn-tiny" id="horasPlantaEmpleadoCerrar" style="float:right">✕ Cerrar</button></div>
    <div class="dash-charts">
      <div class="table-scroll"><table class="dash-table"><thead><tr><th class="left">Hora extra</th><th>Total</th></tr></thead><tbody>${TIPOS_HORA_EXTRA.map(fila).join('')}<tr><td class="left"><b>Total general horas extra</b></td><td><b>${fmt(t.extra)}</b></td></tr></tbody></table></div>
      <div class="table-scroll"><table class="dash-table"><thead><tr><th class="left">Otras horas del documento</th><th>Total</th></tr></thead><tbody>${TIPOS_HORA_OTROS.map(fila).join('')}<tr><td class="left"><b>Total trabajado</b></td><td><b>${fmt(t.total)}</b></td></tr></tbody></table></div>
    </div>
    <div class="dash-table-legend"><span class="badge-anomalia badge-doble">🔁 2º turno</span> día con más de un turno marcado (revisar si es correcto) · <span class="badge-anomalia badge-nocturna">🌙 Nocturna</span> generó hora extra nocturna</div>
    <div class="table-scroll" style="max-height:340px"><table class="dash-table"><thead>${HORAS_DIA_TABLE_HEADER}</thead><tbody>${dias}</tbody></table></div>`;
  box.classList.remove('hidden-block');
  el('horasPlantaEmpleadoCerrar').addEventListener('click', () => { horasPlantaEmpleadoSel = null; horasPlantaEmpleadoPeriodoDesde = horasPlantaEmpleadoPeriodoHasta = horasPlantaEmpleadoPeriodoGran = null; renderHorasPlantaEmpleadoDetalle(); });
}

// Vuelve a pedir el historial completo a la API (en vez de usar lo que ya
// está en memoria) antes de generar el HTML — mismo criterio que
// downloadReportesReport, para no exportar un informe desactualizado si el
// usuario acaba de guardar algo nuevo sin recargar la pantalla.
async function downloadHorasPlantaReport() {
  if (!horasPlantaAllDias) return;
  const btn = el('horasPlantaDownloadBtn');
  const originalText = btn.textContent;
  const errBanner = el('horasPlantaReportesErrorBanner');
  errBanner.classList.add('hidden-block');
  btn.disabled = true; btn.textContent = 'Generando…';
  try {
    // Sin .catch() a un respaldo viejo — ver el mismo comentario en
    // downloadReportesReport: mejor que falle con un aviso claro que
    // entregar un informe que le falte lo más reciente sin que se note.
    const { dias } = await horasExtrasPlantaApi.getAllDias();
    horasPlantaAllDias = dias || horasPlantaAllDias;
    const html = buildHorasExtrasPlantaReportHtml(horasPlantaAllDias, chartJsRawSource, { appBuild: APP_BUILD });
    downloadBlob(html, stampName('informe_he_planta'), 'text/html');
  } catch (err) {
    errBanner.classList.remove('hidden-block');
    errBanner.innerHTML = '⚠ No se pudo generar el informe con los datos más recientes del servidor (' + escapeHtml(err.message) + '). Vuelve a intentarlo — así se evita descargar un informe incompleto.';
  } finally {
    btn.disabled = false; btn.textContent = originalText;
  }
}

// Informe exclusivo del rol 'gestionh' — mismo informe interactivo que ya
// existe para Horas Extras PDV (reusa buildHorasExtrasPlantaReportHtml, que
// solo depende de la FORMA de las filas, no de cuál tabla vinieron), pero
// generado por su cuenta: 'gestionh' nunca visita Reportes > Horas Extras
// (esa vista viene mezclada con Mermas/Ventas/Margen, lo que el usuario
// pidió explícitamente evitar), así que se pide el historial fresco acá
// mismo en vez de depender de horasExtrasAllDias ya cargado.
async function downloadGestionHReport() {
  const btn = el('gestionHDownloadBtn');
  const hint = el('gestionHHint');
  const originalText = btn.textContent;
  btn.disabled = true; btn.textContent = 'Generando…'; hint.textContent = '';
  try {
    const { dias } = await horasExtrasApi.getAllDias();
    if (!dias || !dias.length) { hint.textContent = 'Todavía no hay horas extra guardadas en el historial.'; return; }
    const html = buildHorasExtrasPlantaReportHtml(dias, chartJsRawSource, {
      appBuild: APP_BUILD,
      title: 'Informe de Horas Extras — Carnes Brangus',
      heading: 'Informe de Horas Extras'
    });
    downloadBlob(html, stampName('informe_horas_extras'), 'text/html');
  } catch (err) {
    hint.textContent = '⚠ No se pudo generar el informe: ' + err.message;
  } finally {
    btn.disabled = false; btn.textContent = originalText;
  }
}


// ---------------- Modo claro/oscuro (paneles tipo dashboard) ----------------
// Los 6 paneles con fondo oscuro ("estilo Power BI") son los únicos oscuros
// de la app — el resto ya usa el tema claro "Sello de Calidad". Reusa las
// variables --dv-* ya definidas para el estilo "minimalista" (blanco) en vez
// de inventar un tema nuevo — ver el bloque de comentario en main.css sobre
// los 5 estilos seleccionables del Panel comparativo.
const DASH_STYLE_CONTAINER_IDS = ['dashboardView', 'balanceResultsView', 'reportesView', 'reportesMovView', 'reportesAudView', 'reportesHorasPlantaView'];
let themeMode = localStorage.getItem('themeMode') || 'dark';

function applyThemeMode() {
  const styleId = themeMode === 'light' ? 'minimalista' : app.dashStyleId;
  DASH_STYLE_CONTAINER_IDS.forEach(id => { const node = el(id); if (node) node.dataset.dashStyle = styleId; });
  const btn = el('themeModeToggleBtn');
  if (btn) btn.textContent = themeMode === 'light' ? '☀️ Modo claro' : '🌙 Modo oscuro';
  if (window.__dashData) { renderSedeChart(window.__dashData); renderCategoryChart(window.__dashData, el('filterSede').value); }
  if (reportesWeeks) renderReportes();
  if (movHistWeeks) renderMovHist();
  if (audHistAudits) renderAudReportes();
  if (horasPlantaAllDias) renderReportesHorasPlantaView();
}

function toggleThemeMode() {
  themeMode = themeMode === 'light' ? 'dark' : 'light';
  try { localStorage.setItem('themeMode', themeMode); } catch { /* almacenamiento no disponible: se ignora */ }
  applyThemeMode();
}

// ---------------- Autenticación ----------------
// El servidor es la autoridad real (ver server/auth.js: requireAuth/
// requireFullAccess se aplican a CADA request /api/*) — esto de acá es solo
// para que la pantalla muestre lo correcto; un 403 del backend sigue siendo
// la última palabra aunque algo quedara visible por error.
let currentUser = null; // { username, displayName, role } | null

// Oculta del todo lo que el rol 'planta' no debe ver: en la pantalla
// inicial, todas las tarjetas de carga menos "Horas Extras Planta"; dentro
// de Reportes, todas las pestañas menos "Informe H.E Planta" (a la que se
// cambia automáticamente). El rol 'full' (Johana) ve todo ESO, pero el
// panel "👥 Usuarios" queda exclusivo de 'admin' (Andrés, el creador de la
// plataforma) — ni 'full' ni 'planta' lo ven, a pedido explícito del
// usuario. Reaplicar esta función con currentUser=null (logout) restaura
// todo lo demás.
function applyRoleRestrictions() {
  const isPlanta = currentUser && currentUser.role === 'planta';
  const isAdmin = currentUser && currentUser.role === 'admin';
  ['modeBalanceBtn', 'modeMovimientosBtn', 'modeVentasBtn', 'modeHorasExtrasBtn', 'modeAuditoriasBtn'].forEach(id => {
    el(id).classList.toggle('hidden-block', isPlanta);
  });
  ['reportesTypeBalanceBtn', 'reportesUploadBalanceBtn', 'reportesTypeMovimientosBtn', 'reportesTypeAuditoriasBtn', 'reportesTypeVentasBtn'].forEach(id => {
    el(id).classList.toggle('hidden-block', isPlanta);
  });
  el('reportesTypeUsuariosBtn').classList.toggle('hidden-block', !isAdmin);
  if (isPlanta) switchReportesType('horasPlanta');
  // Si alguien sin ser 'admin' queda viendo "👥 Usuarios" (p. ej. un cambio
  // de sesión en la misma pestaña sin recargar), se saca de ahí de una vez
  // — la pestaña ya está oculta arriba, pero esto además limpia la tarjeta.
  else if (!isAdmin && reportesType === 'usuarios') switchReportesType('balance');
}

// Sondeo periódico de /api/auth/me mientras la sesión está abierta — además
// de confirmar que sigue siendo válida (y cerrar sola si ya no lo es, p. ej.
// porque se cambió la clave desde otro lado), cada llamada cuenta como
// actividad en el servidor (ver touchLastSeen en server/auth.js), así que
// alguien con la pestaña abierta pero sin tocar nada sigue apareciendo "en
// línea" en el panel de Usuarios.
let heartbeatTimer = null;
function startHeartbeat() {
  if (heartbeatTimer || location.protocol === 'file:') return; // doble clic: sin servidor, nada que sondear
  heartbeatTimer = setInterval(async () => {
    let u;
    try { u = await authClient.getCurrentUser(); } catch { return; } // sin conexión ahora mismo: se reintenta en el próximo tick
    if (!u) { stopHeartbeat(); currentUser = null; showLoginScreen(); } // la sesión expiró o se cerró desde otro lado
  }, 60000);
}
function stopHeartbeat() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

function showAuthenticated() {
  el('loginScreen').classList.add('hidden-block');
  el('userBadge').classList.remove('hidden-block');
  el('userBadgeName').textContent = currentUser.displayName || currentUser.username;
  applyRoleRestrictions();
  // 'gestionh' (Gestión Humana) nunca ve el tablero normal — ni siquiera el
  // menú "¿Qué quieres hacer?" — solo la pantalla de descarga del informe de
  // Horas Extras (ver gestionHScreen en index.html).
  if (currentUser.role === 'gestionh') {
    el('modeChoiceCard').classList.add('hidden-block');
    el('gestionHScreen').classList.remove('hidden-block');
  } else {
    el('gestionHScreen').classList.add('hidden-block');
    el('modeChoiceCard').classList.remove('hidden-block');
    switchFlow('choice');
  }
  startHeartbeat();
}

function showLoginScreen() {
  stopHeartbeat();
  stopUsuariosAutoRefresh();
  el('modeChoiceCard').classList.add('hidden-block');
  el('gestionHScreen').classList.add('hidden-block');
  el('userBadge').classList.add('hidden-block');
  el('loginScreen').classList.remove('hidden-block');
}

async function bootstrapAuth() {
  // La versión "doble clic" (dist/index.html, ver vite.config.js) no tiene
  // backend — abre como file:// y no hay ningún servidor contra el cual
  // iniciar sesión. El login real es para la versión web (Render), así que
  // acá se preserva el comportamiento de siempre: acceso directo, sin login
  // (mismo criterio que ensureLatestVersion() para distinguir esta variante).
  if (location.protocol === 'file:') {
    currentUser = { username: 'local', displayName: 'Local', role: 'full' };
    showAuthenticated();
    return;
  }
  try {
    currentUser = await authClient.getCurrentUser();
  } catch {
    // Sin conexión con el servidor: nunca se asume una sesión válida sin
    // confirmación del propio servidor (ver src/auth/authClient.js).
    currentUser = null;
  }
  if (currentUser) showAuthenticated(); else showLoginScreen();
}

async function handleLoginSubmit() {
  const username = el('loginUsernameInput').value.trim();
  const password = el('loginPasswordInput').value;
  const banner = el('loginErrorBanner');
  banner.classList.add('hidden-block');
  if (!username || !password) {
    banner.textContent = '⚠ Escribe usuario y clave.';
    banner.classList.remove('hidden-block');
    return;
  }
  const btn = el('loginSubmitBtn');
  const originalText = btn.textContent;
  btn.disabled = true; btn.textContent = 'Entrando…';
  try {
    const { username: u, displayName, role } = await authClient.login(username, password);
    currentUser = { username: u, displayName, role };
    el('loginPasswordInput').value = '';
    showAuthenticated();
  } catch (err) {
    banner.textContent = '⚠ ' + (err.message || 'Usuario o clave incorrectos.');
    banner.classList.remove('hidden-block');
  } finally {
    btn.disabled = false; btn.textContent = originalText;
  }
}

async function handleLogout() {
  try { await authClient.logout(); } catch { /* best-effort: igual se limpia la sesión del lado del cliente */ }
  currentUser = null;
  showLoginScreen();
}

// ---------------- Panel "👥 Usuarios" (quién está en línea, último ingreso) ----------------
// Solo lo ve el rol 'full' (ver applyRoleRestrictions) — y el servidor lo
// exige de nuevo igual (GET /api/auth/users con requireFullAccess), así que
// no depende de que la pantalla oculte la pestaña.
function formatRelativeTime(iso) {
  if (!iso) return '—';
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return 'hace instantes';
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `hace ${h} h`;
  return new Date(iso).toLocaleString('es-CO');
}

async function loadUsuariosReportesData() {
  el('usuariosView').classList.add('hidden-block');
  el('usuariosErrorBanner').classList.add('hidden-block');
  el('usuariosLoadingHint').classList.remove('hidden-block');
  el('usuariosLoadingHint').textContent = 'Cargando…';
  try {
    const { users } = await authClient.getUsersStatus();
    renderUsuariosTable(users || []);
    el('usuariosLoadingHint').classList.add('hidden-block');
    el('usuariosView').classList.remove('hidden-block');
  } catch (err) {
    el('usuariosLoadingHint').classList.add('hidden-block');
    const b = el('usuariosErrorBanner');
    b.classList.remove('hidden-block');
    b.innerHTML = '⚠ No se pudo cargar: ' + escapeHtml(err.message);
  }
}

const USER_ROLE_LABELS = { full: 'Acceso total', planta: 'Horas Extras Planta', gestionh: 'Horas Extras (Gestión Humana)', admin: 'Administrador' };
function renderUsuariosTable(users) {
  el('usuariosTableBody').innerHTML = users.map(u => {
    const estado = u.online ? '🟢 En línea' : '⚫ Desconectado';
    const uid = 'resetpw_' + u.username.replace(/[^a-z0-9]/gi, '_');
    return `<tr>
      <td>${escapeHtml(u.username)}</td><td>${escapeHtml(u.displayName)}</td><td>${escapeHtml(USER_ROLE_LABELS[u.role] || u.role)}</td><td>${estado}</td>
      <td>${u.lastLoginAt ? escapeHtml(new Date(u.lastLoginAt).toLocaleString('es-CO')) : 'nunca'}</td><td>${escapeHtml(formatRelativeTime(u.lastSeenAt))}</td>
      <td><input type="password" id="${uid}" placeholder="Clave nueva" autocomplete="new-password" style="width:120px"> <button class="btn-tiny" data-reset-user="${escapeHtml(u.username)}" data-reset-uid="${uid}">Cambiar</button></td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="hint">Sin usuarios.</td></tr>';
}

// Mientras la pestaña "👥 Usuarios" está abierta, se refresca sola cada 20s
// (el estado "en línea" de los DEMÁS no se actualiza con el heartbeat propio
// de este usuario) — se detiene al salir de la pestaña (switchReportesType)
// o al cerrar sesión, para no sondear de fondo sin necesidad.
let usuariosRefreshTimer = null;
function startUsuariosAutoRefresh() {
  if (usuariosRefreshTimer) return;
  usuariosRefreshTimer = setInterval(loadUsuariosReportesData, 20000);
}
function stopUsuariosAutoRefresh() {
  if (usuariosRefreshTimer) { clearInterval(usuariosRefreshTimer); usuariosRefreshTimer = null; }
}

// Cambiar clave — el servidor también exige rol 'admin' (403 para cualquier
// otro), así que este formulario solo tiene efecto real para ese usuario
// aunque alguien más lo intentara ver.
async function handleChangePasswordSubmit() {
  const currentPassword = el('changePwCurrentInput').value;
  const newPassword = el('changePwNewInput').value;
  const confirm = el('changePwConfirmInput').value;
  const errBanner = el('changePwErrorBanner'), okBanner = el('changePwSuccessBanner');
  errBanner.classList.add('hidden-block'); okBanner.classList.add('hidden-block');
  if (!currentPassword || !newPassword || !confirm) {
    errBanner.textContent = '⚠ Completa los 3 campos.';
    errBanner.classList.remove('hidden-block');
    return;
  }
  if (newPassword.length < 8) {
    errBanner.textContent = '⚠ La clave nueva debe tener al menos 8 caracteres.';
    errBanner.classList.remove('hidden-block');
    return;
  }
  if (newPassword !== confirm) {
    errBanner.textContent = '⚠ La clave nueva y su confirmación no coinciden.';
    errBanner.classList.remove('hidden-block');
    return;
  }
  const btn = el('changePwSubmitBtn');
  const originalText = btn.textContent;
  btn.disabled = true; btn.textContent = 'Cambiando…';
  try {
    await authClient.changePassword(currentPassword, newPassword);
    el('changePwCurrentInput').value = ''; el('changePwNewInput').value = ''; el('changePwConfirmInput').value = '';
    okBanner.textContent = '✓ Clave cambiada. La próxima vez que inicies sesión usa la nueva.';
    okBanner.classList.remove('hidden-block');
  } catch (err) {
    errBanner.textContent = '⚠ ' + (err.message || 'No se pudo cambiar la clave.');
    errBanner.classList.remove('hidden-block');
  } finally {
    btn.disabled = false; btn.textContent = originalText;
  }
}

// Cambiarle la clave a CUALQUIER usuario ya existente — a pedido explícito
// del usuario ("que yo pueda... cambiar la contraseña de los que ya
// existen... para no depender de ti"). El servidor también exige 'admin'.
async function handleResetUserPasswordClick(e) {
  const btn = e.target.closest('button[data-reset-user]');
  if (!btn) return;
  const errBanner = el('resetPwErrorBanner'), okBanner = el('resetPwSuccessBanner');
  errBanner.classList.add('hidden-block'); okBanner.classList.add('hidden-block');
  const input = el(btn.dataset.resetUid);
  const newPassword = input.value;
  if (!newPassword || newPassword.length < 8) {
    errBanner.textContent = '⚠ La clave nueva debe tener al menos 8 caracteres.';
    errBanner.classList.remove('hidden-block');
    return;
  }
  const originalText = btn.textContent;
  btn.disabled = true; btn.textContent = 'Cambiando…';
  try {
    await authClient.resetUserPassword(btn.dataset.resetUser, newPassword);
    input.value = '';
    okBanner.textContent = `✓ Clave de "${btn.dataset.resetUser}" cambiada.`;
    okBanner.classList.remove('hidden-block');
  } catch (err) {
    errBanner.textContent = '⚠ ' + (err.message || 'No se pudo cambiar la clave.');
    errBanner.classList.remove('hidden-block');
  } finally {
    btn.disabled = false; btn.textContent = originalText;
  }
}

// Crear usuario nuevo — a pedido explícito del usuario ("que yo pueda crear
// nuevos usuarios con contraseñas... para no depender de ti"). El servidor
// también exige 'admin'.
async function handleCreateUserSubmit() {
  const username = el('newUserUsernameInput').value.trim();
  const displayName = el('newUserDisplayNameInput').value.trim();
  const password = el('newUserPasswordInput').value;
  const role = el('newUserRoleSelect').value;
  const errBanner = el('newUserErrorBanner'), okBanner = el('newUserSuccessBanner');
  errBanner.classList.add('hidden-block'); okBanner.classList.add('hidden-block');
  if (!username || !displayName || !password) {
    errBanner.textContent = '⚠ Completa usuario, nombre y clave.';
    errBanner.classList.remove('hidden-block');
    return;
  }
  if (password.length < 8) {
    errBanner.textContent = '⚠ La clave debe tener al menos 8 caracteres.';
    errBanner.classList.remove('hidden-block');
    return;
  }
  const btn = el('newUserSubmitBtn');
  const originalText = btn.textContent;
  btn.disabled = true; btn.textContent = 'Creando…';
  try {
    await authClient.createUser(username, displayName, password, role);
    el('newUserUsernameInput').value = ''; el('newUserDisplayNameInput').value = ''; el('newUserPasswordInput').value = '';
    okBanner.textContent = `✓ Usuario "${username}" creado — ya puede iniciar sesión.`;
    okBanner.classList.remove('hidden-block');
    await loadUsuariosReportesData();
  } catch (err) {
    errBanner.textContent = '⚠ ' + (err.message || 'No se pudo crear el usuario.');
    errBanner.classList.remove('hidden-block');
  } finally {
    btn.disabled = false; btn.textContent = originalText;
  }
}

// ---------------- Init ----------------
// NOTA: los scripts type="module" siempre se ejecutan después de que el HTML
// terminó de parsearse (misma garantía que un script "defer"), así que aquí
// NO hace falta esperar 'DOMContentLoaded' — de hecho, esperar ese evento es
// una carrera: en algunos entornos ya se disparó antes de que este módulo
// termine de registrarse, y el listener nunca se ejecuta.
document.querySelectorAll('.app-build').forEach(n => { n.textContent = 'Versión de la app: ' + APP_BUILD; });
el('brandStampLogo').src = 'data:image/jpeg;base64,' + LOGO_BRANGUS_BASE64;
initDropzone();
initTemplateSelector();
initDashboardStyleSelector();
el('genBtn').addEventListener('click', generateReport);
el('downloadAllBtn').addEventListener('click', exportAllExcel);
el('tabDetalleBtn').addEventListener('click', () => switchTab('detalle'));
el('tabDashboardBtn').addEventListener('click', () => switchTab('dashboard'));
el('filterSede').addEventListener('change', onDashboardFilterChange);
el('filterCategoria').addEventListener('change', onDashboardFilterChange);

el('modeMovimientosBtn').addEventListener('click', () => switchFlow('movimientos'));
el('modeBalanceBtn').addEventListener('click', () => { balanceReturnTo = 'choice'; switchFlow('balance'); });
el('backFromMovimientosBtn').addEventListener('click', () => switchFlow('choice'));
el('backFromBalanceBtn').addEventListener('click', () => {
  const to = balanceReturnTo;
  balanceReturnTo = 'choice';
  switchFlow(to);
});
el('reportesUploadBalanceBtn').addEventListener('click', () => { balanceReturnTo = 'reportes'; switchFlow('balance'); });
initBalanceDropzones();
el('balanceSedeInput').addEventListener('change', refreshInvInicialState);
el('balanceSedeInput').addEventListener('input', updateBalanceGenerateButtonState);
el('balanceWeekStartInput').addEventListener('change', refreshInvInicialState);
el('balanceWeekEndInput').addEventListener('change', updateBalanceGenerateButtonState);
el('balanceInvInicialInput').addEventListener('input', updateBalanceGenerateButtonState);
el('balanceGenBtn').addEventListener('click', generateBalanceReport);
el('balanceSaveWeekBtn').addEventListener('click', saveBalanceWeek);
el('balanceDownloadExcelBtn').addEventListener('click', exportBalanceExcel);
el('balanceDownloadReportBtn').addEventListener('click', downloadBalanceReport);

el('modeReportesBtn').addEventListener('click', () => switchFlow('reportes'));
el('backFromReportesBtn').addEventListener('click', () => switchFlow('choice'));
el('reportesMetrica').addEventListener('change', () => { reportesSelectedPeriods = null; renderReportes(); });
el('reportesGranularity').addEventListener('change', () => { reportesSelectedPeriods = null; reportesMermasSelectedPeriods = null; reportesHorasSelectedPeriods = null; renderReportes(); });
el('reportesSedeFilter').addEventListener('change', renderReportes);
el('reportesFechaDesde').addEventListener('change', () => {
  reportesFechaDesde = el('reportesFechaDesde').value || null;
  reportesSelectedPeriods = null; reportesMermasSelectedPeriods = null; reportesHorasSelectedPeriods = null;
  renderReportes();
});
el('reportesFechaHasta').addEventListener('change', () => {
  reportesFechaHasta = el('reportesFechaHasta').value || null;
  reportesSelectedPeriods = null; reportesMermasSelectedPeriods = null; reportesHorasSelectedPeriods = null;
  renderReportes();
});
el('reportesFechaLimpiarBtn').addEventListener('click', () => {
  reportesFechaDesde = null; reportesFechaHasta = null;
  el('reportesFechaDesde').value = ''; el('reportesFechaHasta').value = '';
  reportesSelectedPeriods = null; reportesMermasSelectedPeriods = null; reportesHorasSelectedPeriods = null;
  renderReportes();
});
el('reportesDownloadBtn').addEventListener('click', () => downloadReportesReport());
el('horasDownloadBtn').addEventListener('click', () => downloadReportesReport('horas'));
document.querySelectorAll('#reportesSubViewTabs .tab-btn').forEach(btn => {
  btn.addEventListener('click', () => switchReportesSubView(btn.dataset.subview));
});
document.querySelectorAll('#reportesMermasSubTabs .tab-btn').forEach(btn => {
  btn.addEventListener('click', () => switchMermasSubView(btn.dataset.mermasSubview));
});

el('reportesTypeBalanceBtn').addEventListener('click', () => switchReportesType('balance'));
el('reportesTypeHorasPlantaBtn').addEventListener('click', () => switchReportesType('horasPlanta'));
el('reportesTypeUsuariosBtn').addEventListener('click', () => switchReportesType('usuarios'));
el('changePwSubmitBtn').addEventListener('click', handleChangePasswordSubmit);
el('newUserSubmitBtn').addEventListener('click', handleCreateUserSubmit);
el('usuariosTableBody').addEventListener('click', handleResetUserPasswordClick);
el('reportesTypeMovimientosBtn').addEventListener('click', () => switchReportesType('movimientos'));
el('reportesTypeAuditoriasBtn').addEventListener('click', () => switchReportesType('auditorias'));
wireMultiFileDropzone('movDropzone', 'movFileInput', movUploader.handleFiles);
el('movSaveWeekBtn').addEventListener('click', movUploader.saveAll);
el('reportesMermasBloque').addEventListener('change', () => { movBloqueFilter = el('reportesMermasBloque').value; renderReportes(); });
el('audReportesGranularity').addEventListener('change', renderAudReportes);
el('audReportesSedeFilter').addEventListener('change', renderAudReportes);
el('audReportesDownloadBtn').addEventListener('click', downloadAudReportesReport);

el('modeAuditoriasBtn').addEventListener('click', () => switchFlow('auditorias'));
el('backFromAuditoriasBtn').addEventListener('click', () => switchFlow('choice'));
el('audSedeInput').addEventListener('input', updateAuditSaveState);
el('audDateInput').addEventListener('change', updateAuditSaveState);
el('audSaveBtn').addEventListener('click', saveAudit);
el('audFotoInput').addEventListener('change', (e) => handleAuditFoto(e.target.files[0]));
el('audHistorialTableBody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-audit]');
  if (!tr) return;
  audVisitaAbierta = tr.dataset.audit;
  renderAudVisitaDetalle(audVisitaAbierta);
});

el('modeVentasBtn').addEventListener('click', () => switchFlow('ventas'));
el('backFromVentasBtn').addEventListener('click', () => switchFlow('choice'));
wireMultiFileDropzone('ventDropzone', 'ventFileInput', ventUploader.handleFiles);
el('ventSaveBtn').addEventListener('click', ventUploader.saveAll);

el('reportesTypeVentasBtn').addEventListener('click', () => switchReportesType('ventas'));

el('modeHorasExtrasBtn').addEventListener('click', () => switchFlow('horasExtras'));
el('backFromHorasExtrasBtn').addEventListener('click', () => switchFlow('choice'));
wireMultiFileDropzone('horasDropzone', 'horasFileInput', horasUploader.handleFiles);
el('horasSaveBtn').addEventListener('click', horasUploader.saveAll);
el('horasReportesEmpleadoFilter').addEventListener('input', renderReportes);
for (const id of ['horasAlertasTableBody', 'horasRachasTableBody', 'horasReportesTableBody']) {
  el(id).addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-emp]');
    if (!tr) return;
    horasEmpleadoSel = tr.dataset.emp;
    horasEmpleadoPeriodoDesde = tr.dataset.periodDesde || null;
    horasEmpleadoPeriodoHasta = tr.dataset.periodHasta || null;
    horasEmpleadoPeriodoGran = tr.dataset.periodGran || null;
    renderHorasEmpleadoDetalle();
    el('horasEmpleadoDetalle').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

el('modeHorasExtrasPlantaBtn').addEventListener('click', () => switchFlow('horasExtrasPlanta'));
el('backFromHorasExtrasPlantaBtn').addEventListener('click', () => switchFlow('choice'));
wireMultiFileDropzone('horasPlantaDropzone', 'horasPlantaFileInput', horasPlantaUploader.handleFiles);
el('horasPlantaSaveBtn').addEventListener('click', horasPlantaUploader.saveAll);
el('horasPlantaReportesSedeFilter').addEventListener('change', renderReportesHorasPlantaView);
el('horasPlantaReportesEmpleadoFilter').addEventListener('input', renderReportesHorasPlantaView);
el('horasPlantaReportesGranularity').addEventListener('change', () => { horasPlantaSelectedPeriods = null; renderReportesHorasPlantaView(); });
el('horasPlantaFechaDesde').addEventListener('change', () => { horasPlantaFechaDesde = el('horasPlantaFechaDesde').value || null; horasPlantaSelectedPeriods = null; renderReportesHorasPlantaView(); });
el('horasPlantaFechaHasta').addEventListener('change', () => { horasPlantaFechaHasta = el('horasPlantaFechaHasta').value || null; horasPlantaSelectedPeriods = null; renderReportesHorasPlantaView(); });
el('horasPlantaFechaLimpiarBtn').addEventListener('click', () => {
  horasPlantaFechaDesde = null; horasPlantaFechaHasta = null;
  el('horasPlantaFechaDesde').value = ''; el('horasPlantaFechaHasta').value = '';
  horasPlantaSelectedPeriods = null;
  renderReportesHorasPlantaView();
});
el('horasPlantaDownloadBtn').addEventListener('click', downloadHorasPlantaReport);
el('gestionHDownloadBtn').addEventListener('click', downloadGestionHReport);
initHorasPlantaPeriodPopover();
for (const id of ['horasPlantaAlertasTableBody', 'horasPlantaRachasTableBody', 'horasPlantaReportesTableBody']) {
  el(id).addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-emp]');
    if (!tr) return;
    horasPlantaEmpleadoSel = tr.dataset.emp;
    horasPlantaEmpleadoPeriodoDesde = tr.dataset.periodDesde || null;
    horasPlantaEmpleadoPeriodoHasta = tr.dataset.periodHasta || null;
    horasPlantaEmpleadoPeriodoGran = tr.dataset.periodGran || null;
    renderHorasPlantaEmpleadoDetalle();
    el('horasPlantaEmpleadoDetalle').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

el('themeModeToggleBtn').addEventListener('click', toggleThemeMode);
initPeriodPopover('reportesPeriodBtn', 'reportesPeriodPopover', 'reportesPeriodAllBtn', 'reportesPeriodNoneBtn');
applyThemeMode();
wireMultiFileDropzone('presuDropzone', 'presuFileInput', presuUploader.handleFiles);
el('presuSaveBtn').addEventListener('click', presuUploader.saveAll);

el('loginSubmitBtn').addEventListener('click', handleLoginSubmit);
el('loginPasswordInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleLoginSubmit(); });
el('loginUsernameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleLoginSubmit(); });
el('logoutBtn').addEventListener('click', handleLogout);
el('updateNowBtn').addEventListener('click', clearAppCachesAndReload);

bootstrapAuth();
