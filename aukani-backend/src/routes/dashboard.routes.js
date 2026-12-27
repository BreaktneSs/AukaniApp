import { dashboardController } from "../controllers/dashboard.controller.js"
import { adminOrJefe } from "../middlewares/auth.js"

export async function dashboardRoutes(fastify) {
  fastify.get("/dashboard/operations", { preHandler: adminOrJefe }, dashboardController.getOperations)
}
