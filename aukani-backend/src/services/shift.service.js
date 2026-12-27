import prisma from "../config/prisma.js"

const SHIFT_INCLUDE = {
  user: { select: { id: true, name: true } },
  shiftPayments: { include: { paymentMethod: true } },
  _count: { select: { orders: true } },
  orders: {
    where: { status: { in: ["COMPLETED", "PARTIAL_REFUND", "REFUNDED"] } },
    select: {
      payments: {
        select: {
          amount: true,
          paymentMethod: { select: { id: true, name: true } },
        },
      },
    },
  },
  expenses: {
    orderBy: { createdAt: "desc" },
    include: {
      user: { select: { id: true, name: true } },
      paymentMethod: { select: { id: true, name: true } },
    },
  },
  completedReservations: {
    where: { status: "COMPLETED" },
    select: {
      id: true,
      depositAmount: true,
      depositMethodId: true,
      depositMethod:  { select: { id: true, name: true } },
      remainingAmount: true,
      remainingMethodId: true,
      remainingMethod: { select: { id: true, name: true } },
    },
  },
  cancelledReservations: {
    where: { status: "CANCELLED" },
    select: {
      id: true,
      depositAmount: true,
      depositMethodId: true,
      depositMethod:  { select: { id: true, name: true } },
      refundPct: true,
    },
  },
}

function enrichOpenShift(shift) {
  if (!shift) return null

  const livePaymentTotals = {}

  for (const order of shift.orders || []) {
    for (const payment of order.payments || []) {
      const id = payment.paymentMethod?.id
      if (!livePaymentTotals[id]) {
        livePaymentTotals[id] = { total: 0, paymentMethod: payment.paymentMethod }
      }
      livePaymentTotals[id].total += Number(payment.amount)
    }
  }

  for (const res of shift.completedReservations || []) {
    if (res.depositMethodId && res.depositAmount) {
      const id = res.depositMethodId
      if (!livePaymentTotals[id]) livePaymentTotals[id] = { total: 0, paymentMethod: res.depositMethod }
      livePaymentTotals[id].total += Number(res.depositAmount)
    }
    if (res.remainingMethodId && res.remainingAmount) {
      const id = res.remainingMethodId
      if (!livePaymentTotals[id]) livePaymentTotals[id] = { total: 0, paymentMethod: res.remainingMethod }
      livePaymentTotals[id].total += Number(res.remainingAmount)
    }
  }

  for (const res of shift.cancelledReservations || []) {
    const retentionPct = 100 - (res.refundPct ?? 0)
    const retentionAmount = Math.round(Number(res.depositAmount) * retentionPct) / 100
    if (retentionAmount > 0 && res.depositMethodId) {
      const id = res.depositMethodId
      if (!livePaymentTotals[id]) livePaymentTotals[id] = { total: 0, paymentMethod: res.depositMethod }
      livePaymentTotals[id].total += retentionAmount
    }
  }

  const liveShiftPayments = Object.entries(livePaymentTotals).map(([id, data]) => ({
    id: `live-${id}`,
    paymentMethodId: Number(id),
    total: data.total,
    paymentMethod: data.paymentMethod,
  }))

  const { orders, expenses, completedReservations, cancelledReservations, ...rest } = shift
  return { ...rest, shiftPayments: liveShiftPayments, expenses: expenses || [] }
}

// Cobros por método de pago y efectivo esperado de un turno (abierto o cerrado).
// Única fuente: la usan el cierre de turno y el dashboard, así que siempre coinciden.
// Efectivo esperado = apertura + cobros en efectivo (ventas, reservas) - egresos en efectivo.
// Las devoluciones ya van como pagos negativos de la venta.
export async function shiftCashSummary(shiftId, openingCash) {
  const orders = await prisma.order.findMany({
    where: { shiftId, status: { in: ["COMPLETED", "PARTIAL_REFUND", "REFUNDED"] } },
    select: { payments: { select: { paymentMethodId: true, amount: true } } },
  })

  const paymentTotals = {}
  for (const order of orders) {
    for (const payment of order.payments) {
      paymentTotals[payment.paymentMethodId] = (paymentTotals[payment.paymentMethodId] || 0) + Number(payment.amount)
    }
  }

  const completedReservations = await prisma.reservation.findMany({
    where: { completedShiftId: shiftId, status: "COMPLETED" },
    select: { depositAmount: true, depositMethodId: true, remainingAmount: true, remainingMethodId: true },
  })
  for (const res of completedReservations) {
    if (res.depositMethodId && res.depositAmount) {
      paymentTotals[res.depositMethodId] = (paymentTotals[res.depositMethodId] || 0) + Number(res.depositAmount)
    }
    if (res.remainingMethodId && res.remainingAmount) {
      paymentTotals[res.remainingMethodId] = (paymentTotals[res.remainingMethodId] || 0) + Number(res.remainingAmount)
    }
  }

  const cancelledReservations = await prisma.reservation.findMany({
    where: { cancelledShiftId: shiftId, status: "CANCELLED" },
    select: { depositAmount: true, depositMethodId: true, refundPct: true },
  })
  for (const res of cancelledReservations) {
    const retentionPct = 100 - (res.refundPct ?? 0)
    const retentionAmount = Math.round(Number(res.depositAmount) * retentionPct) / 100
    if (retentionAmount > 0 && res.depositMethodId) {
      paymentTotals[res.depositMethodId] = (paymentTotals[res.depositMethodId] || 0) + retentionAmount
    }
  }

  const expenses = await prisma.expense.findMany({ where: { shiftId } })
  const cashMethod = await prisma.paymentMethod.findFirst({ where: { name: "Efectivo" } })
  const cashSales = paymentTotals[cashMethod?.id] || 0
  const cashExpenses = expenses
    .filter(e => e.paymentMethodId === cashMethod?.id)
    .reduce((s, e) => s + Number(e.amount), 0)
  const expectedCash = Number(openingCash) + cashSales - cashExpenses

  return { paymentTotals, cashSales, cashExpenses, expectedCash }
}

export const shiftService = {
  async getOpenShift(userId) {
    const shift = await prisma.shift.findFirst({
      where: { userId, status: "OPEN" },
      include: SHIFT_INCLUDE,
    })
    return enrichOpenShift(shift)
  },

  async getOpenByDevice(deviceId) {
    const shift = await prisma.shift.findFirst({
      where: { deviceId, status: "OPEN" },
      include: SHIFT_INCLUDE,
    })
    return enrichOpenShift(shift)
  },

  async getActiveForDevice(userId, deviceId) {
    let shift = await prisma.shift.findFirst({
      where: { deviceId, status: "OPEN" },
      include: SHIFT_INCLUDE,
    })
    if (!shift) {
      const orphan = await prisma.shift.findFirst({
        where: { userId, status: "OPEN", deviceId: null },
        select: { id: true },
      })
      if (orphan) {
        await prisma.shift.update({ where: { id: orphan.id }, data: { deviceId } })
        shift = await prisma.shift.findFirst({ where: { id: orphan.id }, include: SHIFT_INCLUDE })
      }
    }
    return enrichOpenShift(shift)
  },

  async openShift(userId, openingCash, deviceId, deviceIp) {
    if (deviceId) {
      const existing = await this.getOpenByDevice(deviceId)
      if (existing) throw { statusCode: 409, message: "Ya hay un turno abierto en este dispositivo" }
    }
    return prisma.shift.create({ data: { userId, openingCash, deviceId: deviceId || null, deviceIp: deviceIp || null } })
  },

  async closeShift(shiftId, userId, role, { closingCash, notes }) {
    const shift = await prisma.shift.findUnique({
      where: { id: shiftId },
    })

    if (!shift) throw { statusCode: 404, message: "Turno no encontrado" }
    if (shift.status === "CLOSED") throw { statusCode: 409, message: "El turno ya está cerrado" }

    const isAdmin = role === "ADMIN" || role === "JEFE"
    if (!isAdmin && shift.userId !== userId) {
      throw { statusCode: 403, message: "No puedes cerrar el turno de otro cajero" }
    }

    const { paymentTotals, expectedCash } = await shiftCashSummary(shiftId, shift.openingCash)
    const difference = Number(closingCash) - expectedCash

    const shiftPaymentData = Object.entries(paymentTotals).map(([methodId, total]) => ({
      shiftId,
      paymentMethodId: Number(methodId),
      total,
    }))

    const openSubShifts = await prisma.subShift.findMany({
      where: { parentShiftId: shiftId, status: "OPEN" },
      select: { id: true },
    })

    // El shift.update con include:shiftPayments va AL FINAL del arreglo — Prisma
    // ejecuta cada operación de $transaction en orden dentro de la misma
    // transacción, así que si el update+include corriera primero (como estaba
    // antes), su "include" vería la tabla shiftPayment tal como estaba ANTES de
    // los upsert de más abajo, y devolvería el arreglo vacío en la respuesta
    // inmediata (aunque los upsert sí aplicaran bien en la base). No afecta a la
    // UI hoy — nadie usa esa respuesta directa, todos vuelven a pedir los datos —
    // pero deja la respuesta correcta desde ya, por si algo la llega a necesitar.
    const results = await prisma.$transaction([
      prisma.subShift.updateMany({
        where: { parentShiftId: shiftId, status: "OPEN" },
        data: { status: "CLOSED", closedAt: new Date() },
      }),
      prisma.dispatchOrder.updateMany({
        where: {
          subShiftId: { in: openSubShifts.map(s => s.id) },
          status: "PENDING",
        },
        data: { status: "CANCELLED" },
      }),
      ...shiftPaymentData.map((sp) =>
        prisma.shiftPayment.upsert({
          where: { shiftId_paymentMethodId: { shiftId: sp.shiftId, paymentMethodId: sp.paymentMethodId } },
          update: { total: sp.total },
          create: sp,
        })
      ),
      prisma.shift.update({
        where: { id: shiftId },
        data: { status: "CLOSED", closingCash, expectedCash, difference, notes, closedAt: new Date() },
        include: {
          shiftPayments: { include: { paymentMethod: true } },
          user: { select: { id: true, name: true } },
        },
      }),
    ])

    return results[results.length - 1]
  },

  async getAll({ page = 1, limit = 20, userId, status, from, to } = {}) {
    const skip = (page - 1) * limit
    const where = {}
    if (userId) where.userId = userId
    if (status === "OPEN" || status === "CLOSED") where.status = status
    // from/to llegan como ISO ya calculados en la hora local del cliente
    // (inicio y fin del día), así que acá se usan tal cual.
    if (from || to) {
      where.openedAt = {}
      if (from) where.openedAt.gte = new Date(from)
      if (to)   where.openedAt.lte = new Date(to)
    }

    const [shifts, total] = await Promise.all([
      prisma.shift.findMany({
        where,
        skip,
        take: limit,
        orderBy: { openedAt: "desc" },
        include: {
          user: { select: { id: true, name: true } },
          shiftPayments: { include: { paymentMethod: true } },
          _count: { select: { orders: true } },
          orders: {
            where: { status: { in: ["COMPLETED", "PARTIAL_REFUND", "REFUNDED"] } },
            select: {
              payments: {
                select: {
                  amount: true,
                  paymentMethod: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
      }),
      prisma.shift.count({ where }),
    ])

    const enriched = shifts.map(shift => {
      if (shift.status === "CLOSED") {
        const { orders, ...rest } = shift
        return rest
      }

      const livePaymentTotals = {}
      for (const order of shift.orders || []) {
        for (const payment of order.payments || []) {
          const methodId = payment.paymentMethod?.id
          if (!livePaymentTotals[methodId]) {
            livePaymentTotals[methodId] = { total: 0, paymentMethod: payment.paymentMethod }
          }
          livePaymentTotals[methodId].total += Number(payment.amount)
        }
      }

      const liveShiftPayments = Object.entries(livePaymentTotals).map(([id, data]) => ({
        id: `live-${id}`,
        shiftId: shift.id,
        paymentMethodId: Number(id),
        total: data.total,
        paymentMethod: data.paymentMethod,
      }))

      const { orders, ...rest } = shift
      return { ...rest, shiftPayments: liveShiftPayments }
    })

    return { shifts: enriched, total, page, limit }
  },

  async getById(id) {
    const shift = await prisma.shift.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, name: true } },
        shiftPayments: { include: { paymentMethod: true } },
        orders: {
          orderBy: { createdAt: "desc" },
          include: {
            items: { include: { product: { select: { name: true } }, addedBy: { select: { id: true, name: true } } } },
            payments: { include: { paymentMethod: true } },
          },
        },
        expenses: {
          orderBy: { createdAt: "desc" },
          include: {
            user: { select: { id: true, name: true } },
            paymentMethod: { select: { id: true, name: true } },
          },
        },
      },
    })

    if (!shift) return null

    if (shift.status === "OPEN") {
      const livePaymentTotals = {}
      for (const order of shift.orders.filter(o => ["COMPLETED", "PARTIAL_REFUND", "REFUNDED"].includes(o.status))) {
        for (const payment of order.payments) {
          const id = payment.paymentMethod?.id
          if (!livePaymentTotals[id]) {
            livePaymentTotals[id] = { total: 0, paymentMethod: payment.paymentMethod }
          }
          livePaymentTotals[id].total += Number(payment.amount)
        }
      }
      shift.shiftPayments = Object.entries(livePaymentTotals).map(([id, data]) => ({
        id: `live-${id}`,
        paymentMethodId: Number(id),
        total: data.total,
        paymentMethod: data.paymentMethod,
      }))
    }

    return shift
  },
}
