import ExcelJS from "exceljs"
import prisma from "../config/prisma.js"
import { bogotaRange, daysBetween } from "../utils/bogota.js"
import { orderService } from "./order.service.js"

// ── Estilo (paleta del tema claro de la aplicación) ──────────
const BRAND = "FF036016"
const BAND = "FFD8F0DE"
const SUBTOTAL = "FFF2EBE5"
const WHITE = "FFFFFFFF"
const MONEY = '"$"#,##0;[Red]-"$"#,##0'
const UNITS = "#,##0"
const PCT = "0.0%"
const DATE = "dd/mm/yyyy"

const FONT = "Calibri"
const TYPE_LABEL = { SERVICE: "Servicios", PHYSICAL: "Productos" }
const TYPE_ORDER = ["SERVICE", "PHYSICAL"]

const fill = (argb) => ({ type: "pattern", pattern: "solid", fgColor: { argb } })
const thinTop = { top: { style: "thin", color: { argb: "FF7A8A7A" } } }

// Celda con fórmula y su resultado calculado (así también se ve en visores que no recalculan)
const f = (formula, result) => ({ formula, result })

function styleRow(row, { bold = false, bg, color, border, from = 1, to }) {
  const last = to ?? row.cellCount
  for (let c = from; c <= last; c++) {
    const cell = row.getCell(c)
    cell.font = { name: FONT, size: 11, bold, color: color ? { argb: color } : undefined }
    if (bg) cell.fill = fill(bg)
    if (border) cell.border = border
  }
}

// left: cuántas columnas iniciales son de texto (se alinean a la izquierda)
function header(ws, rowNumber, labels, left = 1) {
  const row = ws.getRow(rowNumber)
  labels.forEach((l, i) => { row.getCell(i + 1).value = l })
  styleRow(row, { bold: true, bg: BRAND, color: WHITE, to: labels.length })
  row.alignment = { vertical: "middle", wrapText: true }
  row.height = 30
  labels.forEach((_, i) => { if (i >= left) row.getCell(i + 1).alignment = { horizontal: "right", vertical: "middle", wrapText: true } })
}

function title(ws, text, subtitle) {
  ws.getCell("A1").value = text
  ws.getCell("A1").font = { name: FONT, bold: true, size: 16, color: { argb: BRAND } }
  ws.getCell("A2").value = subtitle
  ws.getCell("A2").font = { name: FONT, color: { argb: "FF555555" } }
}

const fmtDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
const asDate = (d) => new Date(`${d}T12:00:00Z`)
const sumBy = (rows, key) => rows.reduce((a, r) => a + r[key], 0)

// ── Datos ────────────────────────────────────────────────────
// Una fila por día y producto. Venta neta = bruta - devoluciones (mismo criterio que el dashboard).
async function salesLines(fromDate, toDate) {
  const { from, to } = bogotaRange(fromDate, toDate)
  const rows = await prisma.$queryRaw`
    SELECT to_char((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD') AS day,
           p.id, p.sku, p.name, COALESCE(c.name, 'Sin categoría') AS category, p.type::text AS type,
           CAST(p.cost AS FLOAT) AS cost,
           CAST(SUM(oi.quantity) AS INT) AS qty,
           CAST(SUM(oi."refundedQty") AS INT) AS returned,
           CAST(SUM(oi.quantity * oi.price) AS FLOAT) AS gross,
           CAST(SUM(oi."refundedQty" * oi.price) AS FLOAT) AS refunds
    FROM "Order" o
    JOIN "OrderItem" oi ON oi."orderId" = o.id
    JOIN "Product" p ON p.id = oi."productId"
    LEFT JOIN "Category" c ON c.id = p."categoryId"
    WHERE o."createdAt" BETWEEN ${from} AND ${to}
      AND o.status IN ('COMPLETED', 'PARTIAL_REFUND', 'REFUNDED')
    GROUP BY 1, p.id, p.sku, p.name, c.name, p.type, p.cost`
  return rows.map(r => ({
    ...r,
    net: r.gross - r.refunds,
    netQty: r.qty - r.returned,
    unitCost: r.cost,
  }))
}

// Une las filas por producto en todo el período.
function byProduct(lines) {
  const map = new Map()
  for (const l of lines) {
    const p = map.get(l.id) ?? { id: l.id, sku: l.sku ?? "", name: l.name, category: l.category, type: l.type, cost: l.cost, qty: 0, returned: 0, gross: 0, refunds: 0 }
    p.qty += l.qty; p.returned += l.returned; p.gross += l.gross; p.refunds += l.refunds
    map.set(l.id, p)
  }
  return [...map.values()].map(p => ({
    ...p,
    netQty: p.qty - p.returned,
    net: p.gross - p.refunds,
    totalCost: p.cost == null ? null : (p.qty - p.returned) * p.cost,
  }))
}

// ── Hojas ────────────────────────────────────────────────────
// "Por producto": servicios y productos en bloques con subtotal. Devuelve la fila de cada subtotal
// para que el resumen los referencie con fórmulas.
function sheetByProduct(wb, products, periodText) {
  const ws = wb.addWorksheet("Por producto", { views: [{ state: "frozen", ySplit: 4 }] })
  title(ws, "Ventas por producto", periodText)
  header(ws, 4, ["Código", "Producto", "Categoría", "Uds. vendidas", "Uds. devueltas", "Uds. netas",
    "Venta bruta", "Devoluciones", "Venta neta", "Costo total", "Utilidad estimada", "% de la venta neta"], 3)

  const grandNet = sumBy(products, "net")
  const subtotalRow = {}
  const totals = {}
  let r = 5
  const grandRowPlaceholder = []   // filas con % pendiente de la fila del total general

  for (const type of TYPE_ORDER) {
    const items = products.filter(p => p.type === type).sort((a, b) => b.net - a.net || a.name.localeCompare(b.name))

    const band = ws.getRow(r++)
    band.getCell(1).value = TYPE_LABEL[type].toUpperCase()
    styleRow(band, { bold: true, bg: BAND, to: 12 })

    const first = r
    for (const p of items) {
      const row = ws.getRow(r)
      row.getCell(1).value = p.sku
      row.getCell(2).value = p.name
      row.getCell(3).value = p.category
      row.getCell(4).value = p.qty
      row.getCell(5).value = p.returned
      row.getCell(6).value = f(`D${r}-E${r}`, p.netQty)
      row.getCell(7).value = p.gross
      row.getCell(8).value = p.refunds
      row.getCell(9).value = f(`G${r}-H${r}`, p.net)
      if (p.totalCost != null) {
        row.getCell(10).value = p.totalCost
        row.getCell(11).value = f(`I${r}-J${r}`, p.net - p.totalCost)
      }
      grandRowPlaceholder.push({ row: r, net: p.net })
      r++
    }
    const last = r - 1

    const sub = ws.getRow(r)
    subtotalRow[type] = r
    sub.getCell(2).value = `Subtotal ${TYPE_LABEL[type].toLowerCase()}`
    const cols = { 4: "qty", 5: "returned", 6: "netQty", 7: "gross", 8: "refunds", 9: "net" }
    for (const [c, key] of Object.entries(cols)) {
      const letter = String.fromCharCode(64 + Number(c))
      sub.getCell(Number(c)).value = items.length ? f(`SUM(${letter}${first}:${letter}${last})`, sumBy(items, key)) : 0
    }
    const withCost = items.filter(p => p.totalCost != null)
    sub.getCell(10).value = items.length ? f(`SUM(J${first}:J${last})`, sumBy(withCost, "totalCost")) : 0
    sub.getCell(11).value = items.length ? f(`SUM(K${first}:K${last})`, sumBy(withCost, "net") - sumBy(withCost, "totalCost")) : 0
    styleRow(sub, { bold: true, bg: SUBTOTAL, border: thinTop, to: 12 })
    totals[type] = {
      qty: sumBy(items, "qty"), returned: sumBy(items, "returned"), netQty: sumBy(items, "netQty"),
      gross: sumBy(items, "gross"), refunds: sumBy(items, "refunds"), net: sumBy(items, "net"),
      cost: sumBy(withCost, "totalCost"), profit: sumBy(withCost, "net") - sumBy(withCost, "totalCost"),
    }
    grandRowPlaceholder.push({ row: r, net: totals[type].net })
    r += 2
  }

  // Total general = subtotal de servicios + subtotal de productos
  const grand = ws.getRow(r)
  const S = subtotalRow.SERVICE, P = subtotalRow.PHYSICAL
  grand.getCell(2).value = "TOTAL GENERAL"
  const gt = (key) => totals.SERVICE[key] + totals.PHYSICAL[key]
  ;[[4, "qty"], [5, "returned"], [6, "netQty"], [7, "gross"], [8, "refunds"], [9, "net"], [10, "cost"], [11, "profit"]].forEach(([c, key]) => {
    const letter = String.fromCharCode(64 + c)
    grand.getCell(c).value = f(`${letter}${S}+${letter}${P}`, gt(key))
  })
  styleRow(grand, { bold: true, bg: BRAND, color: WHITE, to: 12 })

  // % de la venta neta sobre el total general (productos y subtotales)
  for (const { row, net } of grandRowPlaceholder) {
    const cell = ws.getRow(row).getCell(12)
    cell.value = f(`IFERROR(I${row}/I$${r},0)`, grandNet ? net / grandNet : 0)
    cell.numFmt = PCT
  }
  ws.getRow(r).getCell(12).value = f(`IFERROR(I${r}/I$${r},0)`, grandNet ? 1 : 0)
  ws.getRow(r).getCell(12).numFmt = PCT

  for (let i = 5; i <= r; i++) {
    ;[4, 5, 6].forEach(c => { ws.getRow(i).getCell(c).numFmt = UNITS })
    ;[7, 8, 9, 10, 11].forEach(c => { ws.getRow(i).getCell(c).numFmt = MONEY })
  }
  ;[14, 34, 20, 14, 14, 12, 16, 16, 16, 16, 18, 14].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  ws.getRow(r + 2).getCell(1).value = "Utilidad estimada con el costo actual de cada producto. Solo incluye productos con costo registrado."
  ws.getRow(r + 2).getCell(1).font = { name: FONT, italic: true, color: { argb: "FF555555" } }
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  return { subtotalRow, totals, grandRow: r }
}

function sheetByDay(wb, days, lines, report, periodText) {
  const ws = wb.addWorksheet("Ventas por día", { views: [{ state: "frozen", ySplit: 4 }] })
  title(ws, "Ventas por día", periodText)
  header(ws, 4, ["Fecha", "Día", "Transacciones", "Uds. productos", "Venta productos", "Uds. servicios",
    "Venta servicios", "Venta neta", "Ticket promedio", "Devoluciones del día"], 2)

  const orders = Object.fromEntries(report.dailyTrend.map(d => [d.date, d.orders]))
  const agg = {}
  for (const l of lines) {
    const a = (agg[l.day] ??= { PHYSICAL: { qty: 0, net: 0 }, SERVICE: { qty: 0, net: 0 }, refunds: 0 })
    a[l.type].qty += l.netQty
    a[l.type].net += l.net
    a.refunds += l.refunds
  }

  let r = 5
  const first = r
  const totals = { orders: 0, pq: 0, pn: 0, sq: 0, sn: 0, refunds: 0 }
  for (const day of days) {
    const a = agg[day] ?? { PHYSICAL: { qty: 0, net: 0 }, SERVICE: { qty: 0, net: 0 }, refunds: 0 }
    const row = ws.getRow(r)
    const net = a.PHYSICAL.net + a.SERVICE.net
    row.getCell(1).value = asDate(day)
    row.getCell(1).alignment = { horizontal: "left" }
    row.getCell(2).value = asDate(day).toLocaleDateString("es-CO", { weekday: "short", timeZone: "UTC" })
    row.getCell(3).value = orders[day] ?? 0
    row.getCell(4).value = a.PHYSICAL.qty
    row.getCell(5).value = a.PHYSICAL.net
    row.getCell(6).value = a.SERVICE.qty
    row.getCell(7).value = a.SERVICE.net
    row.getCell(8).value = f(`E${r}+G${r}`, net)
    row.getCell(9).value = f(`IFERROR(H${r}/C${r},0)`, (orders[day] ?? 0) ? net / orders[day] : 0)
    row.getCell(10).value = a.refunds
    totals.orders += orders[day] ?? 0; totals.pq += a.PHYSICAL.qty; totals.pn += a.PHYSICAL.net
    totals.sq += a.SERVICE.qty; totals.sn += a.SERVICE.net; totals.refunds += a.refunds
    r++
  }
  const last = r - 1
  const total = ws.getRow(r)
  total.getCell(1).value = "TOTAL"
  const sum = (c, v) => f(`SUM(${c}${first}:${c}${last})`, v)
  total.getCell(3).value = sum("C", totals.orders)
  total.getCell(4).value = sum("D", totals.pq)
  total.getCell(5).value = sum("E", totals.pn)
  total.getCell(6).value = sum("F", totals.sq)
  total.getCell(7).value = sum("G", totals.sn)
  total.getCell(8).value = sum("H", totals.pn + totals.sn)
  total.getCell(9).value = f(`IFERROR(H${r}/C${r},0)`, totals.orders ? (totals.pn + totals.sn) / totals.orders : 0)
  total.getCell(10).value = sum("J", totals.refunds)
  styleRow(total, { bold: true, bg: BRAND, color: WHITE, to: 10 })

  for (let i = first; i <= r; i++) {
    const row = ws.getRow(i)
    row.getCell(1).numFmt = DATE
    ;[3, 4, 6].forEach(c => { row.getCell(c).numFmt = UNITS })
    ;[5, 7, 8, 9, 10].forEach(c => { row.getCell(c).numFmt = MONEY })
  }
  ;[14, 8, 15, 15, 16, 15, 16, 16, 16, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  ws.getRow(r + 2).getCell(1).value = "La venta neta ya descuenta las devoluciones. Las devoluciones del día se muestran solo como referencia."
  ws.getRow(r + 2).getCell(1).font = { name: FONT, italic: true, color: { argb: "FF555555" } }
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  return { totals }
}

// Detalle largo (un renglón por día y producto) con filtros: sirve para tablas dinámicas.
function sheetDetail(wb, lines, periodText) {
  const ws = wb.addWorksheet("Detalle día y producto", { views: [{ state: "frozen", ySplit: 4 }] })
  title(ws, "Detalle por día y producto", periodText)
  header(ws, 4, ["Fecha", "Tipo", "Código", "Producto", "Categoría", "Uds. netas", "Venta neta"], 5)

  const rows = lines.filter(l => l.netQty !== 0 || l.net !== 0).sort((a, b) =>
    a.day.localeCompare(b.day) || TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || b.net - a.net)
  let r = 5
  for (const l of rows) {
    const row = ws.getRow(r++)
    row.getCell(1).value = asDate(l.day)
    row.getCell(1).numFmt = DATE
    row.getCell(1).alignment = { horizontal: "left" }
    row.getCell(2).value = TYPE_LABEL[l.type]
    row.getCell(3).value = l.sku ?? ""
    row.getCell(4).value = l.name
    row.getCell(5).value = l.category
    row.getCell(6).value = l.netQty
    row.getCell(6).numFmt = UNITS
    row.getCell(7).value = l.net
    row.getCell(7).numFmt = MONEY
  }
  const last = r - 1
  if (rows.length) ws.autoFilter = `A4:G${last}`

  // SUBTOTAL(109) respeta los filtros: al filtrar por tipo o producto, el total se recalcula
  const total = ws.getRow(r + 1)
  total.getCell(1).value = "TOTAL (según filtros)"
  total.getCell(6).value = rows.length ? f(`SUBTOTAL(109,F5:F${last})`, sumBy(rows, "netQty")) : 0
  total.getCell(7).value = rows.length ? f(`SUBTOTAL(109,G5:G${last})`, sumBy(rows, "net")) : 0
  total.getCell(6).numFmt = UNITS
  total.getCell(7).numFmt = MONEY
  styleRow(total, { bold: true, bg: BRAND, color: WHITE, to: 7 })
  ;[14, 12, 14, 34, 20, 12, 16].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  return { rows: rows.length }
}

function sheetSummary(wb, ref, report, periodText) {
  const ws = wb.addWorksheet("Resumen")
  title(ws, "Reporte de ventas", periodText)
  ws.getCell("A3").value = `Generado: ${new Date().toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" })} (hora de Bogotá)`
  ws.getCell("A3").font = { name: FONT, color: { argb: "FF555555" } }

  header(ws, 5, ["Concepto", "Uds. netas", "Venta bruta", "Devoluciones", "Venta neta", "Costo total", "Utilidad estimada", "% de la venta neta"])
  const pp = (col, type) => `'Por producto'!${col}${ref.subtotalRow[type]}`
  const rowFor = (rowNumber, label, type) => {
    const t = ref.totals[type]
    const row = ws.getRow(rowNumber)
    row.getCell(1).value = label
    row.getCell(2).value = f(pp("F", type), t.netQty)
    row.getCell(3).value = f(pp("G", type), t.gross)
    row.getCell(4).value = f(pp("H", type), t.refunds)
    row.getCell(5).value = f(pp("I", type), t.net)
    row.getCell(6).value = f(pp("J", type), t.cost)
    row.getCell(7).value = f(pp("K", type), t.profit)
  }
  rowFor(6, "Productos", "PHYSICAL")
  rowFor(7, "Servicios", "SERVICE")
  const total = ws.getRow(8)
  total.getCell(1).value = "Total"
  const T = (key) => ref.totals.PHYSICAL[key] + ref.totals.SERVICE[key]
  ;[["B", "netQty"], ["C", "gross"], ["D", "refunds"], ["E", "net"], ["F", "cost"], ["G", "profit"]].forEach(([c, key]) => {
    total.getCell(c).value = f(`SUM(${c}6:${c}7)`, T(key))
  })
  const grand = T("net")
  for (const [i, type] of [[6, "PHYSICAL"], [7, "SERVICE"]]) {
    ws.getRow(i).getCell(8).value = f(`IFERROR(E${i}/E$8,0)`, grand ? ref.totals[type].net / grand : 0)
  }
  total.getCell(8).value = f("IFERROR(E8/E$8,0)", grand ? 1 : 0)
  styleRow(total, { bold: true, bg: BRAND, color: WHITE, to: 8 })
  for (let i = 6; i <= 8; i++) {
    const row = ws.getRow(i)
    row.getCell(2).numFmt = UNITS
    ;[3, 4, 5, 6, 7].forEach(c => { row.getCell(c).numFmt = MONEY })
    row.getCell(8).numFmt = PCT
  }

  // Indicadores del período (mismas cifras que el dashboard)
  const s = report.summary
  header(ws, 10, ["Indicador", "Valor"])
  const ind = [
    ["Transacciones", s.totalOrders, UNITS],
    ["Ticket promedio", f("IFERROR(E8/B11,0)", s.totalOrders ? grand / s.totalOrders : 0), MONEY],
    ["Ventas canceladas", s.cancelledCount, UNITS],
    ["Egresos registrados en caja", s.expensesTotal, MONEY],
  ]
  ind.forEach(([label, value, fmt], i) => {
    const row = ws.getRow(11 + i)
    row.getCell(1).value = label
    row.getCell(2).value = value
    row.getCell(2).numFmt = fmt
  })

  // Métodos de pago
  const start = 11 + ind.length + 1
  header(ws, start, ["Método de pago", "Pagos", "Monto neto", "% del total"])
  const pays = report.paymentBreakdown
  const firstPay = start + 1
  pays.forEach((p, i) => {
    const r = firstPay + i
    const row = ws.getRow(r)
    row.getCell(1).value = p.name
    row.getCell(2).value = p.count
    row.getCell(2).numFmt = UNITS
    row.getCell(3).value = p.amount
    row.getCell(3).numFmt = MONEY
  })
  const lastPay = firstPay + pays.length - 1
  const payTotal = ws.getRow(lastPay + 1)
  const payNet = pays.reduce((a, p) => a + p.amount, 0)
  payTotal.getCell(1).value = "Total recaudado"
  payTotal.getCell(2).value = pays.length ? f(`SUM(B${firstPay}:B${lastPay})`, pays.reduce((a, p) => a + p.count, 0)) : 0
  payTotal.getCell(3).value = pays.length ? f(`SUM(C${firstPay}:C${lastPay})`, payNet) : 0
  payTotal.getCell(2).numFmt = UNITS
  payTotal.getCell(3).numFmt = MONEY
  pays.forEach((p, i) => {
    const r = firstPay + i
    ws.getRow(r).getCell(4).value = f(`IFERROR(C${r}/C$${lastPay + 1},0)`, payNet ? p.amount / payNet : 0)
    ws.getRow(r).getCell(4).numFmt = PCT
  })
  styleRow(payTotal, { bold: true, bg: SUBTOTAL, border: thinTop, to: 4 })

  ;[30, 16, 16, 16, 16, 16, 18, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  const note = ws.getRow(lastPay + 3)
  note.getCell(1).value = "Venta neta = venta bruta menos devoluciones. Utilidad estimada con el costo actual de cada producto, solo para productos con costo registrado."
  note.getCell(1).font = { name: FONT, italic: true, color: { argb: "FF555555" } }
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
}

export const salesReportService = {
  // from/to: "YYYY-MM-DD" (hora de Bogotá). Devuelve { buffer, filename }.
  async buildWorkbook({ from, to }) {
    const report = await orderService.getAccountingReport({ from, to })
    const { fromDate, toDate } = report.period
    const days = daysBetween(fromDate, toDate)
    const lines = await salesLines(fromDate, toDate)
    const products = byProduct(lines)
    const periodText = fromDate === toDate ? `Día: ${fmtDay(fromDate)}` : `Período: ${fmtDay(fromDate)} al ${fmtDay(toDate)}`

    const wb = new ExcelJS.Workbook()
    wb.creator = "Aukani POS"
    wb.created = new Date()

    // El resumen referencia filas de "Por producto", así que se arma al final.
    const ref = sheetByProduct(wb, products, periodText)
    sheetByDay(wb, days, lines, report, periodText)
    sheetDetail(wb, lines, periodText)
    sheetSummary(wb, ref, report, periodText)
    // Orden de las pestañas: Resumen, Ventas por día, Por producto, Detalle
    const order = ["Resumen", "Ventas por día", "Por producto", "Detalle día y producto"]
    wb.worksheets.forEach(w => { w.orderNo = order.indexOf(w.name) + 1 })

    const buffer = Buffer.from(await wb.xlsx.writeBuffer())
    return { buffer, filename: `ventas_${fromDate}_a_${toDate}.xlsx` }
  },
}
