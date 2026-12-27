import { orderService } from "../services/order.service.js"
import { salesReportService } from "../services/salesReport.service.js"
import { auditService } from "../services/audit.service.js"

const ip = (req) => req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.ip

export const orderController = {
  async createSale(req, reply) {
    const { items, payments, shiftId, accountId, accountItemUpdates, closeAccount } = req.body
    const order = await orderService.createSale({ items, payments, userId: req.user.id, shiftId, accountId: accountId || null, accountItemUpdates, closeAccount: !!closeAccount })
    auditService.log({
      userId: req.user.id, userName: req.user.name, userRole: req.user.role,
      action: "SALE_CREATE", entity: "ORDER", entityId: order.id,
      entityLabel: `Venta #${order.id}`,
      newValues: { total: order.total, itemCount: items.length, shiftId },
      ip: ip(req),
    })
    return reply.status(201).send(order)
  },

  async cancel(req, reply) {
    const order = await orderService.cancel(Number(req.params.id), req.user.id)
    auditService.log({
      userId: req.user.id, userName: req.user.name, userRole: req.user.role,
      action: "SALE_CANCEL", entity: "ORDER", entityId: order.id,
      entityLabel: `Venta #${order.id}`,
      newValues: { status: "CANCELLED" },
      ip: ip(req),
    })
    return reply.send(order)
  },

  async getAll(req, reply) {
    const { page, limit, from, to, userId, shiftId } = req.query
    return reply.send(await orderService.getAll({ page: Number(page) || 1, limit: Number(limit) || 20, from, to, userId: userId ? Number(userId) : undefined, shiftId: shiftId ? Number(shiftId) : undefined }))
  },

  async getById(req, reply) {
    const order = await orderService.getById(Number(req.params.id))
    if (!order) return reply.status(404).send({ error: "Venta no encontrada" })
    return reply.send(order)
  },

  async getDailySummary(req, reply) {
    return reply.send(await orderService.getDailySummary())
  },

  async getAccountingReport(req, reply) {
    const { from, to } = req.query
    return reply.send(await orderService.getAccountingReport({ from, to }))
  },

  async getSalesReport(req, reply) {
    const { from, to } = req.query
    const { buffer, filename } = await salesReportService.buildWorkbook({ from, to })
    return reply
      .header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("Content-Disposition", `attachment; filename="${filename}"`)
      .header("Access-Control-Expose-Headers", "Content-Disposition")
      .send(buffer)
  },

  async refund(req, reply) {
    const { items, refundPaymentMethodId } = req.body
    const result = await orderService.refund(Number(req.params.id), req.user.id, items, Number(refundPaymentMethodId))
    auditService.log({
      userId: req.user.id, userName: req.user.name, userRole: req.user.role,
      action: "SALE_REFUND", entity: "ORDER", entityId: result.order.id,
      entityLabel: `Devolución venta #${result.order.id}`,
      newValues: { refundTotal: result.refundTotal, itemCount: items.length, refundPaymentMethod: result.refundPaymentMethod },
      ip: ip(req),
    })
    return reply.send(result)
  },
}
