// Suite de regresión para el módulo de Ventas: parseo del archivo "Ventas
// Netas Por Dia" y agregación día/semana/mes/año.
import { describe, it, expect } from 'vitest';
import { parseVentasDiariasFile, parseVentasDiariasSections, guessSedeFromVentasRows, matchKnownSede } from '../src/core/ventasFileParse.js';
import { parsePresupuestoFile } from '../src/core/presupuestoFileParse.js';
import { aggregateByPeriod, periodKeyFor, periodLabel, weekRangeLabel, computeProjection, findBestPeriod } from '../src/ventas/ventasDashboardData.js';

// Forma real (ver Desktop/BRANGUS/VENTAS/*.xls): fila de subtotal mensual
// (Fecha en blanco), marcador de mes suelto ("11"), y "Grand Total:" al final
// con pie de página después que debe ignorarse.
function buildFixtureRows() {
  return [
    ['AGROPECUARIA CRIADERO VILLAMARIA S.A.S.', '', '', '', 46274, 0.43],
    ['', 'DECEPAZ', '', '', '', ''],
    ['', '', '900311569-8', '', 'Fecha Inicial:', 45658],
    ['', '', '', '', 'Fecha Final:', 46274],
    ['', '', '', '', '', ''],
    ['', '', 'Ventas Netas Por Dia', '', '', 'R520407'],
    ['', '', '', '', '', ''],
    ['Fecha', 'Kilos', 'Unidades', 'Descuento', 'Nro Clientes', '', 'Valor Venta'],
    ['02/01/2025', 100, 50, 0, 20, '', 1000000],
    ['03/01/2025', 110, 55, 0, 22, '', 1100000],
    ['', 210, 105, 0, 42, '', 2100000], // subtotal mensual (enero) -> se ignora
    ['2', '', '', '', '', '', ''], // marcador de mes suelto -> se ignora
    ['01/02/2025', 90, 40, 0, 18, '', 900000],
    ['Grand Total:', 400, 195, 0, 82, '', 4000000],
    ['', '', '', '', '', '', ''],
    ['', '', '', '', '', '', '1 de 1'],
    ['TecnoCarnes', '', '', '', '', '', ''],
  ];
}

describe('ventasFileParse', () => {
  it('parsea solo las filas de dato reales, ignorando subtotales, marcador de mes y pie de página', () => {
    const result = parseVentasDiariasFile(buildFixtureRows());
    expect(result).not.toBeNull();
    expect(result.dias).toEqual([
      { fecha: '2025-01-02', kilos: 100, unidades: 50, descuento: 0, nroClientes: 20, valorVenta: 1000000 },
      { fecha: '2025-01-03', kilos: 110, unidades: 55, descuento: 0, nroClientes: 22, valorVenta: 1100000 },
      { fecha: '2025-02-01', kilos: 90, unidades: 40, descuento: 0, nroClientes: 18, valorVenta: 900000 },
    ]);
  });

  it('tolera que "Nro Clientes"/"Valor Venta" cambien de columna (sin la columna en blanco intermedia)', () => {
    const rows = [
      ['Fecha', 'Kilos', 'Unidades', 'Descuento', 'Nro Clientes', 'Valor Venta'],
      ['02/01/2025', 967.48, 72, 0, 513, 17708083.73],
    ];
    const result = parseVentasDiariasFile(rows);
    expect(result.dias).toEqual([
      { fecha: '2025-01-02', kilos: 967.48, unidades: 72, descuento: 0, nroClientes: 513, valorVenta: 17708083.73 },
    ]);
  });

  it('devuelve null si no encuentra la fila de encabezado', () => {
    expect(parseVentasDiariasFile([['algo', 'random'], ['sin', 'encabezado']])).toBeNull();
  });

  it('adivina la sede por el contenido del archivo, con inclusión en ambos sentidos', () => {
    const rows = buildFixtureRows();
    expect(guessSedeFromVentasRows(rows, ['DECEPAZ', 'ALAMEDA'])).toBe('DECEPAZ');
    expect(guessSedeFromVentasRows([['', 'LA CASONA', '']], ['CASONA'])).toBe('CASONA');
  });

  // Caso real (2026-09-21): el archivo trae la sede con la dirección pegada
  // en la misma celda ("DECEPAZ CALLE 123 # 25B -08") — sin el cruce contra
  // sedes conocidas, esa celda completa se guardaba como sede nueva ("Decepaz
  // Calle 123 # 25B -08") en vez de reusar "Decepaz", duplicando la sede.
  it('reconoce la sede aunque venga con la dirección pegada en la misma celda', () => {
    const rows = [
      ['', '', '', '', 'DECEPAZ CALLE 123 # 25B -08', '', '', '', '', '', '', ''],
      ['Fecha', 'Kilos', 'Unidades', 'Descuento', 'Nro Clientes', '', 'Valor Venta'],
      ['02/01/2025', 100, 50, 0, 20, '', 1000000],
    ];
    expect(guessSedeFromVentasRows(rows, ['Decepaz', 'Alameda'])).toBe('Decepaz');
  });
});

// Formato nuevo "Venta neta por día" (caso real: Chiminangos, dic/2026,
// C:\Users\Supervisor_Puntos\Desktop\BRANGUS\VENTAS\DICIEMBRE\07-13\chiminangos.xlsx)
// — columnas siempre contiguas A-F (sin columnas espaciadoras), encabezado
// con otro vocabulario ("Descuentos"/"Facturas"/"Venta neta"), fecha ISO
// (YYYY-MM-DD) y cierre "Total" en vez de "Grand Total:". Algunas sedes van
// a ir migrando a este formato de a poco, así que debe convivir con el de
// Tecnocarnes de siempre, no reemplazarlo.
describe('ventasFileParse — formato nuevo "Venta neta por día"', () => {
  function buildFixtureRows() {
    return [
      ['Venta neta por día'],
      ['Generado: 2026-12-17 08:43:10'],
      ['Período: 2026-11-30 a 2026-12-13'],
      ['Sedes: Chiminangos'],
      [],
      ['Chiminangos'],
      ['Fecha', 'Kilos', 'Unidades', 'Descuentos', 'Facturas', 'Venta neta'],
      ['2026-11-30', 110.004, 56.002, 0, 83, 1800000.5],
      ['2026-12-01', 120.5, 60.1, 0, 90, 1900000.25],
      ['Total', 230.504, 116.102, 0, 173, 3700000.75],
    ];
  }

  it('parsea fechas ISO (YYYY-MM-DD) y el vocabulario nuevo de encabezado', () => {
    const result = parseVentasDiariasFile(buildFixtureRows());
    expect(result).not.toBeNull();
    expect(result.dias).toEqual([
      { fecha: '2026-11-30', kilos: 110.004, unidades: 56.002, descuento: 0, nroClientes: 83, valorVenta: 1800000.5 },
      { fecha: '2026-12-01', kilos: 120.5, unidades: 60.1, descuento: 0, nroClientes: 90, valorVenta: 1900000.25 },
    ]);
  });

  it('reconoce la sede por el nombre suelto antes del encabezado', () => {
    expect(guessSedeFromVentasRows(buildFixtureRows(), ['Chiminangos', 'Alameda'])).toBe('Chiminangos');
  });
});

// Caso real (casona.xls, dic/2026): un mismo reporte de Tecnocarnes puede
// traer MÁS de un centro de costo ("11,CASONA" y más abajo "14,PLANTA DE
// PROCESADOS") — antes se mezclaban en un solo arreglo de días, duplicando
// la fecha donde ambas tandas se solapan, lo que Postgres rechazaba al
// guardar (ON CONFLICT no puede afectar la misma fila 2 veces en el mismo
// INSERT). parseVentasDiariasSections debe partirlas, no fusionarlas.
describe('ventasFileParse#parseVentasDiariasSections — archivo con más de un centro de costo', () => {
  function buildFixtureRows() {
    return [
      ['', '', '', '', '', '', ''],
      ['Fecha', 'Kilos', 'Unidades', 'Descuento', 'Nro Clientes', '', 'Valor Venta'],
      ['11', 'CASONA', '', '', '', '', ''],
      ['07/12/2026', 100, 50, 0, 20, '', 1000000],
      ['08/12/2026', 110, 55, 0, 22, '', 1100000],
      ['', 210, 105, 0, 42, '', 2100000], // subtotal mensual de CASONA -> se ignora
      ['14', 'PLANTA DE PROCESADOS', '', '', '', '', ''],
      ['07/12/2026', 0, 1, 0, 1, '', 3361.34], // misma fecha, OTRO centro de costo
      ['', 0, 1, 0, 1, '', 3361.34], // subtotal mensual de PLANTA DE PROCESADOS -> se ignora
      ['Grand Total:', 210, 106, 0, 43, '', 2103361.34],
    ];
  }

  it('parte el archivo en una tanda por centro de costo, cada una con su nombre', () => {
    const sections = parseVentasDiariasSections(buildFixtureRows());
    expect(sections).toEqual([
      { nombre: 'CASONA', warnings: [], dias: [
        { fecha: '2026-12-07', kilos: 100, unidades: 50, descuento: 0, nroClientes: 20, valorVenta: 1000000 },
        { fecha: '2026-12-08', kilos: 110, unidades: 55, descuento: 0, nroClientes: 22, valorVenta: 1100000 },
      ] },
      { nombre: 'PLANTA DE PROCESADOS', warnings: [], dias: [
        { fecha: '2026-12-07', kilos: 0, unidades: 1, descuento: 0, nroClientes: 1, valorVenta: 3361.34 },
      ] },
    ]);
  });

  it('parseVentasDiariasFile (compatibilidad) devuelve solo la primera tanda, sin la fecha duplicada', () => {
    const result = parseVentasDiariasFile(buildFixtureRows());
    expect(result.dias).toEqual([
      { fecha: '2026-12-07', kilos: 100, unidades: 50, descuento: 0, nroClientes: 20, valorVenta: 1000000 },
      { fecha: '2026-12-08', kilos: 110, unidades: 55, descuento: 0, nroClientes: 22, valorVenta: 1100000 },
    ]);
  });

  it('un archivo normal (una sola sede) sigue devolviendo una sola tanda', () => {
    const rows = [
      ['Fecha', 'Kilos', 'Unidades', 'Descuento', 'Nro Clientes', '', 'Valor Venta'],
      ['3', 'ALAMEDA', '', '', '', '', ''],
      ['02/01/2025', 100, 50, 0, 20, '', 1000000],
    ];
    const sections = parseVentasDiariasSections(rows);
    expect(sections.length).toBe(1);
    expect(sections[0].nombre).toBe('ALAMEDA');
  });
});

describe('ventasFileParse#matchKnownSede', () => {
  it('reconoce un nombre de archivo con el rango de fechas pegado', () => {
    expect(matchKnownSede('DECEPAZ 14-20 SEPTIEMBRE', ['Decepaz', 'Jamundí'])).toBe('Decepaz');
    expect(matchKnownSede('JAMUNDI 14 20 septiembre', ['Decepaz', 'Jamundí'])).toBe('Jamundí');
  });

  it('devuelve null si no hay ninguna sede conocida que coincida', () => {
    expect(matchKnownSede('PLANTA POLLO', ['Decepaz', 'Jamundí'])).toBeNull();
  });
});

describe('presupuestoFileParse', () => {
  // Forma real (ver Desktop/BRANGUS/PRESUPUESTO.xlsx): encabezado con
  // columnas de referencia de meses puntuales que no se usan, y fila TOTAL
  // final que debe ignorarse.
  function buildFixtureRows() {
    return [
      ['', 'PRESUPUESTO', 'SEPTIEMBRE DE 2025', 'AGOSTO DE 2026'],
      ['ALAMEDA', 1165000000, 1217851313, 1275195153],
      ['CASONA', 560000000, 485399131, 506675378],
      ['JAMUNDI', 600000000, 265983916, 359294570],
      ['DECEPAZ', 450000000, 361535668, 320482074],
      ['VILLA DEL LAGO', 320000000, 190486926, 233477781],
      ['NARANJOS', 350000000, 195442699, 245666746],
      ['CHIMINANGOS', 230000000, 151788010, 174360192],
      ['PLANTA POLLO', 230000000, 70846, 476425],
      ['TOTAL', 3905000000, 2868558509, 3115628319],
    ];
  }

  it('parsea el monto de presupuesto por sede, ignorando la fila TOTAL y Planta Pollo (descontinuada)', () => {
    const result = parsePresupuestoFile(buildFixtureRows());
    expect(result).not.toBeNull();
    expect(result.sedes).toEqual([
      { sedeName: 'ALAMEDA', monto: 1165000000 },
      { sedeName: 'CASONA', monto: 560000000 },
      { sedeName: 'JAMUNDI', monto: 600000000 },
      { sedeName: 'DECEPAZ', monto: 450000000 },
      { sedeName: 'VILLA DEL LAGO', monto: 320000000 },
      { sedeName: 'NARANJOS', monto: 350000000 },
      { sedeName: 'CHIMINANGOS', monto: 230000000 },
    ]);
  });

  it('devuelve null si no encuentra la columna "PRESUPUESTO"', () => {
    expect(parsePresupuestoFile([['algo', 'random'], ['sin', 'encabezado']])).toBeNull();
  });
});

describe('ventasDashboardData#aggregateByPeriod', () => {
  const rows = [
    { sede_name: 'Decepaz', fecha: '2026-08-31', valor_venta: '100', kilos: '10' }, // lunes
    { sede_name: 'Decepaz', fecha: '2026-09-01', valor_venta: '200', kilos: '20' }, // martes, misma semana ISO
    { sede_name: 'Decepaz', fecha: '2026-09-08', valor_venta: '300', kilos: '30' }, // lunes siguiente
    { sede_name: 'Alameda', fecha: '2026-09-01', valor_venta: '500', kilos: '50' },
  ];

  it('agrupa por día sin perder nada', () => {
    const data = aggregateByPeriod(rows, 'day');
    expect(data.periodKeysSorted).toEqual(['2026-08-31', '2026-09-01', '2026-09-08']);
    expect(data.bySede.get('Decepaz').find(p => p.periodKey === '2026-09-01').valorVenta).toBe(200);
  });

  it('agrupa por semana ISO (lunes a domingo)', () => {
    const data = aggregateByPeriod(rows, 'week');
    const decepaz = data.bySede.get('Decepaz');
    expect(decepaz.find(p => p.periodKey === '2026-08-31').valorVenta).toBe(300); // 31 ago + 01 sep
    expect(decepaz.find(p => p.periodKey === '2026-09-07').valorVenta).toBe(300);
  });

  it('agrupa por mes sumando ventas, no promediando', () => {
    const data = aggregateByPeriod(rows, 'month');
    const decepazSep = data.bySede.get('Decepaz').find(p => p.periodKey === '2026-09');
    expect(decepazSep.valorVenta).toBe(500); // 200 + 300
  });

  it('periodKeyFor: la fecha ISO completa de Postgres (con hora/zona) no rompe el agrupado', () => {
    expect(periodKeyFor('2026-09-01T05:00:00.000Z', 'day')).toBe('2026-09-01');
    expect(periodKeyFor('2026-09-01T05:00:00.000Z', 'month')).toBe('2026-09');
  });

  it('periodLabel de semana muestra el rango completo lunes-domingo', () => {
    expect(periodLabel('2026-08-31', 'week')).toBe('semana del 31 Ago al 06 Sep');
  });

  it('weekRangeLabel: mismo mes vs. mes cruzado', () => {
    expect(weekRangeLabel('2026-09-01', '2026-09-07')).toBe('semana del 01 al 07 Sep');
    expect(weekRangeLabel('2026-08-31', '2026-09-06')).toBe('semana del 31 Ago al 06 Sep');
  });
});

describe('ventasDashboardData#computeProjection', () => {
  it('proyecta el fin de mes a partir del ritmo acumulado hasta la última fecha con datos', () => {
    const diasDelMes = [
      { fecha: '2026-09-01', valor_venta: 100 },
      { fecha: '2026-09-02', valor_venta: 100 },
      { fecha: '2026-09-03', valor_venta: 100 },
    ]; // 300 acumulado en 3 días de septiembre (30 días)
    const p = computeProjection(diasDelMes, 2026, 9);
    expect(p.acumulado).toBe(300);
    expect(p.diasTranscurridos).toBe(3);
    expect(p.diasDelMes).toBe(30);
    expect(p.proyeccion).toBeCloseTo(3000, 5); // 300/3*30
  });

  it('devuelve null si no hay datos del mes', () => {
    expect(computeProjection([], 2026, 9)).toBeNull();
  });
});

describe('ventasDashboardData#findBestPeriod', () => {
  it('encuentra el periodo de mayor venta', () => {
    const points = [
      { periodKey: '2026-09-01', valorVenta: 100 },
      { periodKey: '2026-09-02', valorVenta: 500 },
      { periodKey: '2026-09-03', valorVenta: 300 },
    ];
    expect(findBestPeriod(points).periodKey).toBe('2026-09-02');
  });

  it('devuelve null si no hay puntos', () => {
    expect(findBestPeriod([])).toBeNull();
  });
});
