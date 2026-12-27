import { useState, useMemo, useRef, useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import { ordersService } from "@/services/orders.service"
import { inventoryService } from "@/services/inventory.service"
import { Loader2, Calendar, AlertTriangle, ArrowUpRight, ArrowDownRight, RefreshCw, FileSpreadsheet } from "lucide-react"
import toast from "react-hot-toast"
import { formatCOP } from "@/utils/currency"
import DateField from "@/components/ui/DateField"

// ── Helpers ───────────────────────────────────────────────
// Fecha local "YYYY-MM-DD" (toISOString daría la fecha UTC, que de noche ya es el día siguiente)
function toInputDate(date) {
  const p = (n) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
}

const PERIODS = [
  { label: "Hoy",           days: 0 },
  { label: "7 días",        days: 6 },
  { label: "30 días",       days: 29 },
  { label: "Personalizado", days: null },
]

const compactCOP = (v) => {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`
  if (v >= 1_000)     return `$${(v / 1_000).toFixed(0)}K`
  return `$${Math.round(v)}`
}

const upperFirst = (t) => t.charAt(0).toUpperCase() + t.slice(1)
const dayLabel = (dateStr, opts) => new Date(dateStr + "T12:00:00").toLocaleDateString("es-CO", opts)

// Variación porcentual contra el período anterior. null si no hay nada que comparar.
function variation(current, previous) {
  if (!previous) return current ? { isNew: true } : null
  return { pct: ((current - previous) / Math.abs(previous)) * 100 }
}

// ── Tarjeta ───────────────────────────────────────────────
function Section({ title, right, children, className = "" }) {
  return (
    <div className={`card ${className}`}>
      <div className="px-5 py-3.5 border-b flex items-center justify-between gap-3" style={{ borderColor: "var(--border)" }}>
        <h3 className="font-semibold text-sm" style={{ color: "var(--text-primary)" }}>{title}</h3>
        {right}
      </div>
      <div className="p-5">{children}</div>
    </div>
  )
}

function Empty({ text }) {
  return <p className="text-sm py-6 text-center" style={{ color: "var(--text-muted)" }}>{text}</p>
}

// ── KPI con variación ─────────────────────────────────────
function Delta({ current, previous, invert = false }) {
  const v = variation(current, previous)
  if (!v) return null
  if (v.isNew) return <span className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>nuevo</span>
  const flat = Math.abs(v.pct) < 0.05
  const up = v.pct >= 0
  const good = flat ? null : up !== invert
  const color = good === null ? "var(--text-muted)" : good ? "var(--brand)" : "var(--danger)"
  const Icon = up ? ArrowUpRight : ArrowDownRight
  return (
    <span className="inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums" style={{ color }}>
      {!flat && <Icon size={13} />}
      {Math.abs(v.pct).toLocaleString("es-CO", { maximumFractionDigits: 1 })} %
    </span>
  )
}

function KpiCard({ label, value, sub, current, previous, invert, compareLabel }) {
  return (
    <div className="card p-4 flex flex-col gap-1.5 min-w-0">
      <p className="text-xs font-medium uppercase tracking-wide truncate" style={{ color: "var(--text-muted)" }}>{label}</p>
      <p className="font-bold text-2xl tabular-nums leading-tight truncate tracking-tight" style={{ color: "var(--text-primary)" }}>{value}</p>
      <div className="flex items-center gap-2 min-h-[18px]">
        <Delta current={current} previous={previous} invert={invert} />
        {variation(current, previous) && (
          <span className="text-xs truncate" style={{ color: "var(--text-muted)" }}>{compareLabel}</span>
        )}
      </div>
      <p className="text-xs" style={{ color: "var(--text-muted)" }}>{sub}</p>
    </div>
  )
}

// ── Gráfico de líneas (días) con serie del período anterior ──
function useWidth(ref, fallback = 600) {
  const [w, setW] = useState(fallback)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return w
}

// Tope del eje: el menor valor de la forma {1, 2, 2.5, 5} × 10^k que cubre el máximo, así las 4 marcas son números limpios
function niceMax(v) {
  const mag = 10 ** Math.floor(Math.log10(Math.max(v, 1)))
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= v) ?? 10 * mag
  return step
}

const H = 240
const PAD = { top: 16, right: 16, bottom: 28, left: 56 }

function Tooltip({ x, y, W, lines }) {
  const w = 168, h = 22 + lines.length * 16
  const tx = Math.min(Math.max(x - w / 2, PAD.left), W - PAD.right - w)
  const ty = y - h - 12 < PAD.top ? y + 14 : y - h - 12
  return (
    <g pointerEvents="none">
      <rect x={tx} y={ty} width={w} height={h} rx="8" fill="var(--bg-secondary)" stroke="var(--border)" strokeWidth="1" />
      {lines.map((l, i) => (
        <text key={i} x={tx + 12} y={ty + 18 + i * 16} fontSize="11"
          fill={l.color || "var(--text-muted)"} fontWeight={l.bold ? "700" : "400"}>{l.text}</text>
      ))}
    </g>
  )
}

function Axis({ W, max }) {
  const chartH = H - PAD.top - PAD.bottom
  return [0.25, 0.5, 0.75, 1].map(pct => {
    const y = PAD.top + chartH - pct * chartH
    return (
      <g key={pct}>
        <line x1={PAD.left} y1={y} x2={W - PAD.right} y2={y} stroke="var(--border)" strokeWidth="0.6" strokeDasharray="4,4" />
        <text x={PAD.left - 8} y={y + 4} fontSize="11" fill="var(--text-muted)" textAnchor="end">{compactCOP(max * pct)}</text>
      </g>
    )
  })
}

function LineChart({ data }) {
  const wrapRef = useRef(null)
  const svgRef = useRef(null)
  const W = useWidth(wrapRef)
  const [active, setActive] = useState(null)

  const chartW = W - PAD.left - PAD.right
  const chartH = H - PAD.top - PAD.bottom
  const n = data.length
  const max = niceMax(Math.max(...data.map(d => Math.max(d.value, d.prev ?? 0)), 1))
  const hasPrev = data.some(d => d.prev != null)

  const xAt = (i) => n === 1 ? PAD.left + chartW / 2 : PAD.left + (i / (n - 1)) * chartW
  const yAt = (v) => PAD.top + chartH - (v / max) * chartH
  const pts = data.map((d, i) => ({ ...d, x: xAt(i), y: yAt(d.value) }))
  const path = (key) => data.map((d, i) => `${i === 0 ? "M" : "L"} ${xAt(i)} ${yAt(d[key] ?? 0)}`).join(" ")
  const area = `${path("value")} L ${xAt(n - 1)} ${PAD.top + chartH} L ${xAt(0)} ${PAD.top + chartH} Z`

  const onMove = (e) => {
    const svg = svgRef.current
    if (!svg) return
    const r = svg.getBoundingClientRect()
    const px = e.clientX - r.left
    let best = 0, dist = Infinity
    pts.forEach((p, i) => { const d = Math.abs(p.x - px); if (d < dist) { dist = d; best = i } })
    setActive(best)
  }
  const ap = active !== null ? pts[active] : null
  const step = n > 14 ? Math.ceil(n / 10) : 1

  return (
    <div ref={wrapRef} className="w-full select-none" style={{ height: H }}>
      <svg ref={svgRef} width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: "block", cursor: "crosshair" }}
        onMouseMove={onMove} onMouseLeave={() => setActive(null)}>
        <defs>
          <linearGradient id="dashArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.2" />
            <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <Axis W={W} max={max} />
        <path d={area} fill="url(#dashArea)" />
        {hasPrev && <path d={path("prev")} fill="none" stroke="var(--text-muted)" strokeWidth="1.5" strokeDasharray="5,4" opacity="0.7" />}
        <path d={path("value")} fill="none" stroke="var(--brand)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {n <= 14 && pts.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r="3" fill="var(--brand)" stroke="var(--bg-secondary)" strokeWidth="1.5" />
        ))}
        {pts.map((p, i) => i % step === 0 && (
          <text key={i} x={p.x} y={H - 8} textAnchor={i === n - 1 && n > 1 ? "end" : "middle"} fontSize="11"
            fill={active === i ? "var(--brand)" : "var(--text-muted)"} fontWeight={active === i ? "700" : "400"}>{p.label}</text>
        ))}
        {ap && (
          <g>
            <line x1={ap.x} y1={PAD.top} x2={ap.x} y2={PAD.top + chartH} stroke="var(--brand)" strokeWidth="1" strokeDasharray="3,3" opacity="0.6" />
            <circle cx={ap.x} cy={ap.y} r="5" fill="var(--brand)" stroke="var(--bg-secondary)" strokeWidth="2" />
            <Tooltip x={ap.x} y={ap.y} W={W} lines={[
              { text: ap.full },
              { text: formatCOP(ap.value), color: "var(--brand)", bold: true },
              { text: `${ap.orders} ${ap.orders === 1 ? "venta" : "ventas"}` },
              ...(ap.prev != null ? [{ text: `Antes: ${formatCOP(ap.prev)}` }] : []),
            ]} />
          </g>
        )}
      </svg>
    </div>
  )
}

// ── Barras por hora (un solo día) ─────────────────────────
function HourBars({ data }) {
  const wrapRef = useRef(null)
  const W = useWidth(wrapRef)
  const [active, setActive] = useState(null)
  const chartW = W - PAD.left - PAD.right
  const chartH = H - PAD.top - PAD.bottom
  const max = niceMax(Math.max(...data.map(d => d.value), 1))
  const slot = chartW / data.length
  const barW = Math.min(36, slot * 0.7)
  const ap = active !== null ? data[active] : null

  return (
    <div ref={wrapRef} className="w-full select-none" style={{ height: H }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: "block" }} onMouseLeave={() => setActive(null)}>
        <Axis W={W} max={max} />
        {data.map((d, i) => {
          const h = (d.value / max) * chartH
          const x = PAD.left + i * slot + (slot - barW) / 2
          return (
            <g key={d.hour} onMouseEnter={() => setActive(i)}>
              <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={chartH} fill="transparent" />
              <rect x={x} y={PAD.top + chartH - h} width={barW} height={Math.max(h, d.value > 0 ? 2 : 0)} rx="3"
                fill="var(--brand)" opacity={active === null || active === i ? 1 : 0.45} />
              <text x={x + barW / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--text-muted)">{d.hour}h</text>
            </g>
          )
        })}
        {ap && (
          <Tooltip x={PAD.left + active * slot + slot / 2} y={PAD.top + chartH - (ap.value / max) * chartH} W={W} lines={[
            { text: `${ap.hour}:00 a ${ap.hour}:59` },
            { text: formatCOP(ap.value), color: "var(--brand)", bold: true },
            { text: `${ap.orders} ${ap.orders === 1 ? "venta" : "ventas"}` },
          ]} />
        )}
      </svg>
    </div>
  )
}

// ── Listas con barra ──────────────────────────────────────
function Bar({ pct, color = "var(--brand)" }) {
  return (
    <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--bg-tertiary)" }}>
      <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color }} />
    </div>
  )
}

function PaymentsCard({ rows, total }) {
  return (
    <Section title="Por método de pago" right={<span className="text-xs" style={{ color: "var(--text-muted)" }}>neto de devoluciones</span>}>
      {rows.length === 0 ? <Empty text="Sin pagos en este período" /> : (
        <div className="space-y-4">
          {rows.map(p => (
            <div key={p.name} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>{p.name}</span>
                <span className="text-sm font-semibold tabular-nums" style={{ color: "var(--text-primary)" }}>{formatCOP(p.amount)}</span>
              </div>
              <Bar pct={p.pct} />
              <p className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>{p.pct} % · {p.count} {p.count === 1 ? "pago" : "pagos"}</p>
            </div>
          ))}
          <div className="pt-3 border-t flex items-center justify-between" style={{ borderColor: "var(--border)" }}>
            <span className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Total recaudado</span>
            <span className="text-sm font-bold tabular-nums" style={{ color: "var(--text-primary)" }}>{formatCOP(total)}</span>
          </div>
        </div>
      )}
    </Section>
  )
}

function CategoriesCard({ rows }) {
  const total = rows.reduce((s, r) => s + r.revenue, 0)
  return (
    <Section title="Ventas por categoría">
      {rows.length === 0 ? <Empty text="Sin ventas en este período" /> : (
        <div className="space-y-4">
          {rows.map(r => (
            <div key={r.name} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium truncate" style={{ color: "var(--text-primary)" }}>{r.name}</span>
                <span className="text-sm font-semibold tabular-nums" style={{ color: "var(--text-primary)" }}>{formatCOP(r.revenue)}</span>
              </div>
              <Bar pct={total > 0 ? (r.revenue / total) * 100 : 0} color="var(--info)" />
              <p className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
                {total > 0 ? Math.round((r.revenue / total) * 100) : 0} % · {r.quantity} {r.quantity === 1 ? "ud" : "uds"}
              </p>
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}

function TopProductsCard({ rows }) {
  return (
    <Section title="Productos más vendidos">
      {rows.length === 0 ? <Empty text="Sin ventas en este período" /> : (
        <div className="divide-y divide-[color:var(--border)] -my-2" style={{ borderColor: "var(--border)" }}>
          {rows.map((p, i) => (
            <div key={p.name} className="py-2.5 flex items-center gap-3">
              <span className="w-5 text-sm font-semibold tabular-nums text-right" style={{ color: "var(--text-muted)" }}>{i + 1}</span>
              <span className="flex-1 min-w-0 text-sm truncate" style={{ color: "var(--text-primary)" }}>{p.name}</span>
              <span className="text-xs tabular-nums shrink-0" style={{ color: "var(--text-muted)" }}>{p.quantity} {p.quantity === 1 ? "ud" : "uds"}</span>
              <span className="text-sm font-semibold tabular-nums w-24 text-right shrink-0" style={{ color: "var(--text-primary)" }}>{formatCOP(p.revenue)}</span>
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}

const fmtTime = (iso) => new Date(iso).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })
const fmtDateTime = (iso) => new Date(iso).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

function Stat({ label, value, sub, color }) {
  return (
    <div className="rounded-lg p-3 min-w-0" style={{ background: "var(--bg-primary)", border: "1px solid var(--border)" }}>
      <p className="text-xs truncate" style={{ color: "var(--text-muted)" }}>{label}</p>
      <p className="text-lg font-bold tabular-nums truncate" style={{ color: color || "var(--text-primary)" }}>{value}</p>
      {sub && <p className="text-xs truncate" style={{ color: "var(--text-muted)" }}>{sub}</p>}
    </div>
  )
}

// Fila de tabla con columnas de ancho fijo (misma plantilla en encabezado y filas)
function Row({ cols, head, children }) {
  return (
    <div className={`grid gap-3 items-center ${head ? "pb-2 text-xs font-medium" : "py-2.5 text-sm"}`}
      style={{ gridTemplateColumns: cols, color: head ? "var(--text-muted)" : "var(--text-primary)" }}>
      {children}
    </div>
  )
}

function LiveCard({ live }) {
  const cols = "minmax(0,1.4fr) 92px 64px minmax(0,1fr) minmax(0,1fr)"
  return (
    <Section title="Operación ahora"
      right={<span className="inline-flex items-center gap-1.5 text-xs" style={{ color: "var(--brand)" }}>
        <span className="w-1.5 h-1.5 rounded-full" style={{ background: "var(--brand)" }} />en vivo</span>}>
      {live.openShifts.length === 0 ? <Empty text="No hay turnos abiertos" /> : (
        <div className="overflow-x-auto">
          <div className="min-w-[520px]">
            <Row head cols={cols}>
              <span>Cajero</span><span>Desde</span><span className="text-right">Ventas</span>
              <span className="text-right">Cobrado</span><span className="text-right">Efectivo esperado</span>
            </Row>
            <div className="divide-y divide-[color:var(--border)]">
              {live.openShifts.map(sh => (
                <Row key={sh.id} cols={cols}>
                  <span className="truncate">{sh.userName}</span>
                  <span className="tabular-nums whitespace-nowrap" style={{ color: "var(--text-muted)" }}>{fmtTime(sh.openedAt)}</span>
                  <span className="text-right tabular-nums">{sh.orders}</span>
                  <span className="text-right tabular-nums">{formatCOP(sh.collected)}</span>
                  <span className="text-right tabular-nums font-semibold">{formatCOP(sh.expectedCash)}</span>
                </Row>
              ))}
            </div>
          </div>
        </div>
      )}
      <div className="grid grid-cols-3 gap-3 mt-4">
        <Stat label="Despachos en curso" value={live.dispatchesInProgress} />
        <Stat label="Cuentas abiertas" value={live.openAccounts.count} sub={live.openAccounts.count > 0 ? formatCOP(live.openAccounts.total) : undefined} />
        <Stat label="Reservas hoy" value={live.reservationsToday} />
      </div>
      {live.upcomingReservations.length > 0 && (
        <div className="mt-4 pt-3 border-t" style={{ borderColor: "var(--border)" }}>
          <p className="text-xs font-medium mb-1" style={{ color: "var(--text-muted)" }}>Próximas reservas</p>
          <div className="divide-y divide-[color:var(--border)]">
            {live.upcomingReservations.map(r => (
              <div key={r.id} className="py-2 flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 truncate" style={{ color: "var(--text-primary)" }}>{r.clientName}</span>
                <span className="text-xs tabular-nums shrink-0" style={{ color: "var(--text-muted)" }}>{fmtDateTime(r.scheduledAt)}</span>
                <span className="tabular-nums shrink-0 w-24 text-right">{formatCOP(r.totalAmount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Section>
  )
}

function CashCard({ cash }) {
  const cols = "44px minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)"
  const bad = cash.mismatchCount > 0
  return (
    <Section title="Control de caja"
      right={cash.closedCount > 0 && (
        <span className="badge" style={{ background: bad ? "var(--warning-light)" : "var(--brand-light)", color: bad ? "var(--warning)" : "var(--brand)" }}>
          {bad ? `${plural(cash.mismatchCount, "turno con diferencia", "turnos con diferencia")}` : "Sin diferencias"}
        </span>
      )}>
      {cash.closedCount === 0 ? <Empty text="No se cerraron turnos en este período" /> : (
        <div className="overflow-x-auto">
          <div className="min-w-[640px]">
            <Row head cols={cols}>
              <span>Turno</span><span>Cajero</span><span>Cierre</span>
              <span className="text-right">Esperado</span><span className="text-right">Contado</span><span className="text-right">Diferencia</span>
            </Row>
            <div className="divide-y divide-[color:var(--border)]">
              {cash.shifts.map(sh => (
                <Row key={sh.id} cols={cols}>
                  <span className="tabular-nums" style={{ color: "var(--text-muted)" }}>#{sh.id}</span>
                  <span className="truncate">{sh.userName}</span>
                  <span className="tabular-nums text-xs" style={{ color: "var(--text-muted)" }}>{fmtDateTime(sh.closedAt)}</span>
                  <span className="text-right tabular-nums">{formatCOP(sh.expectedCash)}</span>
                  <span className="text-right tabular-nums">{formatCOP(sh.closingCash)}</span>
                  <span className="text-right tabular-nums font-semibold"
                    style={{ color: sh.difference === 0 ? "var(--text-muted)" : sh.difference < 0 ? "var(--danger)" : "var(--warning)" }}>
                    {sh.difference > 0 ? "+" : ""}{formatCOP(sh.difference)}
                  </span>
                </Row>
              ))}
            </div>
            <div className="pt-3 border-t flex items-center justify-between text-xs" style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}>
              <span>
                {plural(cash.closedCount, "turno cerrado", "turnos cerrados")}
                {cash.closedCount > cash.shifts.length && ` · se muestran los últimos ${cash.shifts.length}`}
              </span>
              <span>Diferencia neta{" "}
                <span className="font-semibold tabular-nums" style={{ color: cash.totalDifference === 0 ? "var(--text-primary)" : cash.totalDifference < 0 ? "var(--danger)" : "var(--warning)" }}>
                  {cash.totalDifference > 0 ? "+" : ""}{formatCOP(cash.totalDifference)}
                </span>
              </span>
            </div>
          </div>
        </div>
      )}
    </Section>
  )
}

function MiniList({ title, rows, empty }) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium mb-1" style={{ color: "var(--text-muted)" }}>{title}</p>
      {rows.length === 0 ? <p className="text-sm py-2" style={{ color: "var(--text-muted)" }}>{empty}</p> : (
        <div className="divide-y divide-[color:var(--border)] max-h-56 overflow-y-auto">
          {rows.map(r => (
            <div key={r.key} className="py-2 flex items-center gap-3 text-sm">
              <span className="flex-1 min-w-0 truncate" style={{ color: "var(--text-primary)" }}>{r.name}</span>
              <span className="text-xs tabular-nums shrink-0" style={{ color: "var(--text-muted)" }}>{r.note}</span>
              <span className="tabular-nums font-semibold shrink-0 w-24 text-right" style={{ color: r.color || "var(--text-primary)" }}>{r.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function InventoryCard({ inv, lowStock }) {
  return (
    <Section title="Inventario">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Stat label="Valor al costo" value={formatCOP(inv.valueAtCost)}
          sub={inv.withoutCostCount > 0 ? `${plural(inv.withoutCostCount, "producto sin costo", "productos sin costo")} no incluidos` : "Productos físicos con stock"} />
        <Stat label="Agotados" value={inv.outOfStock} color={inv.outOfStock > 0 ? "var(--danger)" : undefined} />
        <Stat label="Bajo el mínimo" value={inv.lowStock} color={inv.lowStock > 0 ? "var(--warning)" : undefined} />
        <Stat label={`Sin movimiento ${inv.stale.days} días`} value={inv.stale.count} sub={inv.stale.count > 0 ? `${formatCOP(inv.stale.value)} inmovilizados` : undefined} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <MiniList title="Por reponer" empty="Todo el inventario está sobre el mínimo"
          rows={lowStock.map(p => ({ key: p.id, name: p.name, note: `mín. ${p.minStock}`, value: `${p.stock}`, color: p.stock <= 0 ? "var(--danger)" : "var(--warning)" }))} />
        <MiniList title="Mayor capital sin rotación" empty="Sin productos estancados"
          rows={inv.stale.items.map(p => ({ key: p.id, name: p.name, note: `${p.stock} uds`, value: formatCOP(p.value) }))} />
      </div>
    </Section>
  )
}

function ControlsCard({ controls }) {
  const { priceAdjustments: pa, cancellations, refunds } = controls
  const people = (rows) => rows.map(r => ({ key: r.name, name: r.name, note: "", value: plural(r.count, "vez", "veces") }))
  return (
    <Section title="Controles internos">
      <div className="space-y-5">
        <Stat label="Precios modificados en caja" value={pa.count === 0 ? "Ninguno" : plural(pa.count, "artículo", "artículos")}
          sub={pa.count > 0 ? `${formatCOP(pa.discountTotal)} de diferencia contra el precio de lista` : undefined} />
        <MiniList title="Cancelaciones por usuario" rows={people(cancellations)} empty="Sin cancelaciones" />
        <MiniList title="Devoluciones por usuario" rows={people(refunds)} empty="Sin devoluciones" />
      </div>
    </Section>
  )
}

// ── Página ────────────────────────────────────────────────
export default function DashboardPage() {
  const today = toInputDate(new Date())
  const [activePeriod, setActivePeriod] = useState(1)
  const [customFrom, setCustomFrom] = useState(today)
  const [customTo, setCustomTo] = useState(today)

  const { from, to } = useMemo(() => {
    if (activePeriod === 3) return { from: customFrom, to: customTo }
    const f = new Date(); f.setDate(f.getDate() - PERIODS[activePeriod].days)
    return { from: toInputDate(f), to: today }
  }, [activePeriod, customFrom, customTo, today])

  const { data, isLoading, isError, isFetching, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["accounting", from, to],
    queryFn: () => ordersService.getAccounting({ from, to }),
    staleTime: 30_000,
    refetchInterval: to >= today ? 60_000 : false,
  })

  const { data: ops } = useQuery({
    queryKey: ["dashboard-ops", from, to],
    queryFn: () => ordersService.getOperations({ from, to }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  })

  const { data: lowStock = [] } = useQuery({
    queryKey: ["low-stock"],
    queryFn: inventoryService.getLowStock,
    refetchInterval: 120_000,
  })

  const [exporting, setExporting] = useState(false)
  const exportExcel = async () => {
    setExporting(true)
    try {
      const { blob, filename } = await ordersService.downloadSalesReport({ from, to })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url; a.download = filename
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      toast.success("Reporte exportado")
    } catch (e) {
      // con responseType "blob" el mensaje de error del servidor llega dentro de un Blob
      let msg = "No se pudo generar el reporte"
      try { msg = JSON.parse(await e.response.data.text()).error || msg } catch { /* sin detalle */ }
      toast.error(msg)
    } finally {
      setExporting(false)
    }
  }

  const s = data?.summary
  const prev = data?.previous
  const singleDay = data?.period?.days === 1

  const trend = useMemo(() => {
    if (!data) return []
    const n = data.dailyTrend.length
    return data.dailyTrend.map((d, i) => ({
      value: d.revenue,
      orders: d.orders,
      prev: data.previousTrend[i]?.revenue ?? 0,
      label: dayLabel(d.date, n <= 7 ? { weekday: "short", day: "numeric" } : { day: "numeric", month: "short" }),
      full: dayLabel(d.date, { weekday: "long", day: "numeric", month: "long" }),
    }))
  }, [data])

  const hours = useMemo(() => {
    if (!data?.hourly) return []
    const active = data.hourly.filter(h => h.orders > 0).map(h => h.hour)
    const start = Math.min(8, ...(active.length ? active : [8]))
    const end = Math.max(20, ...(active.length ? active : [20]))
    return data.hourly.filter(h => h.hour >= start && h.hour <= end).map(h => ({ hour: h.hour, value: h.revenue, orders: h.orders }))
  }, [data])

  const hasSales = (s?.totalOrders ?? 0) > 0 || (s?.totalRevenue ?? 0) !== 0
  const compareLabel = singleDay ? "vs. día anterior" : "vs. período anterior"
  const rangeText = data
    ? (singleDay
        ? dayLabel(data.period.fromDate, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
        : `${dayLabel(data.period.fromDate, { day: "numeric", month: "short" })} al ${dayLabel(data.period.toDate, { day: "numeric", month: "short", year: "numeric" })}`)
    : ""

  return (
    <div className="p-4 md:p-6 space-y-5 max-w-[1400px]">
      {/* Encabezado + período */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <h1 className="font-display font-bold text-xl" style={{ color: "var(--text-primary)" }}>Dashboard</h1>
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>{upperFirst(rangeText)}</p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            {PERIODS.map((p, i) => (
              <button key={p.label} onClick={() => setActivePeriod(i)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium transition-all border"
                style={{
                  background: activePeriod === i ? "var(--brand)" : "transparent",
                  borderColor: activePeriod === i ? "var(--brand)" : "var(--border)",
                  color: activePeriod === i ? "var(--bg-primary)" : "var(--text-secondary)",
                }}>{p.label}</button>
            ))}
          </div>
          {activePeriod === 3 && (
            <div className="flex items-center gap-1.5">
              <Calendar size={13} style={{ color: "var(--text-muted)" }} />
              <DateField wrapperClassName="w-36" className="input text-xs py-1 px-2 h-8" value={customFrom} max={customTo}
                onChange={e => e.target.value && setCustomFrom(e.target.value)} />
              <span className="text-xs" style={{ color: "var(--text-muted)" }}>a</span>
              <DateField wrapperClassName="w-36" className="input text-xs py-1 px-2 h-8" value={customTo} min={customFrom} max={today}
                onChange={e => e.target.value && setCustomTo(e.target.value)} />
            </div>
          )}
          <button onClick={exportExcel} disabled={exporting} title="Descargar el reporte de ventas del período en Excel"
            className="btn-outline btn-sm flex items-center gap-1.5">
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <FileSpreadsheet size={14} />}
            Exportar Excel
          </button>
          <button onClick={() => refetch()} title="Actualizar" className="btn-ghost w-8 h-8 rounded flex items-center justify-center">
            <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Loader2 size={24} className="animate-spin" style={{ color: "var(--text-muted)" }} />
        </div>
      ) : isError ? (
        <div className="card p-8 text-center space-y-3">
          <p className="text-sm" style={{ color: "var(--text-primary)" }}>No se pudo cargar el reporte.</p>
          <button onClick={() => refetch()} className="btn-outline btn-md">Reintentar</button>
        </div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
            <KpiCard label="Ventas netas" value={formatCOP(s.totalRevenue)}
              current={s.totalRevenue} previous={prev.totalRevenue} compareLabel={compareLabel}
              sub={s.refundsTotal > 0 ? `Neto de ${formatCOP(s.refundsTotal)} en devoluciones` : `${s.totalOrders} ${s.totalOrders === 1 ? "venta" : "ventas"}`} />
            <KpiCard label="Utilidad bruta est." value={formatCOP(s.grossProfit)}
              current={s.grossProfit} previous={prev.grossProfit} compareLabel={compareLabel}
              sub={`Costo actual · cubre ${s.coveragePct} % de la venta`} />
            <KpiCard label="Ticket promedio" value={formatCOP(s.avgTicket)}
              current={s.avgTicket} previous={prev.avgTicket} compareLabel={compareLabel}
              sub={`${s.totalOrders} transacciones`} />
            <KpiCard label="Egresos" value={formatCOP(s.expensesTotal)} invert
              current={s.expensesTotal} previous={prev.expensesTotal} compareLabel={compareLabel}
              sub="Gastos registrados en caja" />
            <KpiCard label="Devoluciones" value={formatCOP(s.refundsTotal)} invert
              current={s.refundsTotal} previous={prev.refundsTotal} compareLabel={compareLabel}
              sub={`${s.cancelledCount} ${s.cancelledCount === 1 ? "venta cancelada" : "ventas canceladas"}`} />
          </div>

          {ops && <LiveCard live={ops.live} />}

          {/* Tendencia */}
          <Section title={singleDay ? "Ventas netas por hora" : "Ventas netas por día"}
            right={!singleDay && (
              <div className="flex items-center gap-4 text-xs" style={{ color: "var(--text-muted)" }}>
                <span className="inline-flex items-center gap-1.5"><span className="w-4 h-0.5" style={{ background: "var(--brand)" }} />Este período</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-4 border-t border-dashed" style={{ borderColor: "var(--text-muted)" }} />Período anterior</span>
              </div>
            )}>
            {!hasSales ? <Empty text="Sin ventas en este período" />
              : singleDay ? <HourBars data={hours} /> : <LineChart data={trend} />}
          </Section>

          {ops && <CashCard cash={ops.cash} />}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <PaymentsCard rows={data.paymentBreakdown} total={s.totalRevenue} />
            <CategoriesCard rows={data.categoryBreakdown} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <TopProductsCard rows={data.topProducts} />
            {ops && <ControlsCard controls={ops.controls} />}
          </div>

          {ops && <InventoryCard inv={ops.inventory} lowStock={lowStock} />}

          <p className="text-xs text-right" style={{ color: "var(--text-muted)" }}>
            Actualizado {new Date(dataUpdatedAt).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })} · utilidad calculada con el costo actual de cada producto
          </p>
        </>
      )}
    </div>
  )
}
