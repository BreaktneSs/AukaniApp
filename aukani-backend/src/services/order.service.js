import prisma from "../config/prisma.js"
import { bogotaToday, bogotaRange, shiftDate, daysBetween } from "../utils/bogota.js"

const MAX_REPORT_DAYS = 366

// Ventas netas por día (hora de Bogotá). Las devoluciones son pagos negativos.
async function dailyRows(dateFrom, dateTo) {
  return prisma.$queryRaw`
    SELECT to_char((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD') AS day,
           COUNT(DISTINCT o.id) FILTER (WHERE o.status <> 'REFUNDED')::int AS orders,
           CAST(COALESCE(SUM(op.amount), 0) AS FLOAT) AS revenue,
           CAST(COALESCE(-SUM(op.amount) FILTER (WHERE op.amount < 0), 0) AS FLOAT) AS refunds
    FROM "Order" o
    LEFT JOIN "OrderPayment" op ON op."orderId" = o.id
    WHERE o."createdAt" BETWEEN ${dateFrom} AND ${dateTo}
      AND o.status IN ('COMPLETED', 'PARTIAL_REFUND', 'REFUNDED')
    GROUP BY 1`
}

// Utilidad bruta estimada con el costo ACTUAL del producto (no hay costo histórico por venta).
// Solo cuenta las líneas de productos que tienen costo; coveragePct dice qué parte de la venta es.
async function profitTotals(dateFrom, dateTo) {
  const [r] = await prisma.$queryRaw`
    SELECT CAST(COALESCE(SUM((oi.quantity - oi."refundedQty") * oi.price), 0) AS FLOAT) AS revenue,
           CAST(COALESCE(SUM((oi.quantity - oi."refundedQty") * oi.price) FILTER (WHERE p.cost IS NOT NULL), 0) AS FLOAT) AS covered,
           CAST(COALESCE(SUM((oi.quantity - oi."refundedQty") * p.cost) FILTER (WHERE p.cost IS NOT NULL), 0) AS FLOAT) AS cost
    FROM "Order" o
    JOIN "OrderItem" oi ON oi."orderId" = o.id
    JOIN "Product" p ON p.id = oi."productId"
    WHERE o."createdAt" BETWEEN ${dateFrom} AND ${dateTo}
      AND o.status IN ('COMPLETED', 'PARTIAL_REFUND')`
  return {
    grossProfit: Number(r.covered) - Number(r.cost),
    coveragePct: Number(r.revenue) > 0 ? Math.round((Number(r.covered) / Number(r.revenue)) * 100) : 100,
  }
}

async function expensesTotal(dateFrom, dateTo) {
  const agg = await prisma.expense.aggregate({ where: { createdAt: { gte: dateFrom, lte: dateTo } }, _sum: { amount: true } })
  return Number(agg._sum.amount ?? 0)
}

function sumDays(rows) {
  const revenue = rows.reduce((a, r) => a + Number(r.revenue), 0)
  const orders  = rows.reduce((a, r) => a + r.orders, 0)
  return { totalRevenue: revenue, totalOrders: orders, refundsTotal: rows.reduce((a, r) => a + Number(r.refunds), 0),
           avgTicket: orders > 0 ? revenue / orders : 0 }
}

export const orderService = {
  async createSale({ items, payments, userId, shiftId, accountId = null, accountItemUpdates = [], closeAccount = false }) {
    const shift = await prisma.shift.findUnique({ where: { id: shiftId } })
    if (!shift || shift.status !== "OPEN") {
      throw { statusCode: 400, message: "Debes tener un turno abierto para realizar ventas" }
    }

    return prisma.$transaction(async (tx) => {
      let total = 0
      const orderItems = []

      for (const item of items) {
        const product = await tx.product.findUnique({ where: { id: item.productId } })
        if (!product || !product.active) throw { statusCode: 404, message: `Producto no encontrado: ID ${item.productId}` }

        const isService = product.type === "SERVICE"
        // alreadyDecremented: items from AccountItems (dispatch or cashier-added) had stock decremented at add time
        if (!isService && !item.alreadyDecremented && product.stock < item.quantity) {
          throw { statusCode: 409, message: "Stock insuficiente" }
        }

        const customPrice = item.customPrice != null && Number(item.customPrice) > 0
          ? Number(item.customPrice)
          : null
        const effectivePrice = customPrice ?? Number(product.price)
        const originalPrice  = customPrice !== null && customPrice !== Number(product.price)
          ? Number(product.price)
          : null

        total += effectivePrice * item.quantity
        orderItems.push({
          productId: product.id,
          quantity: item.quantity,
          price: effectivePrice,
          ...(originalPrice !== null && { originalPrice }),
          ...(originalPrice !== null && item.priceNote && { priceNote: item.priceNote }),
          addedByUserId: item.addedByUserId ?? userId,
        })

        if (!isService && !item.alreadyDecremented) {
          await tx.product.update({ where: { id: product.id }, data: { stock: { decrement: item.quantity } } })
          await tx.inventoryMovement.create({ data: { productId: product.id, userId, type: "SALE", quantity: item.quantity, reason: "Venta" } })
        }
      }

      const totalPaid = payments.reduce((sum, p) => sum + Number(p.amount), 0)
      if (totalPaid < total) throw { statusCode: 400, message: `Pago insuficiente. Total: ${total}, Pagado: ${totalPaid}` }

      // Distribuir el total real de la venta entre los métodos de pago proporcionalmente.
      // Si el cliente paga $50.000 en efectivo por una venta de $30.000,
      // el negocio retiene $30.000 (no $50.000). El cambio NO entra a caja.
      const change = totalPaid - total
      const paymentsToRecord = payments
        .filter(p => Number(p.amount) > 0)
        .map((p, idx, arr) => {
          const paidAmount = Number(p.amount)
          // El cambio siempre sale del último método de pago con saldo
          // Si hay un solo método: registrar solo el total de la venta
          if (arr.length === 1) {
            return { paymentMethodId: p.paymentMethodId, amount: total }
          }
          // Si hay múltiples métodos: el cambio sale del último que tenga excedente
          if (idx === arr.length - 1) {
            const previousTotal = arr.slice(0, idx).reduce((s, x) => s + Number(x.amount), 0)
            const thisMethodNet = total - previousTotal
            return { paymentMethodId: p.paymentMethodId, amount: Math.max(0, thisMethodNet) }
          }
          // Los métodos anteriores al último se registran completos (asumiendo que no tienen cambio)
          return { paymentMethodId: p.paymentMethodId, amount: paidAmount }
        })
        .filter(p => p.amount > 0)

      const order = await tx.order.create({
        data: {
          total, userId, shiftId,
          items: { create: orderItems },
          payments: { create: paymentsToRecord },
        },
        include: {
          items: { include: { product: { select: { id: true, name: true } } } },
          payments: { include: { paymentMethod: true } },
        },
      })

      // Gestión de cuenta abierta tras el pago
      if (accountId) {
        for (const upd of accountItemUpdates) {
          const ai = await tx.accountItem.findUnique({ where: { id: upd.id } })
          if (!ai) continue
          if (upd.quantityPaid >= ai.quantity) {
            await tx.accountItem.delete({ where: { id: upd.id } })
          } else {
            await tx.accountItem.update({
              where: { id: upd.id },
              data: { quantity: { decrement: upd.quantityPaid } },
            })
          }
        }
        // closeAccount=true cuando el cajero intenta pago completo: eliminar
        // cualquier AccountItem residual (por datos desincronizados) y cerrar.
        if (closeAccount) {
          await tx.accountItem.deleteMany({ where: { accountId } })
          await tx.account.update({
            where: { id: accountId },
            data: { status: "CLOSED", closedAt: new Date() },
          })
        } else {
          const remaining = await tx.accountItem.count({ where: { accountId } })
          if (remaining === 0) {
            await tx.account.update({
              where: { id: accountId },
              data: { status: "CLOSED", closedAt: new Date() },
            })
          }
        }
      }

      return { ...order, change: totalPaid - total }
    })
  },

  async cancel(orderId, userId) {
    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } })
    if (!order) throw { statusCode: 404, message: "Venta no encontrada" }
    if (order.status !== "COMPLETED") throw { statusCode: 409, message: "La venta ya fue cancelada" }

    return prisma.$transaction(async (tx) => {
      for (const item of order.items) {
        const product = await tx.product.findUnique({ where: { id: item.productId } })
        if (product && product.type !== "SERVICE") {
          await tx.product.update({ where: { id: item.productId }, data: { stock: { increment: item.quantity } } })
          await tx.inventoryMovement.create({ data: { productId: item.productId, userId, type: "ENTRY", quantity: item.quantity, reason: `Cancelación venta #${orderId}` } })
        }
      }
      return tx.order.update({ where: { id: orderId }, data: { status: "CANCELLED" } })
    })
  },

  // items: [{ orderItemId, quantity }], refundPaymentMethodId: Int
  async refund(orderId, userId, items, refundPaymentMethodId) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { items: { include: { product: true } }, shift: { select: { status: true } } },
    })
    if (!order) throw { statusCode: 404, message: "Venta no encontrada" }
    if (order.shift.status !== "OPEN") throw { statusCode: 409, message: "Solo se puede devolver mientras el turno de caja de la venta siga abierto" }
    if (order.status === "CANCELLED")      throw { statusCode: 409, message: "La venta está cancelada" }
    if (order.status === "REFUNDED")       throw { statusCode: 409, message: "La venta ya fue devuelta completamente" }
    if (!refundPaymentMethodId)            throw { statusCode: 400, message: "Debes indicar el método de devolución" }

    const paymentMethod = await prisma.paymentMethod.findUnique({ where: { id: refundPaymentMethodId } })
    if (!paymentMethod) throw { statusCode: 400, message: "Método de pago no encontrado" }

    // Validar que cada item exista en la orden y la cantidad sea válida
    for (const r of items) {
      const orderItem = order.items.find(i => i.id === r.orderItemId)
      if (!orderItem) throw { statusCode: 400, message: `Artículo #${r.orderItemId} no pertenece a esta venta` }
      const remaining = orderItem.quantity - orderItem.refundedQty
      if (r.quantity <= 0 || r.quantity > remaining) {
        throw { statusCode: 400, message: `Cantidad inválida para "${orderItem.product?.name}". Máximo a devolver: ${remaining}` }
      }
    }

    const refundTotal = items.reduce((sum, r) => {
      const orderItem = order.items.find(i => i.id === r.orderItemId)
      return sum + Number(orderItem.price) * r.quantity
    }, 0)

    return prisma.$transaction(async (tx) => {
      for (const r of items) {
        const orderItem = order.items.find(i => i.id === r.orderItemId)

        // Actualizar refundedQty en el item
        await tx.orderItem.update({
          where: { id: orderItem.id },
          data: { refundedQty: { increment: r.quantity } },
        })

        if (orderItem.product?.type !== "SERVICE") {
          await tx.product.update({
            where: { id: orderItem.productId },
            data: { stock: { increment: r.quantity } },
          })
          await tx.inventoryMovement.create({
            data: {
              productId: orderItem.productId,
              userId,
              type: "ENTRY",
              quantity: r.quantity,
              reason: `Devolución venta #${orderId}`,
            },
          })
        }
      }

      // Registrar el pago de devolución como monto negativo en el mismo turno
      await tx.orderPayment.create({
        data: { orderId, paymentMethodId: refundPaymentMethodId, amount: -refundTotal },
      })

      // Calcular el estado tras aplicar esta devolución
      const updatedItems = await tx.orderItem.findMany({ where: { orderId } })
      const isFullRefund = updatedItems.every(oi => oi.refundedQty >= oi.quantity)
      const newStatus = isFullRefund ? "REFUNDED" : "PARTIAL_REFUND"

      const updatedOrder = await tx.order.update({
        where: { id: orderId },
        data: { status: newStatus },
        include: {
          items: { include: { product: { select: { id: true, name: true } } } },
          payments: { include: { paymentMethod: true } },
          user: { select: { id: true, name: true } },
        },
      })

      return { order: updatedOrder, refundTotal, refundedItems: items, refundPaymentMethod: paymentMethod.name }
    })
  },

  async getAll({ page = 1, limit = 20, from, to, userId, shiftId } = {}) {
    const skip = (page - 1) * limit
    const where = {}
    if (from || to) { where.createdAt = {}; if (from) where.createdAt.gte = new Date(from); if (to) where.createdAt.lte = new Date(to) }
    if (userId) where.userId = userId
    if (shiftId) where.shiftId = shiftId

    const [raw, total] = await Promise.all([
      prisma.order.findMany({
        where, skip, take: limit, orderBy: { createdAt: "desc" },
        include: {
          user: { select: { id: true, name: true } },
          shift: { select: { status: true } },
          payments: { include: { paymentMethod: true } },
          _count: { select: { items: true } },
          items: { where: { originalPrice: { not: null } }, select: { id: true }, take: 1 },
        },
      }),
      prisma.order.count({ where }),
    ])

    const orders = raw.map(({ items, ...o }) => ({
      ...o,
      hasAdjustedPrices: items.length > 0,
    }))

    return { orders, total, page, limit }
  },

  async getById(id) {
    return prisma.order.findUnique({
      where: { id },
      include: { user: { select: { id: true, name: true } }, shift: { select: { status: true } }, items: { include: { product: { select: { id: true, name: true, barcode: true } }, addedBy: { select: { id: true, name: true } } } }, payments: { include: { paymentMethod: true } } },
    })
  },

  // Venta neta = suma de pagos de la venta. Las devoluciones son pagos negativos
  // (misma fuente que el cierre de turno). Una venta cuenta en el día en que se hizo.
  async getDailySummary() {
    const date = bogotaToday()
    const { from, to } = bogotaRange(date, date)
    const [row] = await prisma.$queryRaw`
      SELECT COUNT(DISTINCT o.id) FILTER (WHERE o.status <> 'REFUNDED')::int AS orders,
             CAST(COALESCE(SUM(op.amount), 0) AS FLOAT) AS revenue
      FROM "Order" o
      LEFT JOIN "OrderPayment" op ON op."orderId" = o.id
      WHERE o."createdAt" BETWEEN ${from} AND ${to}
        AND o.status IN ('COMPLETED', 'PARTIAL_REFUND', 'REFUNDED')`
    return { date, totalOrders: row.orders, totalRevenue: Number(row.revenue) }
  },

  // from/to: "YYYY-MM-DD" en hora de Bogotá (ambos días incluidos).
  // Incluye el período inmediatamente anterior de igual duración para comparar.
  async getAccountingReport({ from, to }) {
    const toDate   = to   || bogotaToday()
    const fromDate = from || shiftDate(toDate, -6)
    if (fromDate > toDate) throw { statusCode: 400, message: "Rango de fechas inválido" }
    const days = daysBetween(fromDate, toDate)
    if (days.length > MAX_REPORT_DAYS) throw { statusCode: 400, message: `El rango máximo es de ${MAX_REPORT_DAYS} días` }
    const prevTo   = shiftDate(fromDate, -1)
    const prevFrom = shiftDate(fromDate, -days.length)
    const prevDays = daysBetween(prevFrom, prevTo)
    const cur  = bogotaRange(fromDate, toDate)
    const prev = bogotaRange(prevFrom, prevTo)
    const dateFrom = cur.from, dateTo = cur.to

    const [dayRows, prevDayRows, hourRows, paymentRows, typeRows, categoryRows, topRows,
           cancelledRow, profit, prevProfit, expenses, prevExpenses] = await Promise.all([
      dailyRows(dateFrom, dateTo),
      dailyRows(prev.from, prev.to),
      prisma.$queryRaw`
        SELECT EXTRACT(HOUR FROM (o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Bogota')::int AS hour,
               COUNT(DISTINCT o.id) FILTER (WHERE o.status <> 'REFUNDED')::int AS orders,
               CAST(COALESCE(SUM(op.amount), 0) AS FLOAT) AS revenue
        FROM "Order" o
        LEFT JOIN "OrderPayment" op ON op."orderId" = o.id
        WHERE o."createdAt" BETWEEN ${dateFrom} AND ${dateTo}
          AND o.status IN ('COMPLETED', 'PARTIAL_REFUND', 'REFUNDED')
        GROUP BY 1`,
      prisma.$queryRaw`
        SELECT pm.name,
               CAST(SUM(op.amount) AS FLOAT) AS amount,
               COUNT(*) FILTER (WHERE op.amount > 0)::int AS count
        FROM "OrderPayment" op
        JOIN "Order" o ON o.id = op."orderId"
        JOIN "PaymentMethod" pm ON pm.id = op."paymentMethodId"
        WHERE o."createdAt" BETWEEN ${dateFrom} AND ${dateTo}
          AND o.status IN ('COMPLETED', 'PARTIAL_REFUND', 'REFUNDED')
        GROUP BY pm.name
        HAVING SUM(op.amount) <> 0
        ORDER BY amount DESC`,
      prisma.$queryRaw`
        SELECT to_char((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD') AS day,
               p.type,
               CAST(SUM((oi.quantity - oi."refundedQty") * oi.price) AS FLOAT) AS revenue
        FROM "Order" o
        JOIN "OrderItem" oi ON oi."orderId" = o.id
        JOIN "Product" p ON p.id = oi."productId"
        WHERE o."createdAt" BETWEEN ${dateFrom} AND ${dateTo}
          AND o.status IN ('COMPLETED', 'PARTIAL_REFUND')
        GROUP BY 1, 2`,
      prisma.$queryRaw`
        SELECT COALESCE(c.name, 'Sin categoría') AS name,
               CAST(SUM(oi.quantity - oi."refundedQty") AS INT) AS quantity,
               CAST(SUM((oi.quantity - oi."refundedQty") * oi.price) AS FLOAT) AS revenue
        FROM "Order" o
        JOIN "OrderItem" oi ON oi."orderId" = o.id
        JOIN "Product" p ON p.id = oi."productId"
        LEFT JOIN "Category" c ON c.id = p."categoryId"
        WHERE o."createdAt" BETWEEN ${dateFrom} AND ${dateTo}
          AND o.status IN ('COMPLETED', 'PARTIAL_REFUND')
        GROUP BY 1
        HAVING SUM(oi.quantity - oi."refundedQty") > 0
        ORDER BY revenue DESC
        LIMIT 8`,
      prisma.$queryRaw`
        SELECT p.name,
               CAST(SUM(oi.quantity - oi."refundedQty") AS INT) AS quantity,
               CAST(SUM((oi.quantity - oi."refundedQty") * oi.price) AS FLOAT) AS revenue
        FROM "Order" o
        JOIN "OrderItem" oi ON oi."orderId" = o.id
        JOIN "Product" p ON p.id = oi."productId"
        WHERE o."createdAt" BETWEEN ${dateFrom} AND ${dateTo}
          AND o.status IN ('COMPLETED', 'PARTIAL_REFUND')
        GROUP BY p.id, p.name
        HAVING SUM(oi.quantity - oi."refundedQty") > 0
        ORDER BY revenue DESC
        LIMIT 8`,
      prisma.order.count({ where: { createdAt: { gte: dateFrom, lte: dateTo }, status: "CANCELLED" } }),
      profitTotals(dateFrom, dateTo),
      profitTotals(prev.from, prev.to),
      expensesTotal(dateFrom, dateTo),
      expensesTotal(prev.from, prev.to),
    ])

    const byDay  = Object.fromEntries(dayRows.map(r => [r.day, r]))
    const byPrev = Object.fromEntries(prevDayRows.map(r => [r.day, r]))
    const byType = {}
    for (const r of typeRows) (byType[r.day] ??= {})[r.type] = Number(r.revenue)

    const dailyTrend = days.map(date => ({
      date,
      revenue:         Number(byDay[date]?.revenue ?? 0),
      orders:          byDay[date]?.orders ?? 0,
      revenueServices: byType[date]?.SERVICE ?? 0,
      revenueProducts: byType[date]?.PHYSICAL ?? 0,
    }))
    const previousTrend = prevDays.map(date => ({ date, revenue: Number(byPrev[date]?.revenue ?? 0) }))

    const totals = sumDays(dayRows)
    const prevTotals = sumDays(prevDayRows)

    const byHour = Object.fromEntries(hourRows.map(r => [r.hour, r]))
    const hourly = Array.from({ length: 24 }, (_, hour) => ({
      hour, revenue: Number(byHour[hour]?.revenue ?? 0), orders: byHour[hour]?.orders ?? 0,
    }))

    return {
      period: { from: dateFrom.toISOString(), to: dateTo.toISOString(), fromDate, toDate, previousFrom: prevFrom, previousTo: prevTo, days: days.length },
      summary: { ...totals, cancelledCount: cancelledRow, expensesTotal: expenses, ...profit },
      previous: { ...prevTotals, expensesTotal: prevExpenses, grossProfit: prevProfit.grossProfit },
      paymentBreakdown: paymentRows.map(r => ({
        name: r.name, amount: Number(r.amount), count: r.count,
        pct: totals.totalRevenue > 0 ? Math.round((Number(r.amount) / totals.totalRevenue) * 100) : 0,
      })),
      dailyTrend,
      previousTrend,
      hourly,
      categoryBreakdown: categoryRows.map(r => ({ name: r.name, quantity: Number(r.quantity), revenue: Number(r.revenue) })),
      topProducts: topRows.map(r => ({ name: r.name, quantity: Number(r.quantity), revenue: Number(r.revenue) })),
    }
  },
}
