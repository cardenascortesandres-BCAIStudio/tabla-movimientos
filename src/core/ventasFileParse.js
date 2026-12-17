// Parseo del reporte de ventas diarias — dos formatos reales conviven hoy:
// 1) "Ventas Netas Por Dia" (crudo de Tecnocarnes, el de siempre, .xls).
// 2) "Venta neta por día" (formato nuevo al que algunas sedes están
//    migrando de a poco — empezó Chiminangos, dic/2026 — .xlsx, mismo dato
//    de fondo pero encabezados/fechas distintos, ver abajo). Ambos se
//    detectan por texto (nunca por posición fija ni por extensión), así que
//    conviven sin que el usuario tenga que avisar cuál es cuál.
// El archivo trae SIEMPRE el historial completo desde que existe la sede
// hasta el día de la descarga (no es un archivo "de un solo día") — por eso
// la carga en la plataforma siempre hace upsert por (sede, fecha), nunca un
// insert ciego: volver a subir el mismo archivo al día siguiente es
// exactamente el flujo esperado (ver server/routes/ventas.js).
//
// Formato 1 (columna "Nro Clientes"/"Valor Venta" cambia de posición entre
// sedes — se detecta por texto):
//   fila de encabezado: "Fecha","Kilos","Unidades","Descuento","Nro Clientes",("",)"Valor Venta"
//   filas de dato: "DD/MM/YYYY", kilos, unidades, descuento, nroClientes, (vacío), valorVenta
//   filas de subtotal mensual: Fecha en blanco, resto numérico -> se ignoran
//   marcador de mes suelto (ej. "11"): Fecha no es una fecha válida -> se ignora
//   "Grand Total:" -> fin de los datos, todo lo de después (pie de página) se ignora
//
// Formato 2 (columnas siempre contiguas A-F, sin columnas espaciadoras):
//   fila de encabezado: "Fecha","Kilos","Unidades","Descuentos","Facturas","Venta neta"
//     ("Facturas" ocupa el mismo rol que "Nro Clientes" — cuenta de
//     transacciones del día, no necesariamente el mismo concepto exacto,
//     pero es lo más cercano que trae este formato y es solo un dato de
//     referencia, no entra en ningún cálculo de la plataforma)
//   filas de dato: "YYYY-MM-DD" (ISO), kilos, unidades, descuento, facturas, ventaNeta
//   "Total" -> fin de los datos (sin pie de página después, pero por las dudas se corta igual)

import { normText } from './normalize.js';

// Cada rol admite más de una palabra de encabezado real — así entran los dos
// formatos sin tener que saber de antemano cuál trajo el archivo.
const HEADER_ALIASES = {
  fecha: ['FECHA'],
  kilos: ['KILOS'],
  unidades: ['UNIDADES'],
  descuento: ['DESCUENTO', 'DESCUENTOS'],
  clientes: ['NRO CLIENTES', 'FACTURAS'],
  valor: ['VALOR VENTA', 'VENTA NETA']
};

export function detectVentasHeaderRow(rows, maxScan = 30) {
  const limit = Math.min(rows.length, maxScan);
  for (let r = 0; r < limit; r++) {
    const row = rows[r] || [];
    let colFecha = -1, colKilos = -1, colUnidades = -1, colDescuento = -1, colClientes = -1, colValor = -1;
    for (let c = 0; c < row.length; c++) {
      const h = normText(row[c]);
      if (!h) continue;
      if (colFecha === -1 && HEADER_ALIASES.fecha.includes(h)) colFecha = c;
      if (colKilos === -1 && HEADER_ALIASES.kilos.includes(h)) colKilos = c;
      if (colUnidades === -1 && HEADER_ALIASES.unidades.includes(h)) colUnidades = c;
      if (colDescuento === -1 && HEADER_ALIASES.descuento.includes(h)) colDescuento = c;
      if (colClientes === -1 && HEADER_ALIASES.clientes.includes(h)) colClientes = c;
      if (colValor === -1 && HEADER_ALIASES.valor.includes(h)) colValor = c;
    }
    if (colFecha !== -1 && colValor !== -1) {
      return { headerRowIndex: r, colFecha, colKilos, colUnidades, colDescuento, colClientes, colValor };
    }
  }
  return null;
}

const DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/; // formato 1: DD/MM/YYYY
const ISO_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/; // formato 2: YYYY-MM-DD

function parseFechaCell(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  let day, month, year;
  const m1 = s.match(DATE_RE);
  if (m1) { day = parseInt(m1[1], 10); month = parseInt(m1[2], 10); year = parseInt(m1[3], 10); }
  else {
    const m2 = s.match(ISO_DATE_RE);
    if (!m2) return null;
    year = parseInt(m2[1], 10); month = parseInt(m2[2], 10); day = parseInt(m2[3], 10);
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return dt.toISOString().slice(0, 10);
}

function numOrNull(v) {
  if (typeof v === 'number') return v;
  if (v == null || v === '') return null;
  const n = parseFloat(String(v).replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// Compara `candidate` contra la lista de sedes ya conocidas por inclusión en
// ambos sentidos — el archivo o el nombre del archivo a veces traen texto
// extra pegado al nombre de la sede ("DECEPAZ CALLE 123 # 25B -08",
// "DECEPAZ 14-20 SEPTIEMBRE.xls"), y sin este cruce esa cadena completa se
// guarda como si fuera una sede nueva en vez de reusar la sede real. Se usa
// tanto para el nombre detectado en el CONTENIDO del archivo como para el
// nombre adivinado a partir del NOMBRE DEL ARCHIVO (ver createVentUploader
// en src/main.js) — ambos caminos pueden producir esta misma cadena "sucia".
export function matchKnownSede(candidate, knownSedeNames) {
  const norm = normText(candidate);
  if (!norm) return null;
  const idx = knownSedeNames.findIndex(n => {
    const u = normText(n);
    return norm.includes(u) || u.includes(norm);
  });
  return idx !== -1 ? knownSedeNames[idx] : null;
}

// Detecta el nombre de sede a partir del contenido del archivo (varias filas
// iniciales solo traen el nombre de la sede en mayúsculas, en su propia
// celda) — respaldo para cuando el nombre de archivo no basta.
export function guessSedeFromVentasRows(rows, knownSedeNames) {
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const row = rows[r] || [];
    for (const cell of row) {
      if (String(cell).length < 4) continue;
      const match = matchKnownSede(cell, knownSedeNames);
      if (match) return match;
    }
  }
  return null;
}

// Parsea el archivo completo a filas diarias { fecha, kilos, unidades, descuento, nroClientes, valorVenta }.
// No agrega nada (ni recalcula totales): cada fila es tal como viene en el archivo.
export function parseVentasDiariasFile(rows) {
  const headerInfo = detectVentasHeaderRow(rows);
  if (!headerInfo) return null;
  const { headerRowIndex, colFecha, colKilos, colUnidades, colDescuento, colClientes, colValor } = headerInfo;

  const dias = [];
  const warnings = [];
  for (let r = headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const fechaCell = row[colFecha];
    const fechaCellTxt = fechaCell != null ? normText(fechaCell) : '';
    // "Grand Total:" (formato 1) o "Total" (formato 2) — ambos cierran los
    // datos; en la práctica el texto tampoco pasaría parseFechaCell, pero se
    // corta explícito por si algún formato trajera filas de pie de página
    // después que sí parecieran fecha.
    if (fechaCellTxt.startsWith('GRAND TOTAL') || fechaCellTxt === 'TOTAL') break;

    const fecha = parseFechaCell(fechaCell);
    if (!fecha) continue; // subtotal mensual, marcador de mes suelto, o fila en blanco

    const valorVenta = numOrNull(row[colValor]);
    if (valorVenta == null) { warnings.push(`Fila con fecha ${fecha} sin Valor Venta numérico — se omite.`); continue; }

    dias.push({
      fecha,
      kilos: colKilos != null ? numOrNull(row[colKilos]) : null,
      unidades: colUnidades != null ? numOrNull(row[colUnidades]) : null,
      descuento: colDescuento != null ? numOrNull(row[colDescuento]) : null,
      nroClientes: colClientes != null ? numOrNull(row[colClientes]) : null,
      valorVenta
    });
  }

  if (!dias.length) return null;
  return { dias, warnings };
}
