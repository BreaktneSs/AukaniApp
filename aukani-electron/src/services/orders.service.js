import api from "./api.js"
export const ordersService = {
  createSale: (data) => api.post("/sale", data).then(r => r.data),
  getAll: (params) => api.get("/orders", { params }).then(r => r.data),
  getById: (id) => api.get(`/orders/${id}`).then(r => r.data),
  cancel: (id) => api.patch(`/orders/${id}/cancel`).then(r => r.data),
  getDailySummary: () => api.get("/orders/summary/daily").then(r => r.data),
  getAccounting: (params) => api.get("/orders/accounting", { params }).then(r => r.data),
  // Excel de ventas del período. Devuelve { blob, filename }.
  downloadSalesReport: (params) =>
    api.get("/orders/sales-report", { params, responseType: "blob" }).then(r => ({
      blob: r.data,
      filename: /filename="?([^";]+)"?/.exec(r.headers["content-disposition"] || "")?.[1] || "ventas.xlsx",
    })),
  getOperations: (params) => api.get("/dashboard/operations", { params }).then(r => r.data),
  refund: (id, items, refundPaymentMethodId) => api.patch(`/orders/${id}/refund`, { items, refundPaymentMethodId }).then(r => r.data),
}