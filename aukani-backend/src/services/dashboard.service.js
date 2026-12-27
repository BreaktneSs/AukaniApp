import prisma from "../config/prisma.js"
import { bogotaToday, bogotaRange, shiftDate } from "../utils/bogota.js"
import { shiftCashSummary } from "./shift.service.js"

const STALE_DAYS = 30
const sum = (obj) => Object.values(obj).reduce((a, v) => a + v, 0)

// Lo que está pasando ahora: no depende del período elegido.
async function liveStatus() {
  const now = new Date()
  const today = bogotaRange(bogotaToday(), bogotaToday())

  const [openShifts, dispatchesInProgress, openAccounts, upcoming, reservationsToday] = await Promise.all([
    prisma.shift.findMany({
      where: { status: "OPEN" },
      orderBy: { openedAt: "asc" },
      select: { id: true, openedAt: true, openingCash: true, user: { select: { name: true } }, _count: { select: { orders: { where: { status: { not: "CANCELLED" } } } } } },
    }),
    prisma.dispatchOrder.count({ where: { status: { in: ["PENDING", "DISPATCHED"] } } }),
    prisma.account.findMany({ where: { status: "OPEN" }, select: { items: { select: { quantity: true, price: true } } } }),
    prisma.reservation.findMany({
      where: { status: "PENDING", scheduledAt: { gte: now } },
      orderBy: { scheduledAt: "asc" },
      take: 5,
      select: { id: true, clientName: true, scheduledAt: true, totalAmount: true, depositAmount: true },
    }),
    prisma.reservation.count({ where: { status: "PENDING", scheduledAt: { gte: today.from, lte: today.to } } }),
  ])

  const shifts = await Promise.all(openShifts.map(async (sh) => {
    const cash = await shiftCashSummary(sh.id, sh.openingCash)
    return {
      id: sh.id,
      userName: sh.user.name,
      openedAt: sh.openedAt,
      orders: sh._count.orders,
      openingCash: Number(sh.openingCash),
      collected: sum(cash.paymentTotals),
      expectedCash: cash.expectedCash,
    }
  }))

  return {
    openShifts: shifts,
    dispatchesInProgress,
    openAccounts: {
      count: openAccounts.length,
      total: openAccounts.reduce((a, acc) => a + acc.items.reduce((b, i) => b + i.quantity * Number(i.price), 0), 0),
    },
    reservationsToday,
    upcomingReservations: upcoming.map(r => ({ ...r, totalAmount: Number(r.totalAmount), depositAmount: Number(r.depositAmount) })),
  }
}

// Turnos cerrados dentro del período y sus diferencias de caja (contado - esperado).
async function cashControl(from, to) {
  const { from: dateFrom, to: dateTo } = bogotaRange(from, to)
  const closed = await prisma.shift.findMany({
    where: { status: "CLOSED", closedAt: { gte: dateFrom, lte: dateTo } },
    orderBy: { closedAt: "desc" },
    select: { id: true, closedAt: true, expectedCash: true, closingCash: true, difference: true, user: { select: { name: true } } },
  })
  const rows = closed.map(sh => ({
    id: sh.id,
    userName: sh.user.name,
    closedAt: sh.closedAt,
    expectedCash: Number(sh.expectedCash ?? 0),
    closingCash: Number(sh.closingCash ?? 0),
    difference: Number(sh.difference ?? 0),
  }))
  return {
    closedCount: rows.length,
    mismatchCount: rows.filter(r => r.difference !== 0).length,
    totalDifference: rows.reduce((a, r) => a + r.difference, 0),
    shifts: rows.slice(0, 10),
  }
}

// Estado actual del inventario físico activo.
async function inventoryStatus() {
  const since = new Date(Date.now() - STALE_DAYS * 86_400_000)
  const [totals, lowStock, staleRows] = await Promise.all([
    prisma.$queryRaw`
      SELECT CAST(COALESCE(SUM(stock * cost) FILTER (WHERE stock > 0 AND cost IS NOT NULL), 0) AS FLOAT) AS value,
             COUNT(*) FILTER (WHERE stock > 0 AND cost IS NULL)::int AS without_cost,
             COUNT(*) FILTER (WHERE stock <= 0)::int AS out_of_stock
      FROM "Product" WHERE active AND type = 'PHYSICAL'`,
    prisma.$queryRaw`
      SELECT COUNT(*)::int AS n FROM "Product"
      WHERE active AND type = 'PHYSICAL' AND stock <= "minStock"`,
    // con stock pero sin ningún movimiento ni venta en los últimos 30 días
    prisma.$queryRaw`
      SELECT p.id, p.name, p.stock,
             CAST(COALESCE(p.stock * p.cost, 0) AS FLOAT) AS value
      FROM "Product" p
      WHERE p.active AND p.type = 'PHYSICAL' AND p.stock > 0
        AND NOT EXISTS (SELECT 1 FROM "InventoryMovement" m WHERE m."productId" = p.id AND m."createdAt" >= ${since})
        AND NOT EXISTS (SELECT 1 FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId" WHERE oi."productId" = p.id AND o."createdAt" >= ${since})
      ORDER BY value DESC, p.name`,
  ])
  const t = totals[0]
  return {
    valueAtCost: Number(t.value),
    withoutCostCount: t.without_cost,
    outOfStock: t.out_of_stock,
    lowStock: lowStock[0].n,
    stale: {
      days: STALE_DAYS,
      count: staleRows.length,
      value: staleRows.reduce((a, r) => a + Number(r.value), 0),
      items: staleRows.slice(0, 5).map(r => ({ id: r.id, name: r.name, stock: r.stock, value: Number(r.value) })),
    },
  }
}

// Señales de control interno en el período: descuentos manuales, cancelaciones y devoluciones por usuario.
async function controls(from, to) {
  const { from: dateFrom, to: dateTo } = bogotaRange(from, to)
  const [adjusted, audit] = await Promise.all([
    prisma.$queryRaw`
      SELECT COUNT(*)::int AS n,
             CAST(COALESCE(SUM((oi."originalPrice" - oi.price) * oi.quantity), 0) AS FLOAT) AS discount
      FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId"
      WHERE oi."originalPrice" IS NOT NULL AND o."createdAt" BETWEEN ${dateFrom} AND ${dateTo}
        AND o.status <> 'CANCELLED'`,
    prisma.auditLog.groupBy({
      by: ["action", "userName"],
      where: { action: { in: ["SALE_CANCEL", "SALE_REFUND"] }, createdAt: { gte: dateFrom, lte: dateTo } },
      _count: { _all: true },
    }),
  ])
  const byAction = (action) => audit.filter(a => a.action === action)
    .map(a => ({ name: a.userName, count: a._count._all })).sort((a, b) => b.count - a.count)
  return {
    priceAdjustments: { count: adjusted[0].n, discountTotal: Number(adjusted[0].discount) },
    cancellations: byAction("SALE_CANCEL"),
    refunds: byAction("SALE_REFUND"),
  }
}

export const dashboardService = {
  async getOperations({ from, to } = {}) {
    const toDate = to || bogotaToday()
    const fromDate = from || shiftDate(toDate, -6)
    if (fromDate > toDate) throw { statusCode: 400, message: "Rango de fechas inválido" }
    const [live, cash, inventory, control] = await Promise.all([
      liveStatus(), cashControl(fromDate, toDate), inventoryStatus(), controls(fromDate, toDate),
    ])
    return { period: { fromDate, toDate }, live, cash, inventory, controls: control }
  },
}
