/** Outside order: a phone / walk-in order the restaurant types in itself. Cash on delivery, or prepaid by UPI QR. */
import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { ArrowLeft, Banknote, CheckCircle2, ChevronDown, Loader2, MapPin, Minus, Plus, QrCode, Search, XCircle } from "lucide-react"
import { toast } from "sonner"
import { restaurantAPI } from "@food/api"
import { cn } from "@food/utils/utils"
import DeliveryLocationMap from "@food/components/restaurant/DeliveryLocationMap"

const ORDERS_PATH = "/food/restaurant"
const COMBOS = "Combos"
const EMPTY_MENU = { items: [], combos: [] }

const errorText = (e, fallback) => e?.response?.data?.message || e?.message || fallback

const lineFor = (row, variant = null) => ({
  key: `${row.id}:${variant?.id || ""}`,
  itemId: row.id,
  isCombo: row.isCombo === true,
  name: row.name,
  variantId: variant?.id,
  variantName: variant?.name || "",
  codPrice: (variant || row).codPrice,
  prepaidPrice: (variant || row).prepaidPrice,
})

const inputClass =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none"
const primaryButton =
  "flex h-12 items-center justify-center gap-2 rounded-xl bg-[var(--rt-primary)] px-6 text-sm font-bold text-white hover:bg-[var(--rt-primary-strong)] disabled:cursor-not-allowed disabled:opacity-60"

export default function OutsideOrder() {
  const navigate = useNavigate()
  const [phone, setPhone] = useState("")
  const [name, setName] = useState("")
  const [recentAddresses, setRecentAddresses] = useState([])
  const [spot, setSpot] = useState(null) // { lat, lng, city, state, zipCode }
  const [street, setStreet] = useState("")
  const [details, setDetails] = useState("")
  const [center, setCenter] = useState(null)
  const [menu, setMenu] = useState(EMPTY_MENU)
  const [menuState, setMenuState] = useState("loading") // loading | ready | error
  const [cart, setCart] = useState([])
  const [note, setNote] = useState("")
  const [paymentMethod, setPaymentMethod] = useState("cash") // cash | qr
  const [pricing, setPricing] = useState(null)
  const [pricingError, setPricingError] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [qr, setQr] = useState(null) // { orderId, imageUrl, amount }

  const leave = () => navigate(ORDERS_PATH)

  const loadMenu = useCallback(async () => {
    setMenuState("loading")
    try {
      const res = await restaurantAPI.getOutsideOrderMenu()
      const data = res?.data?.data || {}
      setMenu({ items: data.items || [], combos: data.combos || [] })
      setMenuState("ready")
    } catch {
      setMenuState("error")
    }
  }, [])

  useEffect(() => {
    loadMenu()
    restaurantAPI
      .getCurrentRestaurant()
      .then((res) => {
        const l = (res?.data?.data?.restaurant || res?.data?.restaurant)?.location
        const lat = Number(l?.latitude ?? l?.coordinates?.[1])
        const lng = Number(l?.longitude ?? l?.coordinates?.[0])
        if (lat && lng) setCenter({ lat, lng })
      })
      .catch(() => {})
  }, [loadMenu])

  // Known customer of this restaurant: prefill the name and offer earlier addresses
  useEffect(() => {
    setRecentAddresses([])
    if (phone.length !== 10) return undefined
    let stale = false
    restaurantAPI
      .lookupOutsideOrderCustomer(phone)
      .then((res) => {
        const customer = res?.data?.data?.customer
        if (stale || !customer) return
        setName((current) => current || customer.name || "")
        setRecentAddresses(customer.recentAddresses || [])
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [phone])

  const applyRecentAddress = (a) => {
    const [lng, lat] = a.location.coordinates
    setSpot({ lat, lng, city: a.city, state: a.state, zipCode: a.zipCode })
    setStreet(a.street || "")
    setDetails(a.additionalDetails || "")
  }

  const handlePick = ({ address, ...picked }) => {
    setSpot(picked)
    if (address) setStreet(address)
  }

  const priceOf = (entry) => (paymentMethod === "qr" ? entry.prepaidPrice : entry.codPrice)

  const changeQty = (line, delta) =>
    setCart((prev) => {
      if (!prev.some((l) => l.key === line.key)) return delta > 0 ? [...prev, { ...line, quantity: delta }] : prev
      return prev
        .map((l) => (l.key === line.key ? { ...l, quantity: l.quantity + delta } : l))
        .filter((l) => l.quantity > 0)
    })

  const items = useMemo(
    () =>
      cart.map((l) => ({
        itemId: l.itemId,
        quantity: l.quantity,
        ...(l.variantId ? { variantId: l.variantId } : {}),
        ...(l.isCombo ? { isCombo: true } : {}),
      })),
    [cart],
  )
  const lat = spot?.lat
  const lng = spot?.lng
  const location = useMemo(
    () => (lat == null || lng == null ? null : { type: "Point", coordinates: [lng, lat] }),
    [lat, lng],
  )

  // Bill always comes from the server
  useEffect(() => {
    setPricing(null)
    setPricingError("")
    if (!location || !items.length) return undefined
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const res = await restaurantAPI.calculateOutsideOrder({ items, paymentMethod, address: { location } })
        if (!stale) setPricing(res?.data?.data || null)
      } catch (e) {
        if (!stale) setPricingError(errorText(e, "Could not calculate the bill"))
      }
    }, 350)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [items, location, paymentMethod])

  const submit = async () => {
    if (!/^[6-9]\d{9}$/.test(phone)) return toast.error("Please enter a valid 10-digit mobile number")
    if (!name.trim()) return toast.error("Please enter the customer name")
    if (!location) return toast.error("Please pick the delivery location on the map")
    if (!street.trim()) return toast.error("Please enter the address")
    if (!items.length) return toast.error("Please add at least one item")
    if (!pricing) return toast.error(pricingError || "Please wait for the bill")
    try {
      setSubmitting(true)
      const res = await restaurantAPI.createOutsideOrder({
        customerName: name.trim(),
        customerPhone: phone,
        items,
        paymentMethod,
        note: note.trim(),
        address: {
          street: street.trim(),
          additionalDetails: details.trim(),
          city: spot.city,
          state: spot.state,
          zipCode: spot.zipCode,
          location,
        },
      })
      const { order, qr: created } = res?.data?.data || {}
      if (created) {
        setQr({ orderId: order._id, imageUrl: created.imageUrl, amount: created.amount })
      } else {
        toast.success("Order added (Cash on delivery)")
        leave()
      }
    } catch (e) {
      toast.error(errorText(e, "Failed to add the order"))
    } finally {
      setSubmitting(false)
    }
    return undefined
  }

  if (qr) {
    return <QrPayment qr={qr} phone={phone} name={name.trim()} onBackToForm={() => setQr(null)} onLeave={leave} />
  }

  return (
    <div className="restaurant-page min-h-full">
      <div className="mx-auto max-w-[1200px] px-4 py-4 md:px-6 md:py-6">
        <PageTitle title="Add outside order" subtitle="Phone or walk-in order for delivery" onBack={leave} />

        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <Card title="Customer">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field id="oo-phone" label="Mobile number" required type="tel" inputMode="numeric" value={phone} onChange={(v) => setPhone(v.replace(/\D/g, "").slice(0, 10))} placeholder="10-digit number" />
                <Field id="oo-name" label="Name" required value={name} onChange={setName} maxLength={100} placeholder="Customer name" />
              </div>
            </Card>

            <Card title="Delivery address">
              {recentAddresses.map((a, i) => (
                <button key={i} type="button" onClick={() => applyRecentAddress(a)} className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 text-left text-sm text-gray-700 hover:border-[var(--rt-primary)]">
                  <MapPin className="h-4 w-4 shrink-0 text-[var(--rt-primary)]" />
                  <span className="truncate">{[a.additionalDetails, a.street].filter(Boolean).join(", ")}</span>
                </button>
              ))}
              <DeliveryLocationMap center={center} value={spot} onPick={handlePick} />
              <Field id="oo-street" label="Address" required value={street} onChange={setStreet} placeholder="Filled in from the map" />
              <Field id="oo-details" label="House no. / directions" value={details} onChange={setDetails} placeholder="e.g. House 14, opposite temple" />
            </Card>
          </div>

          <div className="min-w-0 space-y-4">
            <Card title="Dishes and combos">
              {menuState === "loading" && (
                <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-[var(--rt-primary)]" /></div>
              )}
              {menuState === "error" && (
                <button type="button" onClick={loadMenu} className="h-11 w-full rounded-xl border border-[var(--rt-primary)] text-sm font-bold text-[var(--rt-primary)]">
                  Could not load menu. Click to retry
                </button>
              )}
              {menuState === "ready" && <MenuPicker menu={menu} cart={cart} onChange={changeQty} priceOf={priceOf} />}
            </Card>

            <Card title="Order">
              {cart.length === 0 && <p className="text-sm text-gray-500">No items added yet.</p>}
              {cart.map((l) => (
                <div key={l.key} className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-gray-900">{l.name}{l.variantName ? ` (${l.variantName})` : ""}</p>
                    <p className="text-xs text-gray-500">₹{priceOf(l)} x {l.quantity} = ₹{priceOf(l) * l.quantity}</p>
                  </div>
                  <Stepper quantity={l.quantity} onChange={(d) => changeQty(l, d)} label={l.name} />
                </div>
              ))}
              <Field id="oo-note" label="Note" value={note} onChange={setNote} placeholder="Optional" />
            </Card>

            <Card title="Payment">
              <div role="radiogroup" aria-label="Payment mode" className="grid grid-cols-2 gap-3">
                <PayOption active={paymentMethod === "cash"} Icon={Banknote} label="Cash on delivery" onClick={() => setPaymentMethod("cash")} />
                <PayOption active={paymentMethod === "qr"} Icon={QrCode} label="Prepaid QR" onClick={() => setPaymentMethod("qr")} />
              </div>
              {pricingError ? (
                <p className="text-sm font-medium text-red-600">{pricingError}</p>
              ) : pricing ? (
                <div className="space-y-1 text-sm">
                  {[
                    ["Items", pricing.subtotal],
                    ["Delivery", pricing.deliveryFee],
                    ["Packaging", pricing.packagingFee],
                    ["Platform fee", pricing.platformFee],
                    ["Taxes", pricing.tax],
                  ].map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-3">
                      <span className="text-gray-600">{label}</span>
                      <span className="font-semibold text-gray-900">₹{value || 0}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-gray-500">{items.length && location ? "Calculating bill..." : "Add a location and items to see the bill."}</p>
              )}
            </Card>
          </div>
        </div>
      </div>

      <div className="sticky bottom-0 z-20 border-t border-gray-200 bg-white pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto flex max-w-[1200px] items-center gap-4 px-4 py-3 md:px-6">
          <div className="min-w-[72px]">
            <p className="text-xs text-gray-500">Total</p>
            <p className="text-lg font-bold text-gray-900">{pricing ? `₹${pricing.total}` : "-"}</p>
          </div>
          <button type="button" onClick={submit} disabled={submitting} className={cn(primaryButton, "flex-1 sm:ml-auto sm:flex-none sm:min-w-[240px]")}>
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {paymentMethod === "qr" ? "Show payment QR" : "Add order"}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Dish and combo list. A dish with variants opens its variant list from the Add button. */
function MenuPicker({ menu, cart, onChange, priceOf }) {
  const [search, setSearch] = useState("")
  const [category, setCategory] = useState("All")
  const [expanded, setExpanded] = useState(null)

  const categories = useMemo(
    () => ["All", ...(menu.combos.length ? [COMBOS] : []), ...new Set(menu.items.map((i) => i.category))],
    [menu],
  )
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const combos = menu.combos.map((c) => ({ ...c, isCombo: true, category: COMBOS, variants: [] }))
    return [...combos, ...menu.items].filter(
      (r) => (category === "All" || r.category === category) && (!q || r.name.toLowerCase().includes(q)),
    )
  }, [menu, search, category])
  const qtyOf = (key) => cart.find((l) => l.key === key)?.quantity || 0

  return (
    <>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        <input type="text" aria-label="Search dish or combo" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search dish or combo..." className="w-full rounded-lg border border-gray-300 bg-white py-2.5 pl-9 pr-3 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none" />
      </div>
      {categories.length > 2 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {categories.map((c) => (
            <button key={c} type="button" onClick={() => setCategory(c)} className={cn("shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold", category === c ? "border-[var(--rt-primary)] bg-[var(--rt-primary)] text-white" : "border-gray-200 bg-white text-gray-700")}>
              {c}
            </button>
          ))}
        </div>
      )}
      <div className="max-h-[380px] divide-y divide-gray-100 overflow-y-auto border-t border-gray-100 pr-1">
        {rows.length === 0 && <p className="py-8 text-center text-sm text-gray-500">No available dishes found</p>}
        {rows.map((row) => {
          const hasVariants = row.variants.length > 0
          const isOpen = expanded === row.id
          const added = row.variants.reduce((s, v) => s + qtyOf(`${row.id}:${v.id}`), 0)
          const line = lineFor(row)
          return (
            <div key={`${row.isCombo ? "c" : "d"}${row.id}`} className="py-3">
              <div className="flex items-center gap-3">
                <span title={row.isVeg ? "Veg" : "Non-veg"} className={cn("flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border", row.isVeg ? "border-green-600" : "border-red-600")}>
                  <span className={cn("h-1.5 w-1.5 rounded-full", row.isVeg ? "bg-green-600" : "bg-red-600")} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold text-gray-900">{row.name}</p>
                  {row.isCombo && (
                    <p className="break-words text-xs text-gray-500">
                      Combo: {row.items.map((i) => `${i.quantity} x ${i.name}${i.variantName ? ` (${i.variantName})` : ""}`).join(", ")}
                    </p>
                  )}
                  <p className="text-xs font-bold text-gray-700">
                    {hasVariants ? `From ₹${Math.min(...row.variants.map(priceOf))}` : `₹${priceOf(row)}`}
                    {row.isCombo && row.originalPrice > priceOf(row) && (
                      <span className="ml-1.5 font-normal text-gray-400 line-through">₹{row.originalPrice}</span>
                    )}
                  </p>
                </div>
                {hasVariants ? (
                  <button type="button" aria-expanded={isOpen} aria-label={`Choose variant of ${row.name}`} onClick={() => setExpanded(isOpen ? null : row.id)} className={cn("flex h-9 min-w-[84px] shrink-0 items-center justify-center gap-1 rounded-lg border border-[var(--rt-primary)] px-3 text-xs font-bold", added > 0 ? "bg-[var(--rt-primary)] text-white" : "bg-white text-[var(--rt-primary)]")}>
                    {added > 0 ? `${added} added` : "+ Add"}
                    <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", isOpen && "rotate-180")} />
                  </button>
                ) : (
                  <Stepper quantity={qtyOf(line.key)} onChange={(d) => onChange(line, d)} label={row.name} />
                )}
              </div>
              {hasVariants && isOpen && (
                <div className="ml-6 mt-2 divide-y divide-[var(--rt-border)] rounded-xl bg-[var(--rt-primary-soft)] px-3">
                  {row.variants.map((v) => {
                    const variantLine = lineFor(row, v)
                    return (
                      <div key={v.id} className="flex items-center justify-between gap-3 py-2">
                        <p className="min-w-0 break-words text-sm text-gray-800">{v.name} <span className="font-bold">₹{priceOf(v)}</span></p>
                        <Stepper quantity={qtyOf(variantLine.key)} onChange={(d) => onChange(variantLine, d)} label={`${row.name} ${v.name}`} />
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

/** Shows the QR and waits for the payment. The order reaches the kitchen only after it is paid. */
function QrPayment({ qr, phone, name, onBackToForm, onLeave }) {
  const [status, setStatus] = useState("pending") // pending | paid | cancelled | expired
  const [cancelling, setCancelling] = useState(false)
  const pending = status === "pending"

  useEffect(() => {
    if (!pending) return undefined
    let stopped = false
    let timer
    const poll = async () => {
      try {
        const res = await restaurantAPI.getOutsideOrderPayment(qr.orderId)
        const next = res?.data?.data?.status
        if (!stopped && next) setStatus(next)
      } catch {
        // keep polling: a dropped request must not hide a payment
      }
      if (!stopped) timer = setTimeout(poll, 4000)
    }
    timer = setTimeout(poll, 4000)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [pending, qr.orderId])

  const cancel = async () => {
    try {
      setCancelling(true)
      const res = await restaurantAPI.cancelOutsideOrderPayment(qr.orderId)
      if (res?.data?.data?.status === "paid") {
        setStatus("paid")
      } else {
        toast.info("QR payment cancelled")
        onBackToForm()
      }
    } catch (e) {
      toast.error(errorText(e, "Could not cancel the payment"))
      setCancelling(false)
    }
  }

  const shareText = `Hello ${name}, please pay ₹${qr.amount} for your order. Open this QR and scan it with any UPI app: ${qr.imageUrl}`

  return (
    <div className="restaurant-page min-h-full px-4 py-4 md:px-6 md:py-6">
      <div className="mx-auto max-w-lg">
        <PageTitle title="Payment QR" onBack={onLeave} />
        <div className="flex flex-col items-center gap-4 rounded-2xl bg-white p-5 text-center sm:p-8">
          {status === "paid" ? (
            <>
              <CheckCircle2 className="h-16 w-16 text-green-600" />
              <h2 className="text-2xl font-bold text-gray-900">₹{qr.amount} received</h2>
              <p className="text-sm text-gray-600">The order is prepaid and is now in Preparing.</p>
              <button type="button" onClick={onLeave} className={cn(primaryButton, "w-full")}>Done</button>
            </>
          ) : pending ? (
            <>
              <h2 className="text-2xl font-bold text-gray-900">₹{qr.amount}</h2>
              <p className="text-sm text-gray-600">Ask the customer to scan with any UPI app. The QR works for 30 minutes.</p>
              <img src={qr.imageUrl} alt="UPI payment QR" className="w-full max-w-[300px] rounded-xl border border-gray-200" />
              <p className="flex items-center gap-2 text-sm font-semibold text-gray-700"><Loader2 className="h-4 w-4 animate-spin" /> Waiting for payment...</p>
              <a href={`https://wa.me/91${phone}?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noopener noreferrer" className="flex h-12 w-full items-center justify-center rounded-xl bg-green-600 text-sm font-bold text-white hover:bg-green-700">
                Send on WhatsApp
              </a>
              <button type="button" onClick={cancel} disabled={cancelling} className="h-12 w-full rounded-xl border border-gray-300 text-sm font-bold text-gray-700 disabled:opacity-60">
                {cancelling ? "Checking..." : "Cancel payment"}
              </button>
              <p className="text-xs text-gray-500">The order appears in your list after payment. If it is not paid, it is cancelled automatically.</p>
            </>
          ) : (
            <>
              <XCircle className="h-16 w-16 text-red-600" />
              <h2 className="text-2xl font-bold text-gray-900">{status === "expired" ? "QR expired" : "Payment cancelled"}</h2>
              <button type="button" onClick={onBackToForm} className={cn(primaryButton, "w-full")}>Back to order</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Stepper({ quantity, onChange, label }) {
  if (!quantity) {
    return (
      <button type="button" aria-label={`Add ${label}`} onClick={() => onChange(1)} className="h-9 min-w-[84px] shrink-0 rounded-lg border border-[var(--rt-primary)] bg-white px-3 text-xs font-bold text-[var(--rt-primary)] hover:bg-[var(--rt-primary-soft)]">
        + Add
      </button>
    )
  }
  return (
    <div className="flex h-9 min-w-[84px] shrink-0 items-center justify-between rounded-lg bg-[var(--rt-primary)] text-white">
      <button type="button" aria-label={`Remove one ${label}`} onClick={() => onChange(-1)} className="flex h-9 w-8 items-center justify-center"><Minus className="h-4 w-4" /></button>
      <span className="min-w-5 text-center text-sm font-bold">{quantity}</span>
      <button type="button" aria-label={`Add one ${label}`} onClick={() => onChange(1)} className="flex h-9 w-8 items-center justify-center"><Plus className="h-4 w-4" /></button>
    </div>
  )
}

const PageTitle = ({ title, subtitle, onBack }) => (
  <div className="mb-4 flex items-center gap-3">
    <button type="button" aria-label="Back to orders" onClick={onBack} className="rounded-full bg-white p-2 text-gray-700 hover:bg-gray-200"><ArrowLeft className="h-5 w-5" /></button>
    <div className="min-w-0">
      <h1 className="text-xl font-bold text-gray-900">{title}</h1>
      {subtitle && <p className="text-sm text-gray-500">{subtitle}</p>}
    </div>
  </div>
)

const Card = ({ title, children }) => (
  <section className="space-y-3 rounded-2xl bg-white p-4">
    <h2 className="text-base font-bold text-gray-900">{title}</h2>
    {children}
  </section>
)

const Field = ({ id, label, required, onChange, ...props }) => (
  <div>
    <label htmlFor={id} className="mb-1 block text-xs font-semibold text-gray-600">
      {label}{required && <span className="text-red-600"> *</span>}
    </label>
    <input id={id} type="text" className={inputClass} onChange={(e) => onChange(e.target.value)} {...props} />
  </div>
)

const PayOption = ({ active, Icon, label, onClick }) => (
  <button type="button" role="radio" aria-checked={active} onClick={onClick} className={cn("flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl border-2 p-2 text-sm", active ? "border-[var(--rt-primary)] bg-[var(--rt-primary-soft)] font-bold text-[var(--rt-primary)]" : "border-gray-200 font-medium text-gray-700")}>
    <Icon className="h-5 w-5" /> {label}
  </button>
)
