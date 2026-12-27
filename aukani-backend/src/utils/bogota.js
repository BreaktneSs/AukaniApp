// Colombia no tiene horario de verano: Bogotá es UTC-5 todo el año.
export const BOGOTA_OFFSET_MS = 5 * 3600_000

export const bogotaToday = () => new Date(Date.now() - BOGOTA_OFFSET_MS).toISOString().slice(0, 10)

// "YYYY-MM-DD" (día de Bogotá) → instantes UTC de inicio y fin de ese rango
export function bogotaRange(fromDate, toDate) {
  const from = new Date(`${fromDate}T05:00:00.000Z`)
  const to   = new Date(new Date(`${toDate}T05:00:00.000Z`).getTime() + 86_400_000 - 1)
  return { from, to }
}

export function shiftDate(dateStr, deltaDays) {
  const d = new Date(`${dateStr}T12:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + deltaDays)
  return d.toISOString().slice(0, 10)
}

export function daysBetween(fromDate, toDate) {
  const out = []
  for (let d = fromDate; d <= toDate; d = shiftDate(d, 1)) out.push(d)
  return out
}
