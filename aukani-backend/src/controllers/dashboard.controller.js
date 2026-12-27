import { dashboardService } from "../services/dashboard.service.js"

export const dashboardController = {
  async getOperations(req, reply) {
    const { from, to } = req.query
    return reply.send(await dashboardService.getOperations({ from, to }))
  },
}
