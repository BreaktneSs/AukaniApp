import { useState, useEffect, useRef, useLayoutEffect } from "react"
import { createPortal } from "react-dom"
import { Calendar, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react"

// Selector de fecha con el estilo del programa. Reemplaza a <input type="date">, cuyo calendario
// desplegable lo dibuja el navegador y no se puede estilizar.
//
// value / min / max: "YYYY-MM-DD" (o "" sin valor). onChange recibe un objeto con forma de evento,
// { target: { value } }, para poder sustituir al input nativo sin tocar los manejadores existentes.
// El resto de props (className, style, required, placeholder...) van al campo de texto.

const WEEKDAYS = ["L", "M", "M", "J", "V", "S", "D"]
const POPOVER_W = 284
const POPOVER_H = 352

const pad = (n) => String(n).padStart(2, "0")
const toStr = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`
const dateStr = (date) => toStr(date.getFullYear(), date.getMonth(), date.getDate())
const todayStr = () => dateStr(new Date())

function parse(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str || "")
  return m ? { y: +m[1], m: +m[2] - 1, d: +m[3] } : null
}

// Suma días con Date local (maneja cambios de mes y año)
function addDays(str, delta) {
  const p = parse(str)
  return dateStr(new Date(p.y, p.m, p.d + delta))
}

// Cuadrícula de 6 semanas que empieza en lunes
function monthGrid(y, m) {
  const offset = (new Date(y, m, 1).getDay() + 6) % 7
  return Array.from({ length: 42 }, (_, i) => dateStr(new Date(y, m, 1 - offset + i)))
}

const display = (str) => {
  const p = parse(str)
  return p ? new Date(p.y, p.m, p.d).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" }) : ""
}

function NavButton({ onClick, label, children }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
      className="btn-ghost w-7 h-7 rounded flex items-center justify-center shrink-0">
      {children}
    </button>
  )
}

export default function DateField({
  value = "", onChange, min, max, className = "", wrapperClassName = "", style, hideIcon = false, placeholder = "Seleccionar fecha", ...rest
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => parse(value) ?? parse(todayStr()))
  const [focus, setFocus] = useState(value || todayStr())
  const [pos, setPos] = useState({ left: 0, top: 0 })
  const wrapRef = useRef(null)
  const inputRef = useRef(null)
  const popRef = useRef(null)

  const selected = parse(value) ? value : ""
  const today = todayStr()
  const isDisabled = (s) => (min && s < min) || (max && s > max)

  const place = () => {
    const r = inputRef.current?.getBoundingClientRect()
    if (!r) return
    const left = Math.min(Math.max(8, r.left), window.innerWidth - POPOVER_W - 8)
    const below = r.bottom + 6
    const top = below + POPOVER_H > window.innerHeight && r.top - 6 - POPOVER_H > 8 ? r.top - 6 - POPOVER_H : below
    setPos({ left, top })
  }

  const openCalendar = () => {
    if (rest.disabled) return
    const base = selected || (max && today > max ? max : min && today < min ? min : today)
    setView(parse(base))
    setFocus(base)
    place()
    setOpen(true)
  }

  const choose = (s) => {
    if (isDisabled(s)) return
    onChange?.({ target: { value: s } })
    setOpen(false)
    inputRef.current?.focus()
  }

  const moveFocus = (delta) => {
    let next = addDays(focus, delta)
    if (isDisabled(next)) return
    setFocus(next)
    const p = parse(next)
    setView({ y: p.y, m: p.m })
  }

  // Cerrar con clic fuera, y seguir al campo si la página se desplaza o cambia de tamaño
  useEffect(() => {
    if (!open) return
    const onDown = (e) => {
      if (popRef.current?.contains(e.target) || wrapRef.current?.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    window.addEventListener("resize", place)
    window.addEventListener("scroll", place, true)
    return () => {
      document.removeEventListener("mousedown", onDown)
      window.removeEventListener("resize", place)
      window.removeEventListener("scroll", place, true)
    }
  }, [open])

  useLayoutEffect(() => { if (open) place() }, [open])

  const onKeyDown = (e) => {
    if (!open) {
      if (["Enter", " ", "ArrowDown"].includes(e.key)) { e.preventDefault(); openCalendar() }
      return
    }
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    if (e.key in moves) { e.preventDefault(); moveFocus(moves[e.key]) }
    else if (e.key === "Enter") { e.preventDefault(); choose(focus) }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false) }
    else if (e.key === "Tab") setOpen(false)
  }

  const shiftMonth = (months) => setView(({ y, m }) => {
    const d = new Date(y, m + months, 1)
    return { y: d.getFullYear(), m: d.getMonth() }
  })

  const cells = monthGrid(view.y, view.m)
  const title = new Date(view.y, view.m, 1).toLocaleDateString("es-CO", { month: "long" })

  return (
    <div ref={wrapRef} className={`relative ${wrapperClassName}`}>
      {/* Campo de texto normal (no readOnly) para que `required` siga validando el formulario */}
      <input
        ref={inputRef} type="text" autoComplete="off" inputMode="none"
        className={className} placeholder={placeholder} value={display(selected)}
        onChange={() => {}} onClick={() => (open ? setOpen(false) : openCalendar())} onKeyDown={onKeyDown}
        style={{ cursor: "pointer", ...style, ...(hideIcon ? {} : { paddingRight: 30 }) }}
        aria-haspopup="dialog" aria-expanded={open}
        {...rest}
      />
      {!hideIcon && (
        <Calendar size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
          style={{ color: open ? "var(--brand)" : "var(--text-muted)" }} />
      )}

      {open && createPortal(
        <div ref={popRef} role="dialog" aria-label="Calendario"
          onMouseDown={(e) => e.preventDefault()}  // no quitar el foco del campo al hacer clic
          className="animate-fade-in rounded-xl p-3 select-none"
          style={{
            position: "fixed", left: pos.left, top: pos.top, width: POPOVER_W, zIndex: 9999,
            background: "var(--bg-secondary)", border: "1px solid var(--border)", color: "var(--text-primary)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.28)",
          }}>
          <div className="flex items-center justify-between mb-2">
            <NavButton onClick={() => shiftMonth(-12)} label="Año anterior"><ChevronsLeft size={15} /></NavButton>
            <NavButton onClick={() => shiftMonth(-1)} label="Mes anterior"><ChevronLeft size={15} /></NavButton>
            <span className="flex-1 text-center text-sm font-semibold capitalize" style={{ color: "var(--text-primary)" }}>
              {title} {view.y}
            </span>
            <NavButton onClick={() => shiftMonth(1)} label="Mes siguiente"><ChevronRight size={15} /></NavButton>
            <NavButton onClick={() => shiftMonth(12)} label="Año siguiente"><ChevronsRight size={15} /></NavButton>
          </div>

          <div className="grid grid-cols-7 mb-1">
            {WEEKDAYS.map((w, i) => (
              <span key={i} className="h-7 flex items-center justify-center text-xs font-medium" style={{ color: "var(--text-muted)" }}>{w}</span>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-y-0.5">
            {cells.map((s) => {
              const inMonth = parse(s).m === view.m
              const disabled = isDisabled(s)
              const isSel = s === selected
              const isToday = s === today
              const isFocus = s === focus
              return (
                <button key={s} type="button" disabled={disabled} onClick={() => choose(s)}
                  aria-label={display(s)} aria-pressed={isSel}
                  className={`h-9 rounded-md text-sm tabular-nums transition-colors ${disabled || isSel ? "" : "hover:bg-[color:var(--bg-tertiary)]"}`}
                  style={{
                    background: isSel ? "var(--brand)" : "transparent",
                    color: isSel ? "var(--bg-primary)" : inMonth ? "var(--text-primary)" : "var(--text-muted)",
                    fontWeight: isSel ? 700 : isToday ? 600 : 400,
                    opacity: disabled ? 0.3 : inMonth || isSel ? 1 : 0.55,
                    cursor: disabled ? "not-allowed" : "pointer",
                    border: isToday && !isSel ? "1px solid var(--brand)" : "1px solid transparent",
                    boxShadow: isFocus && !isSel ? "0 0 0 2px var(--brand-light)" : undefined,
                  }}>
                  {parse(s).d}
                </button>
              )
            })}
          </div>

          <div className="flex items-center justify-between mt-2 pt-2 border-t" style={{ borderColor: "var(--border)" }}>
            <button type="button" disabled={isDisabled(today)} onClick={() => choose(today)}
              className="btn-ghost btn-sm" style={{ color: "var(--brand)" }}>Hoy</button>
            {selected && !rest.required && (
              <button type="button" className="btn-ghost btn-sm"
                onClick={() => { onChange?.({ target: { value: "" } }); setOpen(false) }}>Limpiar</button>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
