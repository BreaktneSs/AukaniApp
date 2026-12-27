import { useState, useRef, useCallback, useEffect } from "react"
import jsPDF from "jspdf"
import autoTable from "jspdf-autotable"
import * as XLSX from "xlsx"
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { inventoryService } from "@/services/inventory.service"
import { getImageUrl } from "@/services/api"
import { productsService } from "@/services/products.service"
import { categoriesService } from "@/services/catalog.service"
import { useAuthStore } from "@/store/auth.store"
import { useUiStore } from "@/store/ui.store"
import { formatCOP } from "@/utils/currency"
import NumPad from "@/components/ui/NumPad"
import {
  Plus, Minus, Loader2, Package, X, ChevronRight,
  TrendingUp, ShoppingCart, AlertTriangle, Search,
  Edit2, Trash2, Upload, Camera, SlidersHorizontal,
  ChevronDown, ChevronUp, Wrench, RefreshCw, RotateCcw, EyeOff, CalendarSearch
} from "lucide-react"
import Checkbox from "@/components/ui/Checkbox"
import toast from "react-hot-toast"
import { confirm } from "@/components/ui/ConfirmDialog"
import DateField from "@/components/ui/DateField"

// ── Tipos de movimiento ───────────────────────────────────
const TYPE = {
  ENTRY: { label: "Entrada", color: "var(--brand)",  bg: "var(--brand-light)" },
  EXIT:  { label: "Salida",  color: "var(--danger)", bg: "var(--danger-light)" },
  SALE:  { label: "Venta",   color: "var(--info)",   bg: "#dbeafe" },
}

// ── SVG Placeholder ───────────────────────────────────────
function ImgPlaceholder({ size = "md" }) {
  const cls = size === "sm" ? "w-9 h-9" : "w-full h-28"
  const iconCls = size === "sm" ? "w-4 h-4" : "w-8 h-8"
  return (
    <div className={`${cls} rounded-lg flex items-center justify-center`} style={{ background: "var(--bg-tertiary)" }}>
      <svg viewBox="0 0 48 48" fill="none" className={iconCls}>
        <rect x="4" y="10" width="40" height="28" rx="3" stroke="currentColor" strokeWidth="2" fill="none" style={{ color: "var(--border)" }} />
        <circle cx="16" cy="20" r="4" stroke="currentColor" strokeWidth="2" fill="none" style={{ color: "var(--border)" }} />
        <path d="M4 32 L14 22 L22 30 L30 22 L44 36" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" style={{ color: "var(--border)" }} />
      </svg>
    </div>
  )
}

function ProductImg({ imageUrl, name, size = "md" }) {
  const [err, setErr] = useState(false)
  if (!imageUrl || err) return <ImgPlaceholder size={size} />
  const cls = size === "sm" ? "w-9 h-9" : "w-full h-28"
  return <img src={getImageUrl(imageUrl)} alt={name} onError={() => setErr(true)} className={`${cls} rounded-lg object-cover`} />
}

// ── ImageUploader ─────────────────────────────────────────
function ImageUploader({ currentUrl, productId, onUploaded }) {
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState(currentUrl || null)
  const inputRef = useRef(null)

  const handleFile = async (file) => {
    if (!file) return
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { toast.error("Solo JPG, PNG o WEBP"); return }
    if (file.size > 2 * 1024 * 1024) { toast.error("Máximo 2MB"); return }
    const reader = new FileReader()
    reader.onload = e => setPreview(e.target.result)
    reader.readAsDataURL(file)
    if (productId) {
      setUploading(true)
      try { const r = await productsService.uploadImage(productId, file); onUploaded?.(r.imageUrl); toast.success("Imagen actualizada") }
      catch { toast.error("Error al subir imagen"); setPreview(currentUrl || null) }
      finally { setUploading(false) }
    } else { onUploaded?.(file) }
  }

  return (
    <div>
      <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--text-secondary)" }}>Imagen</label>
      <div className="relative rounded-lg border-2 border-dashed transition-all duration-150 cursor-pointer overflow-hidden"
        style={{ borderColor: dragging ? "var(--brand)" : "var(--border)", background: "var(--bg-primary)" }}
        onDragOver={e => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files[0]) }}
        onClick={() => inputRef.current?.click()}>
        <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={e => handleFile(e.target.files[0])} />
        {preview ? (
          <div className="relative">
            <img src={preview.startsWith("/") ? getImageUrl(preview) : preview} alt="Preview" className="w-full h-28 object-cover" />
            <div className="absolute inset-0 bg-black/40 opacity-0 hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
              <Camera size={16} className="text-white" /><span className="text-white text-xs font-medium">Cambiar</span>
            </div>
            {uploading && <div className="absolute inset-0 bg-black/50 flex items-center justify-center"><Loader2 size={20} className="animate-spin text-white" /></div>}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 py-4">
            <div className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: "var(--bg-tertiary)" }}>
              <Upload size={14} style={{ color: "var(--text-muted)" }} />
            </div>
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>Arrastra o haz clic · JPG/PNG/WEBP · 2MB</p>
          </div>
        )}
      </div>
      {preview && <button type="button" onClick={e => { e.stopPropagation(); setPreview(null); onUploaded?.(null) }} className="mt-1 text-xs btn-ghost px-2 py-1 rounded" style={{ color: "var(--danger)" }}>Quitar imagen</button>}
    </div>
  )
}

// ── Modal crear/editar producto ───────────────────────────
function ProductModal({ product, categories, onClose, onSave }) {
  const isNew = !product
  const { touchMode } = useUiStore()
  const [priceNumPad, setPriceNumPad] = useState(null) // "price" | "cost" | null
  const [form, setForm] = useState({
    name: product?.name || "", price: product?.price ? String(Math.round(Number(product.price))) : "", cost: product?.cost ? String(Math.round(Number(product.cost))) : "",
    type: product?.type || "PHYSICAL",
    stock: product?.stock || 0, minStock: product?.minStock || 0,
    barcode: product?.barcode || "", sku: product?.sku || "", categoryId: product?.categoryId || "",
  })
  const [pendingImage, setPendingImage] = useState(null)
  const [skuAuto, setSkuAuto] = useState(isNew && !product?.sku)
  const [skuLoading, setSkuLoading] = useState(false)
  const isService = form.type === "SERVICE"

  // Genera y aplica SKU desde el backend
  const fetchSku = useCallback(async (type, categoryId) => {
    setSkuLoading(true)
    try {
      const sku = await productsService.generateSku(type, categoryId || null)
      setForm(f => ({ ...f, sku }))
    } catch { /* silencioso */ }
    finally { setSkuLoading(false) }
  }, [])

  // Auto-generar al abrir (nuevo producto) o cuando cambia tipo/categoría en modo auto
  useEffect(() => {
    if (isNew && skuAuto) fetchSku(form.type, form.categoryId)
  }, [form.type, form.categoryId, skuAuto, isNew])

  const handleSubmit = (e) => {
    e.preventDefault()
    onSave({
      ...form,
      price: Number(form.price),
      cost: form.cost ? Number(form.cost) : undefined,
      minStock: isService ? 0 : Number(form.minStock),
      barcode: isService ? undefined : (form.barcode || undefined),
      categoryId: form.categoryId ? Number(form.categoryId) : undefined,
    }, pendingImage)
  }

  const field = (label, key, type = "text", props = {}) => (
    <div>
      <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>{label}</label>
      <input type={type} className="input" value={form[key]} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} {...props} />
    </div>
  )

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.6)" }} onClick={onClose}>
      <div className="card p-6 w-full max-w-md animate-slide-up overflow-y-auto max-h-[90vh]" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display font-bold text-lg" style={{ color: "var(--text-primary)" }}>{product ? "Editar producto" : "Nuevo producto"}</h2>
          <button onClick={onClose} className="btn-ghost w-7 h-7 rounded flex items-center justify-center"><X size={15} /></button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3">
          {/* Tipo */}
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--text-secondary)" }}>Tipo</label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { value: "PHYSICAL", label: "Producto físico", icon: Package },
                { value: "SERVICE", label: "Servicio", icon: Wrench },
              ].map(({ value, label, icon: Icon }) => (
                <button key={value} type="button"
                  onClick={() => setForm(f => ({ ...f, type: value }))}
                  className="flex items-center gap-2 px-3 py-2.5 rounded-lg border text-sm font-medium transition-all"
                  style={{
                    background: form.type === value ? "var(--brand-light)" : "transparent",
                    borderColor: form.type === value ? "var(--brand)" : "var(--border)",
                    color: form.type === value ? "var(--brand)" : "var(--text-secondary)",
                  }}>
                  <Icon size={14} />
                  {label}
                </button>
              ))}
            </div>
            {isService && (
              <p className="text-xs mt-1.5" style={{ color: "var(--text-muted)" }}>
                Los servicios no tienen stock ni código de barras.
              </p>
            )}
          </div>
          <ImageUploader currentUrl={product?.imageUrl} productId={product?.id} onUploaded={v => setPendingImage(v instanceof File ? v : null)} />
          {field("Nombre *", "name", "text", { required: true, autoFocus: true })}
          <div className="grid grid-cols-2 gap-3">
            {[
              { key: "price", label: "Precio *", required: true },
              { key: "cost",  label: "Costo",    required: false },
            ].map(({ key, label, required }) => (
              <div key={key}>
                <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>{label}</label>
                {touchMode ? (
                  <button type="button" className="input w-full text-left font-mono"
                    style={{ color: form[key] ? "var(--text-primary)" : "var(--text-muted)" }}
                    onClick={() => setPriceNumPad(key)}>
                    {form[key] ? new Intl.NumberFormat("es-CO").format(Number(form[key])) : "0"}
                  </button>
                ) : (
                  <input
                    type="text" inputMode="numeric" required={required} className="input"
                    placeholder="0"
                    value={form[key] ? new Intl.NumberFormat("es-CO").format(Number(form[key])) : ""}
                    onChange={e => setForm(f => ({ ...f, [key]: e.target.value.replace(/\D/g, "") }))}
                  />
                )}
              </div>
            ))}
          </div>
          {!isService && (
            <div>
              {field("Stock mínimo", "minStock", "number", { min: 0 })}
            </div>
          )}

          {/* SKU — campo estandarizado con generación automática */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                SKU
              </label>
              {isNew && (
                <div className="flex items-center gap-2">
                  {skuAuto ? (
                    <span className="text-xs px-1.5 py-0.5 rounded font-medium"
                      style={{ background: "var(--brand-light)", color: "var(--brand)" }}>
                      Auto
                    </span>
                  ) : (
                    <button type="button"
                      onClick={() => { setSkuAuto(true); fetchSku(form.type, form.categoryId) }}
                      className="text-xs btn-ghost px-1.5 py-0.5 rounded"
                      style={{ color: "var(--text-muted)" }}>
                      Restaurar auto
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="relative">
              <input
                type="text"
                className="input pr-9 font-mono text-sm tracking-wider"
                placeholder="PRD-GEN-0001"
                value={form.sku}
                onChange={e => { setSkuAuto(false); setForm(f => ({ ...f, sku: e.target.value.toUpperCase() })) }}
              />
              {isNew && (
                <button type="button"
                  onClick={() => fetchSku(form.type, form.categoryId)}
                  disabled={skuLoading}
                  title="Regenerar SKU"
                  className="absolute right-2 top-1/2 -translate-y-1/2 btn-ghost w-6 h-6 rounded flex items-center justify-center"
                  style={{ color: "var(--text-muted)" }}>
                  <RefreshCw size={13} className={skuLoading ? "animate-spin" : ""} />
                </button>
              )}
            </div>
            <p className="text-xs mt-1" style={{ color: "var(--text-muted)" }}>
              {isNew ? "Generado automáticamente · puedes editarlo o regenerarlo" : "Edita con cuidado — identifica el producto de forma única"}
            </p>
          </div>

          {!isService && (
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Código de barras</label>
              <input
                type="text" className="input"
                value={form.barcode}
                onChange={e => setForm(f => ({ ...f, barcode: e.target.value }))}
                onKeyDown={e => { if (e.key === "Enter") e.preventDefault() }}
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Categoría</label>
            <select className="input" value={form.categoryId} onChange={e => setForm(f => ({ ...f, categoryId: e.target.value }))}>
              <option value="">Sin categoría</option>
              {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="flex gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn-outline btn-md flex-1">Cancelar</button>
            <button type="submit" className="btn-primary btn-md flex-1">Guardar</button>
          </div>
        </form>
      </div>
      {priceNumPad && (
        <NumPad
          mode="currency"
          initialValue={Number(form[priceNumPad]) || 0}
          label={priceNumPad === "price" ? "Precio" : "Costo"}
          onConfirm={(val) => { setForm(f => ({ ...f, [priceNumPad]: String(val) })); setPriceNumPad(null) }}
          onClose={() => setPriceNumPad(null)}
        />
      )}
    </div>
  )
}

// ── Modal entrada/salida ──────────────────────────────────
function MovementModal({ type, products, prefilledId, onClose, onSave }) {
  const isEntry = type === "ENTRY"
  const { touchMode } = useUiStore()
  const [form, setForm] = useState({ productId: prefilledId ? String(prefilledId) : "", quantity: 1, reason: "" })
  const [numPad, setNumPad] = useState(false)
  const selectedProduct = products.find(p => String(p.id) === String(form.productId))
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.6)" }} onClick={onClose}>
      <div className="card p-6 w-full max-w-sm animate-slide-up" onClick={e => e.stopPropagation()}>
        <h2 className="font-display font-bold text-lg mb-4" style={{ color: "var(--text-primary)" }}>{isEntry ? "📦 Entrada de stock" : "📤 Salida manual"}</h2>
        <form onSubmit={e => { e.preventDefault(); if (!form.productId) return; onSave({ ...form, productId: Number(form.productId), quantity: Number(form.quantity) }) }} className="space-y-3">
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Producto *</label>
            <select className="input" required value={form.productId} onChange={e => setForm(f => ({ ...f, productId: e.target.value }))}>
              <option value="">Seleccionar...</option>
              {products.filter(p => p.type !== "SERVICE").map(p => <option key={p.id} value={p.id}>{p.name} — stock: {p.stock}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Cantidad *</label>
            {touchMode ? (
              <button type="button"
                onClick={() => setNumPad(true)}
                className="input text-left font-mono font-bold flex items-center justify-between"
                style={{ color: "var(--brand)" }}>
                <span>{form.quantity}</span>
                <span className="text-xs font-normal" style={{ color: "var(--text-muted)" }}>Toca para editar</span>
              </button>
            ) : (
              <input
                type="text" inputMode="numeric" className="input font-mono" min={1} required
                value={form.quantity}
                onChange={e => {
                  const val = e.target.value.replace(/\D/g, "")
                  setForm(f => ({ ...f, quantity: val === "" ? "" : Math.max(1, Number(val)) }))
                }}
                onBlur={() => setForm(f => ({ ...f, quantity: Math.max(1, Number(f.quantity) || 1) }))}
                onClick={e => e.target.select()}
              />
            )}
          </div>
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Motivo</label>
            <input type="text" className="input" placeholder={isEntry ? "Compra a proveedor..." : "Producto dañado..."} value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
          </div>
          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose} className="btn-outline btn-md flex-1">Cancelar</button>
            <button type="submit" className="btn-md flex-1 text-white" style={{ background: isEntry ? "var(--brand)" : "var(--danger)" }}>{isEntry ? "Registrar entrada" : "Registrar salida"}</button>
          </div>
        </form>
      </div>
      {numPad && (
        <NumPad
          initialValue={Number(form.quantity) || 1}
          label={selectedProduct?.name || "Cantidad"}
          onConfirm={val => { setForm(f => ({ ...f, quantity: val })); setNumPad(false) }}
          onClose={() => setNumPad(false)}
        />
      )}
    </div>
  )
}

// ── Drawer detalle de producto ────────────────────────────
function ProductDrawer({ product, onClose, canEntry, canExit, canEdit, canDeactivate, onEntry, onExit, onEdit, onDelete }) {
  const { data, isLoading } = useQuery({
    queryKey: ["movements-product", product.id],
    queryFn: () => inventoryService.getMovements({ productId: product.id, limit: 50 }),
  })
  const movements = data?.movements || []
  const totalEntries = movements.filter(m => m.type === "ENTRY").reduce((s, m) => s + m.quantity, 0)
  const totalSales   = movements.filter(m => m.type === "SALE").reduce((s, m) => s + m.quantity, 0)
  const totalExits   = movements.filter(m => m.type === "EXIT").reduce((s, m) => s + m.quantity, 0)

  return (
    <div className="fixed inset-0 z-50 flex justify-end" style={{ background: "rgba(0,0,0,0.5)" }} onClick={onClose}>
      <div className="h-full w-full max-w-md flex flex-col animate-slide-in-right"
        style={{ background: "var(--bg-secondary)", borderLeft: "1px solid var(--border)" }}
        onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex items-start justify-between p-4 border-b" style={{ borderColor: "var(--border)" }}>
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-lg overflow-hidden shrink-0">
              <ProductImg imageUrl={product.imageUrl} name={product.name} size="sm" />
            </div>
            <div>
              <h2 className="font-display font-bold text-base" style={{ color: "var(--text-primary)" }}>{product.name}</h2>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>{product.category?.name || "Sin categoría"} · {product.barcode || "Sin código"}</p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {canEdit && (
              <button onClick={() => onEdit(product)} className="btn-ghost w-7 h-7 rounded flex items-center justify-center"><Edit2 size={13} /></button>
            )}
            {canDeactivate && (
              <button onClick={() => { confirm({ title: `¿Desactivar producto?`, message: `"${product.name}" quedará inactivo.`, confirmLabel: "Desactivar" }).then(ok => { if (ok) onDelete(product.id) }) }} className="btn-ghost w-7 h-7 rounded flex items-center justify-center" style={{ color: "var(--danger)" }}><Trash2 size={13} /></button>
            )}
            <button onClick={onClose} className="btn-ghost w-7 h-7 rounded flex items-center justify-center ml-1"><X size={15} /></button>
          </div>
        </div>

        {/* Stats */}
        <div className="p-4 border-b space-y-3" style={{ borderColor: "var(--border)" }}>
          {product.type === "SERVICE" ? (
            <div className="rounded-xl p-4 text-center" style={{ background: "var(--bg-tertiary)" }}>
              <Wrench size={28} className="mx-auto mb-2" style={{ color: "var(--text-muted)" }} />
              <p className="text-sm font-semibold" style={{ color: "var(--text-secondary)" }}>Servicio prestado</p>
              <p className="text-xs mt-1" style={{ color: "var(--text-muted)" }}>No gestiona stock</p>
            </div>
          ) : (
            <div className="col-span-2 rounded-xl p-4 text-center"
              style={{ background: product.stock <= product.minStock ? "var(--danger-light)" : "var(--brand-light)" }}>
              <p className="text-xs font-medium mb-1" style={{ color: product.stock <= product.minStock ? "var(--danger)" : "var(--brand)" }}>
                {product.stock <= product.minStock ? "⚠ Stock bajo" : "Stock actual"}
              </p>
              <p className="font-display font-bold text-5xl" style={{ color: product.stock <= product.minStock ? "var(--danger)" : "var(--brand)" }}>
                {product.stock}
              </p>
              <p className="text-xs mt-1" style={{ color: product.stock <= product.minStock ? "var(--danger)" : "var(--brand)" }}>mínimo: {product.minStock}</p>
            </div>
          )}
          <div className="grid grid-cols-3 gap-2">
            {[
              { label: "Precio", value: formatCOP(product.price), color: "var(--brand)" },
              { label: "Entradas", value: `+${totalEntries}`, color: "var(--brand)" },
              { label: "Vendidas", value: `-${totalSales}`, color: "var(--info)" },
            ].map(s => (
              <div key={s.label} className="rounded-lg p-2 text-center" style={{ background: "var(--bg-primary)" }}>
                <p className="text-xs mb-1" style={{ color: "var(--text-muted)" }}>{s.label}</p>
                <p className="font-mono font-bold text-sm" style={{ color: s.color }}>{s.value}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Acciones — ocultar para servicios */}
        {product.type !== "SERVICE" && (
          <div className="flex gap-2 px-4 py-3 border-b" style={{ borderColor: "var(--border)" }}>
            {canEntry && <button onClick={() => onEntry(product.id)} className="btn-primary btn-sm flex-1"><Plus size={13} /> Entrada</button>}
            {canExit  && <button onClick={() => onExit(product.id)}  className="btn-sm flex-1 text-white" style={{ background: "var(--danger)" }}><Minus size={13} /> Salida</button>}
          </div>
        )}

        {/* Historial */}
        <div className="px-4 py-2.5 border-b" style={{ borderColor: "var(--border)" }}>
          <p className="text-xs font-semibold" style={{ color: "var(--text-muted)" }}>Historial ({movements.length})</p>
        </div>
        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="flex items-center justify-center py-10"><Loader2 size={20} className="animate-spin" style={{ color: "var(--text-muted)" }} /></div>
          ) : movements.length === 0 ? (
            <div className="flex items-center justify-center py-10"><p className="text-sm" style={{ color: "var(--text-muted)" }}>Sin movimientos</p></div>
          ) : (
            <div className="divide-y" style={{ borderColor: "var(--border)" }}>
              {movements.map(m => (
                <div key={m.id} className="flex items-center justify-between px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <span className="badge text-xs shrink-0" style={{ background: TYPE[m.type]?.bg, color: TYPE[m.type]?.color }}>{TYPE[m.type]?.label}</span>
                    <div>
                      <p className="text-xs font-medium" style={{ color: "var(--text-primary)" }}>{m.user?.name}</p>
                      <p className="text-xs" style={{ color: "var(--text-muted)" }}>{m.reason || "—"} · {new Date(m.createdAt).toLocaleString()}</p>
                    </div>
                  </div>
                  <span className="font-mono font-bold text-sm shrink-0" style={{ color: m.type === "ENTRY" ? "var(--brand)" : "var(--danger)" }}>
                    {m.type === "ENTRY" ? "+" : "-"}{m.quantity}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── InventoryPage (fusión) ────────────────────────────────
const EMPTY_FILTERS = { categoryId: "", minPrice: "", maxPrice: "", lowStock: "", type: "", sortBy: "name_asc" }

function sortProducts(products, sortBy) {
  return [...products].sort((a, b) => {
    if (sortBy === "name_asc")   return a.name.localeCompare(b.name)
    if (sortBy === "name_desc")  return b.name.localeCompare(a.name)
    if (sortBy === "price_asc")  return Number(a.price) - Number(b.price)
    if (sortBy === "price_desc") return Number(b.price) - Number(a.price)
    if (sortBy === "stock_asc")  return a.stock - b.stock
    return 0
  })
}

export default function InventoryPage() {
  const [search, setSearch] = useState("")
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [showFilters, setShowFilters] = useState(false)
  const [modal, setModal] = useState(null)         // "ENTRY" | "EXIT" | "new" | product
  const [selectedProduct, setSelectedProduct] = useState(null)
  const [prefilledId, setPrefilledId] = useState(null)
  const [showInactive, setShowInactive] = useState(false)
  const [showSnapshot, setShowSnapshot] = useState(false)
  const { user } = useAuthStore()
  const qc = useQueryClient()
  const isAdmin  = user?.role === "ADMIN"
  const canEntry = isAdmin
  const canExit  = isAdmin
  const canEdit  = ["ADMIN", "JEFE"].includes(user?.role)

  const setFilter = useCallback((key, val) => setFilters(f => ({ ...f, [key]: val })), [])
  const activeFilterCount = [filters.categoryId, filters.minPrice, filters.maxPrice, filters.lowStock, filters.type].filter(Boolean).length

  const { data, isLoading } = useQuery({
    queryKey: ["products-inventory", search, filters],
    queryFn: () => productsService.getAll({
      limit: 200, search: search || undefined,
      categoryId: filters.categoryId || undefined,
      minPrice: filters.minPrice || undefined,
      maxPrice: filters.maxPrice || undefined,
      lowStock: filters.lowStock || undefined,
    }),
    enabled: !showInactive,
  })

  const { data: inactiveData, isLoading: loadingInactive } = useQuery({
    queryKey: ["products-inactive", search],
    queryFn: () => productsService.getAll({ limit: 200, active: "false", search: search || undefined }),
    enabled: showInactive && isAdmin,
  })

  const { data: categories = [] } = useQuery({ queryKey: ["categories"], queryFn: categoriesService.getAll })
  const rawProducts = data?.products || []
  const filteredByType = filters.type
    ? rawProducts.filter(p => p.type === filters.type)
    : rawProducts
  const products = sortProducts(filteredByType, filters.sortBy)

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["products-inventory"] })
    qc.invalidateQueries({ queryKey: ["products-all"] })
  }

  const createProduct = useMutation({
    mutationFn: async ({ data, image }) => {
      const p = await productsService.create(data)
      if (image instanceof File) await productsService.uploadImage(p.id, image)
      return p
    },
    onSuccess: () => { toast.success("Producto creado"); invalidate(); setModal(null) },
    onError: e => toast.error(e.response?.data?.error || "Error"),
  })

  const updateProduct = useMutation({
    mutationFn: ({ id, data }) => productsService.update(id, data),
    onSuccess: () => { toast.success("Producto actualizado"); invalidate(); setModal(null) },
    onError: e => toast.error(e.response?.data?.error || "Error"),
  })

  const deleteProduct = useMutation({
    mutationFn: productsService.delete,
    onSuccess: () => { toast.success("Producto desactivado"); invalidate(); setSelectedProduct(null) },
    onError: e => toast.error(e.response?.data?.error || "Error"),
  })

  const reactivateProduct = useMutation({
    mutationFn: (id) => productsService.update(id, { active: true }),
    onSuccess: () => {
      toast.success("Producto reactivado")
      invalidate()
      qc.invalidateQueries({ queryKey: ["products-inactive"] })
    },
    onError: e => toast.error(e.response?.data?.error || "Error"),
  })

  const entry = useMutation({
    mutationFn: inventoryService.entry,
    onSuccess: () => {
      toast.success("Entrada registrada")
      invalidate()
      qc.invalidateQueries({ queryKey: ["movements-product"] })
      setModal(null); setPrefilledId(null)
    },
    onError: e => toast.error(e.response?.data?.error || "Error"),
  })

  const exit = useMutation({
    mutationFn: inventoryService.exit,
    onSuccess: () => {
      toast.success("Salida registrada")
      invalidate()
      qc.invalidateQueries({ queryKey: ["movements-product"] })
      setModal(null); setPrefilledId(null)
    },
    onError: e => toast.error(e.response?.data?.error || "Error"),
  })

  const handleEntry = (id = null) => { setPrefilledId(id); setModal("ENTRY"); setSelectedProduct(null) }
  const handleExit  = (id = null) => { setPrefilledId(id); setModal("EXIT");  setSelectedProduct(null) }
  const handleEdit  = (p) => { setSelectedProduct(null); setModal(p) }

  const inactiveProducts = inactiveData?.products || []

  return (
    <div className="p-4 md:p-6 space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-display font-bold text-xl" style={{ color: "var(--text-primary)" }}>Inventario</h1>
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            {showInactive
              ? (loadingInactive ? "Cargando..." : `${inactiveProducts.length} productos desactivados`)
              : (isLoading ? "Cargando..." : `${products.length} productos`)}
          </p>
        </div>
        <div className="flex gap-2 flex-wrap items-center">
          {isAdmin && (
            <button
              onClick={() => setShowSnapshot(true)}
              className="btn-md flex items-center gap-1.5"
              style={{ background: "var(--bg-secondary)", color: "var(--text-secondary)", border: "1px solid var(--border)" }}>
              <CalendarSearch size={14} />
              Corte
            </button>
          )}
          {isAdmin && (
            <button
              onClick={() => { setShowInactive(v => !v); setSearch(""); setShowFilters(false) }}
              className="btn-md flex items-center gap-1.5"
              style={{
                background: showInactive ? "var(--warning-light, #fff7ed)" : "var(--bg-secondary)",
                color: showInactive ? "var(--warning, #b45309)" : "var(--text-secondary)",
                border: `1px solid ${showInactive ? "var(--warning, #f59e0b)" : "var(--border)"}`,
              }}>
              <EyeOff size={14} />
              {showInactive ? "Ver activos" : "Desactivados"}
            </button>
          )}
          {!showInactive && canEdit && (
            <button onClick={() => setModal("new")} className="btn-primary btn-md">
              <Plus size={15} /> Nuevo producto
            </button>
          )}
          {!showInactive && canEntry && (
            <button onClick={() => handleEntry()} className="btn-md" style={{ background: "var(--brand-light)", color: "var(--brand)", border: "1px solid var(--brand)" }}>
              <Plus size={15} /> Entrada
            </button>
          )}
          {!showInactive && canExit && (
            <button onClick={() => handleExit()} className="btn-md text-white" style={{ background: "var(--danger)" }}>
              <Minus size={15} /> Salida
            </button>
          )}
        </div>
      </div>

      {/* ── Vista productos desactivados (solo ADMIN) ── */}
      {showInactive && isAdmin && (
        <>
          {/* Barra de búsqueda */}
          <div className="relative max-w-sm">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-muted)" }} />
            <input className="input pl-9 pr-8" placeholder="Buscar productos desactivados..."
              value={search} onChange={e => setSearch(e.target.value)} />
            {search && <button onClick={() => setSearch("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 btn-ghost w-5 h-5 rounded flex items-center justify-center"><X size={12} /></button>}
          </div>

          {loadingInactive ? (
            <div className="flex items-center justify-center py-20"><Loader2 size={24} className="animate-spin" style={{ color: "var(--text-muted)" }} /></div>
          ) : inactiveProducts.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3">
              <EyeOff size={32} style={{ color: "var(--text-muted)" }} />
              <p style={{ color: "var(--text-muted)" }}>{search ? "No hay resultados" : "No hay productos desactivados"}</p>
            </div>
          ) : (
            <div className="card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-xs font-medium" style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}>
                      <th className="text-left px-4 py-3">Producto</th>
                      <th className="text-left px-4 py-3">Tipo</th>
                      <th className="text-left px-4 py-3">Categoría</th>
                      <th className="text-right px-4 py-3">Precio</th>
                      <th className="px-4 py-3"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {inactiveProducts.map((p, i) => (
                      <tr key={p.id} className="border-b"
                        style={{ borderColor: "var(--border)", background: i % 2 === 0 ? "transparent" : "var(--bg-primary)", opacity: 0.75 }}>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2.5">
                            <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 opacity-50">
                              <ProductImg imageUrl={p.imageUrl} name={p.name} size="sm" />
                            </div>
                            <div>
                              <p className="font-medium line-through" style={{ color: "var(--text-muted)" }}>{p.name}</p>
                              {p.sku && <p className="text-xs" style={{ color: "var(--text-muted)" }}>{p.sku}</p>}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="badge text-xs flex items-center gap-1 w-fit"
                            style={{ background: "var(--bg-tertiary)", color: "var(--text-muted)" }}>
                            {p.type === "SERVICE" ? <Wrench size={10} /> : <Package size={10} />}
                            {p.type === "SERVICE" ? "Servicio" : "Físico"}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-xs" style={{ color: "var(--text-muted)" }}>{p.category?.name || "—"}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs" style={{ color: "var(--text-muted)" }}>{formatCOP(p.price)}</td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            onClick={() => confirm({
                              title: "¿Reactivar producto?",
                              message: `"${p.name}" volverá a estar disponible en el sistema.`,
                              confirmLabel: "Reactivar",
                            }).then(ok => { if (ok) reactivateProduct.mutate(p.id) })}
                            disabled={reactivateProduct.isPending}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ml-auto"
                            style={{ background: "var(--brand-light)", color: "var(--brand)", border: "1px solid var(--brand)" }}>
                            <RotateCcw size={12} />
                            Reactivar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Búsqueda + Filtros (solo vista activos) */}
      {!showInactive && <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-48 max-w-sm">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-muted)" }} />
          <input className="input pl-9 pr-8" placeholder="Buscar por nombre, SKU o código de barras..."
            value={search} onChange={e => setSearch(e.target.value)} />
          {search && <button onClick={() => setSearch("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 btn-ghost w-5 h-5 rounded flex items-center justify-center"><X size={12} /></button>}
        </div>

        <button onClick={() => setShowFilters(f => !f)}
          className="btn-outline btn-md flex items-center gap-2"
          style={{ borderColor: activeFilterCount > 0 ? "var(--brand)" : "var(--border)", color: activeFilterCount > 0 ? "var(--brand)" : "var(--text-secondary)" }}>
          <SlidersHorizontal size={15} />
          Filtros
          {activeFilterCount > 0 && <span className="w-4 h-4 rounded-full text-white flex items-center justify-center" style={{ background: "var(--brand)", fontSize: "10px" }}>{activeFilterCount}</span>}
          {showFilters ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>}

      {/* Panel de filtros */}
      {!showInactive && showFilters && (
        <div className="card p-4 grid grid-cols-2 md:grid-cols-4 gap-3 animate-slide-up">
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Categoría</label>
            <select className="input text-sm" value={filters.categoryId} onChange={e => setFilter("categoryId", e.target.value)}>
              <option value="">Todas</option>
              {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Precio mín.</label>
            <input type="number" className="input text-sm" placeholder="0" min={0} value={filters.minPrice} onChange={e => setFilter("minPrice", e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Precio máx.</label>
            <input type="number" className="input text-sm" placeholder="∞" min={0} value={filters.maxPrice} onChange={e => setFilter("maxPrice", e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>Ordenar</label>
            <select className="input text-sm" value={filters.sortBy} onChange={e => setFilter("sortBy", e.target.value)}>
              <option value="name_asc">Nombre A→Z</option>
              <option value="name_desc">Nombre Z→A</option>
              <option value="price_asc">Precio ↑</option>
              <option value="price_desc">Precio ↓</option>
              <option value="stock_asc">Stock ↑</option>
            </select>
          </div>
          <div className="col-span-2 md:col-span-4 flex items-center gap-5 flex-wrap pt-1">
            <Checkbox
              checked={filters.lowStock === "true"}
              onChange={e => setFilter("lowStock", e.target.checked ? "true" : "")}
              label="Solo stock bajo"
            />
            <Checkbox
              checked={filters.type === "PHYSICAL"}
              onChange={e => setFilter("type", e.target.checked ? "PHYSICAL" : "")}
              label="Solo productos físicos"
            />
            <Checkbox
              checked={filters.type === "SERVICE"}
              onChange={e => setFilter("type", e.target.checked ? "SERVICE" : "")}
              label="Solo servicios"
            />
            {activeFilterCount > 0 && (
              <button onClick={() => setFilters(EMPTY_FILTERS)} className="text-xs btn-ghost px-2 py-1 rounded ml-auto" style={{ color: "var(--danger)" }}>
                Limpiar filtros
              </button>
            )}
          </div>
        </div>
      )}

      {/* Tabla activos */}
      {!showInactive && (isLoading ? (
        <div className="flex items-center justify-center py-20"><Loader2 size={24} className="animate-spin" style={{ color: "var(--text-muted)" }} /></div>
      ) : products.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 gap-3">
          <Package size={32} style={{ color: "var(--text-muted)" }} />
          <p style={{ color: "var(--text-muted)" }}>No hay productos</p>
          {(search || activeFilterCount > 0) && <button onClick={() => { setSearch(""); setFilters(EMPTY_FILTERS) }} className="btn-outline btn-sm">Limpiar búsqueda</button>}
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs font-medium" style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}>
                  <th className="text-left px-4 py-3">Producto</th>
                  <th className="text-center px-4 py-3">Stock</th>
                  <th className="text-center px-4 py-3">Mínimo</th>
                  <th className="text-right px-4 py-3">Precio</th>
                  <th className="text-right px-4 py-3">Costo</th>
                  <th className="text-left px-4 py-3">Categoría</th>
                  <th className="px-4 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {products.map((p, i) => {
                  const isService = p.type === "SERVICE"
                  const low = !isService && p.stock <= p.minStock
                  return (
                    <tr key={p.id} onClick={() => setSelectedProduct(p)}
                      className="border-b transition-colors cursor-pointer hover:opacity-80"
                      style={{ borderColor: "var(--border)", background: i % 2 === 0 ? "transparent" : "var(--bg-primary)" }}>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0"><ProductImg imageUrl={p.imageUrl} name={p.name} size="sm" /></div>
                          <span className="font-medium" style={{ color: "var(--text-primary)" }}>{p.name}</span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        {isService ? (
                          <span className="badge text-xs flex items-center gap-1 justify-center"
                            style={{ background: "var(--bg-tertiary)", color: "var(--text-muted)" }}>
                            <Wrench size={10} /> Servicio
                          </span>
                        ) : (
                          <span className="badge font-mono font-bold px-3 py-1"
                            style={{ background: low ? "var(--danger-light)" : "var(--brand-light)", color: low ? "var(--danger)" : "var(--brand)" }}>
                            {low && <AlertTriangle size={11} className="inline mr-1" />}{p.stock}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                        {isService ? "—" : p.minStock}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold" style={{ color: "var(--brand)" }}>{formatCOP(p.price)}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs" style={{ color: "var(--text-muted)" }}>{p.cost ? formatCOP(p.cost) : "—"}</td>
                      <td className="px-4 py-2.5 text-xs" style={{ color: "var(--text-muted)" }}>{p.category?.name || "—"}</td>
                      <td className="px-4 py-2.5"><ChevronRight size={15} style={{ color: "var(--text-muted)" }} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {/* Drawer de detalle */}
      {selectedProduct && (
        <ProductDrawer
          product={selectedProduct} canEntry={canEntry} canExit={canExit} canEdit={canEdit} canDeactivate={isAdmin}
          onClose={() => setSelectedProduct(null)}
          onEntry={handleEntry} onExit={handleExit}
          onEdit={handleEdit}
          onDelete={(id) => deleteProduct.mutate(id)}
        />
      )}

      {/* Modales */}
      {(modal === "new" || (modal && typeof modal === "object")) && (
        <ProductModal
          product={modal === "new" ? null : modal}
          categories={categories}
          onClose={() => setModal(null)}
          onSave={(data, img) => modal === "new" ? createProduct.mutate({ data, image: img }) : updateProduct.mutate({ id: modal.id, data })}
        />
      )}
      {(modal === "ENTRY" || modal === "EXIT") && (
        <MovementModal
          type={modal}
          products={prefilledId ? products.filter(p => p.id === prefilledId) : products}
          prefilledId={prefilledId}
          onClose={() => { setModal(null); setPrefilledId(null) }}
          onSave={d => modal === "ENTRY" ? entry.mutate(d) : exit.mutate(d)}
        />
      )}
      {showSnapshot && <SnapshotModal onClose={() => setShowSnapshot(false)} />}
    </div>
  )
}

function SnapshotModal({ onClose }) {
  const today = new Date().toISOString().slice(0, 10)
  const [date, setDate] = useState(today)
  const [submitted, setSubmitted] = useState(null)

  const { data, isFetching } = useQuery({
    queryKey: ["inventory-snapshot", submitted],
    queryFn: () => inventoryService.getSnapshot(submitted),
    enabled: !!submitted,
    staleTime: 0,
  })

  const total = data?.reduce((s, p) => s + p.stockAtCutoff, 0) ?? 0
  const totalValor = data?.reduce((s, p) => s + p.stockAtCutoff * p.costAtCutoff, 0) ?? 0

  const exportExcel = () => {
    const rows = data.map(p => ({
      Producto: p.name,
      Categoría: p.category ?? "",
      SKU: p.sku ?? "",
      [`Stock al ${submitted}`]: p.stockAtCutoff,
      [`Costo al ${submitted}`]: p.costAtCutoff,
      [`Valor al ${submitted}`]: p.stockAtCutoff * p.costAtCutoff,
      "Stock actual": p.stockNow,
      "Costo actual": p.costNow,
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, "Corte")
    XLSX.writeFile(wb, `corte-inventario-${submitted}.xlsx`)
  }

  const exportPdf = () => {
    const doc = new jsPDF({ orientation: "landscape" })
    doc.setFontSize(14)
    doc.text(`Corte de inventario — ${submitted}`, 14, 15)
    doc.setFontSize(9)
    doc.text(`${data.length} productos · ${total} unidades totales`, 14, 22)
    autoTable(doc, {
      startY: 27,
      head: [["Producto", "Categoría", "SKU", `Stock al ${submitted}`, `Costo al ${submitted}`, `Valor al ${submitted}`, "Stock actual"]],
      body: data.map(p => [
        p.name, p.category ?? "—", p.sku ?? "—",
        p.stockAtCutoff,
        formatCOP(p.costAtCutoff),
        formatCOP(p.stockAtCutoff * p.costAtCutoff),
        p.stockNow,
      ]),
      styles: { fontSize: 7.5 },
      headStyles: { fillColor: [59, 130, 246] },
      columnStyles: { 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" } },
    })
    doc.save(`corte-inventario-${submitted}.pdf`)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.6)" }} onClick={onClose}>
      <div className="card p-6 w-full max-w-2xl animate-slide-up flex flex-col max-h-[90vh]"
        onClick={e => e.stopPropagation()}>

        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="font-display font-bold text-lg" style={{ color: "var(--text-primary)" }}>
              Corte de inventario
            </h2>
            {submitted && !isFetching && data && (
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                {data.length} productos · {total} uds · valor total {formatCOP(totalValor)}
              </p>
            )}
          </div>
          <button onClick={onClose} className="btn-ghost w-7 h-7 rounded flex items-center justify-center">
            <X size={15} />
          </button>
        </div>

        <div className="flex gap-2 mb-4">
          <DateField
            wrapperClassName="flex-1" value={date} max={today}
            onChange={e => setDate(e.target.value)}
            className="input"
            style={{ background: "var(--bg-primary)", borderColor: "var(--border)", color: "var(--text-primary)" }}
          />
          <button
            onClick={() => setSubmitted(date)}
            disabled={isFetching}
            className="btn-primary btn-md flex items-center gap-2">
            {isFetching ? <Loader2 size={14} className="animate-spin" /> : <CalendarSearch size={14} />}
            Consultar
          </button>
        </div>

        {data && !isFetching && (
          <>
            <div className="flex gap-2 mb-3">
              <button onClick={exportExcel}
                className="btn-md flex items-center gap-1.5 text-xs"
                style={{ background: "#16a34a", color: "#fff", border: "none" }}>
                <TrendingUp size={13} /> Excel
              </button>
              <button onClick={exportPdf}
                className="btn-md flex items-center gap-1.5 text-xs"
                style={{ background: "#dc2626", color: "#fff", border: "none" }}>
                <Package size={13} /> PDF
              </button>
            </div>

            <div className="overflow-y-auto flex-1">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs font-medium sticky top-0"
                    style={{ borderColor: "var(--border)", color: "var(--text-muted)", background: "var(--bg-secondary)" }}>
                    <th className="text-left px-3 py-2">Producto</th>
                    <th className="text-left px-3 py-2">Categoría</th>
                    <th className="text-right px-3 py-2">Stock al {submitted}</th>
                    <th className="text-right px-3 py-2">Costo al {submitted}</th>
                    <th className="text-right px-3 py-2">Valor</th>
                    <th className="text-right px-3 py-2">Stock actual</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((p, i) => (
                    <tr key={p.id} className="border-b"
                      style={{ borderColor: "var(--border)", background: i % 2 === 0 ? "transparent" : "var(--bg-primary)" }}>
                      <td className="px-3 py-2 font-medium" style={{ color: "var(--text-primary)" }}>{p.name}</td>
                      <td className="px-3 py-2 text-xs" style={{ color: "var(--text-muted)" }}>{p.category ?? "—"}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold" style={{ color: "var(--brand)" }}>
                        {p.stockAtCutoff}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs" style={{ color: "var(--text-secondary)" }}>
                        {formatCOP(p.costAtCutoff)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                        {formatCOP(p.stockAtCutoff * p.costAtCutoff)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                        {p.stockNow}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {!data && !isFetching && (
          <div className="flex-1 flex items-center justify-center py-10">
            <p className="text-sm" style={{ color: "var(--text-muted)" }}>
              Selecciona una fecha y pulsa Consultar
            </p>
          </div>
        )}
      </div>
    </div>
  )
}