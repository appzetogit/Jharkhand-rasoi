import React, { useState, useEffect, useRef, useMemo, useCallback } from "react"
import { createPortal } from "react-dom"
import {
  X,
  PhoneCall,
  Search,
  MapPin,
  Plus,
  Minus,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
  Banknote,
  QrCode,
} from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { getGoogleMapsApiKey } from "@food/utils/googleMapsApiKey"
import { Loader as GoogleMapsLoader } from "@googlemaps/js-api-loader"

const COMBOS = "Combos"

export default function CreateManualOrderModal({ isOpen, onClose, onOrderCreated }) {
  // Step 1: Customer Details
  const [customerPhone, setCustomerPhone] = useState("")
  const [customerName, setCustomerName] = useState("")
  const [isLookingUpCustomer, setIsLookingUpCustomer] = useState(false)
  const [customerLookupResult, setCustomerLookupResult] = useState(null)

  // Step 2: Location & Map
  const [landmarkSearch, setLandmarkSearch] = useState("")
  const [streetAddress, setStreetAddress] = useState("")
  const [landmarkNotes, setLandmarkNotes] = useState("")
  const [city, setCity] = useState("Ranchi")
  const [stateName, setStateName] = useState("Jharkhand")
  const [zipCode, setZipCode] = useState("")
  const [coordinates, setCoordinates] = useState([85.3096, 23.3441]) // [lng, lat]
  const [isMapLoading, setIsMapLoading] = useState(true)
  const [mapError, setMapError] = useState(null)

  const mapContainerRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const markerRef = useRef(null)
  const autocompleteInputRef = useRef(null)
  const autocompleteRef = useRef(null)
  const geocoderRef = useRef(null)

  // Step 3: Restaurant Selection
  const [restaurants, setRestaurants] = useState([])
  const [isLoadingRestaurants, setIsLoadingRestaurants] = useState(false)
  const [selectedRestaurant, setSelectedRestaurant] = useState(null)

  // Step 4: Menu & basket
  const [menu, setMenu] = useState({ items: [], combos: [] })
  const [isLoadingMenu, setIsLoadingMenu] = useState(false)
  const [dishSearch, setDishSearch] = useState("")
  const [selectedCategory, setSelectedCategory] = useState("All")
  const [expandedDishId, setExpandedDishId] = useState(null)
  const [cart, setCart] = useState([])
  const menuRequestRef = useRef(0)

  // Step 5: Bill, payment & submission
  const [paymentMethod, setPaymentMethod] = useState("cash") // cash | qr
  const [pricing, setPricing] = useState(null)
  const [pricingError, setPricingError] = useState("")
  const [orderNote, setOrderNote] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [qrPayment, setQrPayment] = useState(null) // { orderId, imageUrl, amount, status }
  const [isCancellingQr, setIsCancellingQr] = useState(false)
  const onOrderCreatedRef = useRef(onOrderCreated)
  onOrderCreatedRef.current = onOrderCreated

  // ----------------------------------------------------
  // 1. Initial Load: Fetch Restaurants & Google Maps API
  // ----------------------------------------------------
  useEffect(() => {
    if (!isOpen) return

    let cancelled = false

    const loadData = async () => {
      // 1. Fetch Approved Restaurants
      try {
        setIsLoadingRestaurants(true)
        const res = await adminAPI.getRestaurants({ status: "approved" })
        if (!cancelled && res?.data?.data?.restaurants) {
          setRestaurants(res.data.data.restaurants)
        } else if (!cancelled && Array.isArray(res?.data?.restaurants)) {
          setRestaurants(res.data.restaurants)
        }
      } catch (err) {
        if (!cancelled) {
          toast.error("Failed to load restaurants list")
        }
      } finally {
        if (!cancelled) setIsLoadingRestaurants(false)
      }

      // 2. Load Google Maps
      try {
        setIsMapLoading(true)
        const apiKey = await getGoogleMapsApiKey()
        if (!apiKey) {
          setMapError("Google Maps API key not configured")
          setIsMapLoading(false)
          return
        }

        const loader = new GoogleMapsLoader({
          apiKey,
          version: "weekly",
          libraries: ["places", "geometry"],
        })
        await loader.load()

        if (!cancelled) {
          initGoogleMap()
        }
      } catch (err) {
        if (!cancelled) {
          setMapError("Failed to initialize Google Maps")
          setIsMapLoading(false)
        }
      }
    }

    loadData()

    return () => {
      cancelled = true
    }
  }, [isOpen])

  // ----------------------------------------------------
  // 2. Initialize Interactive Google Map & Autocomplete
  // ----------------------------------------------------
  const initGoogleMap = useCallback(() => {
    if (!mapContainerRef.current || !window.google?.maps) return

    const initialCenter = { lat: coordinates[1], lng: coordinates[0] }

    const map = new window.google.maps.Map(mapContainerRef.current, {
      center: initialCenter,
      zoom: 14,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
      zoomControl: true,
    })
    mapInstanceRef.current = map
    geocoderRef.current = new window.google.maps.Geocoder()

    // Add Draggable Pin Marker
    const marker = new window.google.maps.Marker({
      position: initialCenter,
      map,
      draggable: true,
      title: "Delivery Location (Drag to adjust)",
      animation: window.google.maps.Animation.DROP,
    })
    markerRef.current = marker

    // Marker Dragend Event
    marker.addListener("dragend", () => {
      const pos = marker.getPosition()
      if (!pos) return
      const lat = pos.lat()
      const lng = pos.lng()
      setCoordinates([lng, lat])
      reverseGeocode(lat, lng)
    })

    // Map Click Event (click to move pin)
    map.addListener("click", (e) => {
      if (!e.latLng) return
      const lat = e.latLng.lat()
      const lng = e.latLng.lng()
      marker.setPosition({ lat, lng })
      setCoordinates([lng, lat])
      reverseGeocode(lat, lng)
    })

    // Setup Places Autocomplete on Landmark Input
    if (autocompleteInputRef.current && window.google?.maps?.places) {
      const autocomplete = new window.google.maps.places.Autocomplete(
        autocompleteInputRef.current,
        {
          componentRestrictions: { country: "in" },
          fields: ["geometry", "formatted_address", "address_components", "name"],
        }
      )
      autocompleteRef.current = autocomplete

      autocomplete.addListener("place_changed", () => {
        const place = autocomplete.getPlace()
        if (!place || !place.geometry?.location) {
          toast.error("Please select a valid landmark from suggestions")
          return
        }

        const lat = place.geometry.location.lat()
        const lng = place.geometry.location.lng()

        map.setCenter({ lat, lng })
        map.setZoom(16)
        marker.setPosition({ lat, lng })
        setCoordinates([lng, lat])
        setStreetAddress(place.formatted_address || place.name || "")

        // Extract city, state, zip from place details
        if (place.address_components) {
          parseAddressComponents(place.address_components)
        }
      })
    }

    setIsMapLoading(false)
  }, [coordinates])

  // Helper: Reverse Geocode Coordinates to Address
  const reverseGeocode = (lat, lng) => {
    if (!geocoderRef.current) return
    geocoderRef.current.geocode({ location: { lat, lng } }, (results, status) => {
      if (status === "OK" && results?.[0]) {
        const res = results[0]
        setStreetAddress(res.formatted_address || "")
        if (res.address_components) {
          parseAddressComponents(res.address_components)
        }
      }
    })
  }

  // Helper: Parse Google Address Components
  const parseAddressComponents = (components) => {
    let parsedCity = ""
    let parsedState = ""
    let parsedZip = ""
    components.forEach((c) => {
      if (c.types.includes("locality") || c.types.includes("administrative_area_level_2")) {
        if (!parsedCity) parsedCity = c.long_name
      }
      if (c.types.includes("administrative_area_level_1")) {
        parsedState = c.long_name
      }
      if (c.types.includes("postal_code")) {
        parsedZip = c.long_name
      }
    })
    if (parsedCity) setCity(parsedCity)
    if (parsedState) setStateName(parsedState)
    if (parsedZip) setZipCode(parsedZip)
  }

  // ----------------------------------------------------
  // 3. Customer Mobile Number Auto-Lookup
  // ----------------------------------------------------
  const handlePhoneChange = async (e) => {
    const val = e.target.value.replace(/\D/g, "").slice(0, 10)
    setCustomerPhone(val)

    if (val.length === 10) {
      try {
        setIsLookingUpCustomer(true)
        const res = await adminAPI.lookupCustomer(val)
        if (res?.data?.success && res.data.data?.exists) {
          const cust = res.data.data.customer
          setCustomerLookupResult(cust)
          if (!customerName && cust.name) {
            setCustomerName(cust.name)
          }
        } else {
          setCustomerLookupResult(null)
        }
      } catch (err) {
        // silent fail on lookup
      } finally {
        setIsLookingUpCustomer(false)
      }
    } else {
      setCustomerLookupResult(null)
    }
  }

  // Quick Apply Past Address
  const applyRecentAddress = (addr) => {
    if (!addr) return
    if (addr.street) setStreetAddress(addr.street)
    if (addr.additionalDetails) setLandmarkNotes(addr.additionalDetails)
    if (addr.city) setCity(addr.city)
    if (addr.state) setStateName(addr.state)
    if (addr.zipCode) setZipCode(addr.zipCode)

    if (addr.location?.coordinates?.length === 2) {
      const [lng, lat] = addr.location.coordinates
      setCoordinates([lng, lat])
      if (mapInstanceRef.current && markerRef.current) {
        mapInstanceRef.current.setCenter({ lat, lng })
        mapInstanceRef.current.setZoom(16)
        markerRef.current.setPosition({ lat, lng })
      }
    }
    toast.success("Applied customer's saved address!")
  }

  // ----------------------------------------------------
  // 4. Restaurant & Menu Fetching
  // ----------------------------------------------------
  const handleSelectRestaurant = async (restaurant) => {
    setSelectedRestaurant(restaurant)
    setCart([])
    setPricing(null)
    setSelectedCategory("All")
    setExpandedDishId(null)
    setMenu({ items: [], combos: [] })

    // Center map around restaurant if customer hasn't dragged pin yet
    if (restaurant.location?.coordinates?.length === 2 && streetAddress === "") {
      const [rLng, rLat] = restaurant.location.coordinates
      setCoordinates([rLng, rLat])
      if (mapInstanceRef.current && markerRef.current) {
        mapInstanceRef.current.setCenter({ lat: rLat, lng: rLng })
        markerRef.current.setPosition({ lat: rLat, lng: rLng })
      }
    }

    const requestId = ++menuRequestRef.current
    try {
      setIsLoadingMenu(true)
      const res = await adminAPI.getManualOrderMenu(restaurant._id)
      if (requestId !== menuRequestRef.current) return
      const data = res?.data?.data || {}
      setMenu({ items: data.items || [], combos: data.combos || [] })
    } catch (err) {
      if (requestId === menuRequestRef.current) toast.error("Failed to load restaurant menu")
    } finally {
      if (requestId === menuRequestRef.current) setIsLoadingMenu(false)
    }
  }

  const categories = useMemo(
    () => [
      "All",
      ...(menu.combos.length > 0 ? [COMBOS] : []),
      ...new Set(menu.items.map((item) => item.category)),
    ],
    [menu]
  )

  const visibleRows = useMemo(() => {
    const q = dishSearch.trim().toLowerCase()
    const combos = menu.combos.map((combo) => ({ ...combo, isCombo: true, category: COMBOS, variants: [] }))
    return [...combos, ...menu.items].filter(
      (row) =>
        (selectedCategory === "All" || row.category === selectedCategory) &&
        (!q || row.name.toLowerCase().includes(q))
    )
  }, [menu, selectedCategory, dishSearch])

  // ----------------------------------------------------
  // 5. Basket
  // ----------------------------------------------------
  const isQr = paymentMethod === "qr"
  const priceOf = (entry) => (isQr ? entry.prepaidPrice : entry.codPrice)
  const quantityOf = (key) => cart.find((line) => line.key === key)?.quantity || 0

  const changeQuantity = (line, delta) => {
    setCart((prev) => {
      const existing = prev.find((c) => c.key === line.key)
      if (!existing) return delta > 0 ? [...prev, { ...line, quantity: delta }] : prev
      return prev
        .map((c) => (c.key === line.key ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0)
    })
  }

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

  const itemsPayload = useMemo(
    () =>
      cart.map(({ itemId, variantId, isCombo, quantity }) => ({
        itemId,
        quantity,
        ...(variantId ? { variantId } : {}),
        ...(isCombo ? { isCombo } : {}),
      })),
    [cart]
  )

  // ----------------------------------------------------
  // 6. Live bill (debounced, always from the server)
  // ----------------------------------------------------
  useEffect(() => {
    setPricing(null)
    setPricingError("")
    if (!selectedRestaurant || itemsPayload.length === 0) return undefined

    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const res = await adminAPI.calculateManualOrder({
          restaurantId: selectedRestaurant._id,
          items: itemsPayload,
          paymentMethod,
          address: { location: { type: "Point", coordinates } },
        })
        if (!cancelled) setPricing(res?.data?.data || null)
      } catch (err) {
        if (!cancelled) setPricingError(err?.response?.data?.message || "Could not calculate the bill")
      }
    }, 350)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [selectedRestaurant, itemsPayload, coordinates, paymentMethod])

  // ----------------------------------------------------
  // 7. Order placement
  // ----------------------------------------------------
  const handlePlaceOrder = async () => {
    if (!/^[6-9]\d{9}$/.test(customerPhone)) return toast.error("Please enter a valid 10-digit mobile number")
    if (!customerName.trim()) return toast.error("Please enter the customer's full name")
    if (!streetAddress.trim()) return toast.error("Please search a landmark or pick the location on the map")

    try {
      setIsSubmitting(true)
      const res = await adminAPI.createManualOrder({
        customerName: customerName.trim(),
        customerPhone,
        restaurantId: selectedRestaurant._id,
        items: itemsPayload,
        paymentMethod,
        address: {
          street: streetAddress.trim(),
          additionalDetails: landmarkNotes.trim(),
          city,
          state: stateName,
          zipCode,
          location: { type: "Point", coordinates },
        },
        note: orderNote.trim(),
      })
      const { order, qr } = res?.data?.data || {}
      onOrderCreated?.(order)
      if (qr) {
        setQrPayment({ orderId: order._id, imageUrl: qr.imageUrl, amount: qr.amount, status: "pending" })
      } else {
        toast.success("Phone order booked (Cash on Delivery)")
        onClose()
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || err?.message || "Failed to place phone order")
    } finally {
      setIsSubmitting(false)
    }
    return undefined
  }

  // Poll until the QR is paid, cancelled or expired
  const qrOrderId = qrPayment?.status === "pending" ? qrPayment.orderId : null
  useEffect(() => {
    if (!qrOrderId) return undefined
    let stopped = false
    let timer
    const poll = async () => {
      try {
        const res = await adminAPI.getManualOrderPayment(qrOrderId)
        const status = res?.data?.data?.status
        if (!stopped && status && status !== "pending") {
          setQrPayment((prev) => prev && { ...prev, status })
          if (status === "paid") onOrderCreatedRef.current?.()
          return
        }
      } catch (err) {
        // keep polling: a dropped request must not hide a payment
      }
      if (!stopped) timer = setTimeout(poll, 4000)
    }
    timer = setTimeout(poll, 4000)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [qrOrderId])

  const handleCancelQr = async () => {
    try {
      setIsCancellingQr(true)
      const res = await adminAPI.cancelManualOrderPayment(qrPayment.orderId)
      onOrderCreated?.()
      if (res?.data?.data?.status === "paid") {
        setQrPayment((prev) => ({ ...prev, status: "paid" }))
      } else {
        setQrPayment(null)
        toast.info("QR payment cancelled. You can change the payment mode and place the order again.")
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not cancel the payment")
    } finally {
      setIsCancellingQr(false)
    }
  }

  if (!isOpen) return null

  const inputClass =
    "w-full px-3 py-2.5 text-sm rounded-lg border border-gray-300 bg-white text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#FEC600] focus:border-[#FEC600]"
  const labelClass = "text-xs font-semibold text-gray-600 block mb-1"
  const cardClass = "bg-white rounded-xl p-4 border border-gray-200 space-y-3 min-w-0"
  const itemCount = cart.reduce((sum, line) => sum + line.quantity, 0)

  const renderStepper = (line) => {
    const quantity = quantityOf(line.key)
    if (quantity === 0) {
      return (
        <button
          type="button"
          onClick={() => changeQuantity(line, 1)}
          className="shrink-0 h-8 px-3 rounded-lg bg-white border border-gray-300 text-xs font-bold text-black hover:bg-[#FEC600] hover:border-[#FEC600] transition-colors cursor-pointer"
        >
          + Add
        </button>
      )
    }
    return (
      <div className="shrink-0 flex items-center h-8 rounded-lg bg-[#FEC600] text-black">
        <button type="button" aria-label={`Remove one ${line.name}`} onClick={() => changeQuantity(line, -1)} className="w-8 h-8 flex items-center justify-center cursor-pointer">
          <Minus className="w-3.5 h-3.5 stroke-[3]" />
        </button>
        <span className="min-w-5 text-center text-sm font-bold">{quantity}</span>
        <button type="button" aria-label={`Add one ${line.name}`} onClick={() => changeQuantity(line, 1)} className="w-8 h-8 flex items-center justify-center cursor-pointer">
          <Plus className="w-3.5 h-3.5 stroke-[3]" />
        </button>
      </div>
    )
  }

  const renderRow = (row) => {
    const hasVariants = row.variants.length > 0
    const expanded = expandedDishId === row.id
    const variantCount = row.variants.reduce((sum, v) => sum + quantityOf(`${row.id}:${v.id}`), 0)
    return (
      <div key={`${row.isCombo ? "combo" : "dish"}-${row.id}`} className="py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-start gap-2 min-w-0">
            <span className={`mt-0.5 w-3.5 h-3.5 border flex items-center justify-center rounded-sm shrink-0 ${row.isVeg ? "border-green-600" : "border-red-600"}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${row.isVeg ? "bg-green-600" : "bg-red-600"}`} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-gray-900 break-words">
                {row.name}
                {row.isCombo && (
                  <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[#FEC600]/30 text-[10px] font-bold align-middle">COMBO</span>
                )}
              </p>
              {row.isCombo && (
                <p className="text-xs text-gray-500 break-words">
                  {row.items.map((it) => `${it.quantity} x ${it.name}${it.variantName ? ` (${it.variantName})` : ""}`).join(", ")}
                </p>
              )}
              <p className="text-xs font-bold text-gray-800">
                {hasVariants ? `From ₹${Math.min(...row.variants.map(priceOf))}` : `₹${priceOf(row)}`}
                {row.isCombo && row.originalPrice > priceOf(row) && (
                  <span className="ml-1.5 font-normal text-gray-400 line-through">₹{row.originalPrice}</span>
                )}
              </p>
            </div>
          </div>
          {hasVariants ? (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpandedDishId(expanded ? null : row.id)}
              className={`shrink-0 h-8 px-3 rounded-lg border text-xs font-bold text-black flex items-center gap-1 transition-colors cursor-pointer ${
                variantCount > 0 ? "bg-[#FEC600] border-[#FEC600]" : "bg-white border-gray-300 hover:bg-[#FEC600] hover:border-[#FEC600]"
              }`}
            >
              {variantCount > 0 ? `${variantCount} added` : "+ Add"}
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} />
            </button>
          ) : (
            renderStepper(lineFor(row))
          )}
        </div>
        {hasVariants && expanded && (
          <div className="mt-2 ml-5 rounded-lg border border-gray-200 bg-gray-50 divide-y divide-gray-200">
            {row.variants.map((variant) => (
              <div key={variant.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <p className="text-sm text-gray-800 min-w-0 break-words">
                  {variant.name} <span className="font-bold">₹{priceOf(variant)}</span>
                </p>
                {renderStepper(lineFor(row, variant))}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  const shareText = qrPayment
    ? `Hello ${customerName.trim()}, please pay ₹${qrPayment.amount} for your order. Open this QR and scan it with any UPI app: ${qrPayment.imageUrl}`
    : ""

  const qrView = qrPayment && (
    <div className="flex-1 overflow-y-auto p-4 sm:p-8 flex flex-col items-center text-center gap-4">
      {qrPayment.status === "paid" ? (
        <>
          <CheckCircle2 className="w-16 h-16 text-green-600" />
          <h3 className="text-xl font-bold text-gray-900">₹{qrPayment.amount} received</h3>
          <p className="text-sm text-gray-600">The order is prepaid and has been sent to the restaurant.</p>
          <button type="button" onClick={onClose} className="px-8 h-11 rounded-xl bg-[#FEC600] text-black font-bold cursor-pointer">Done</button>
        </>
      ) : qrPayment.status === "pending" ? (
        <>
          <div>
            <h3 className="text-2xl font-bold text-gray-900">₹{qrPayment.amount}</h3>
            <p className="text-sm text-gray-600">Scan with any UPI app. The QR works for 30 minutes.</p>
          </div>
          <img src={qrPayment.imageUrl} alt="UPI payment QR" className="w-full max-w-[300px] rounded-xl border border-gray-200" />
          <p className="flex items-center gap-2 text-sm font-semibold text-gray-700">
            <Loader2 className="w-4 h-4 animate-spin" /> Waiting for payment...
          </p>
          <div className="flex flex-col sm:flex-row gap-2 w-full max-w-md">
            <a
              href={`https://wa.me/91${customerPhone}?text=${encodeURIComponent(shareText)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 h-11 rounded-xl bg-green-600 hover:bg-green-700 text-white text-sm font-bold flex items-center justify-center"
            >
              Send on WhatsApp
            </a>
            <button type="button" onClick={handleCancelQr} disabled={isCancellingQr} className="flex-1 h-11 rounded-xl border border-gray-300 text-sm font-bold text-gray-700 disabled:opacity-50 cursor-pointer">
              {isCancellingQr ? "Checking..." : "Cancel payment"}
            </button>
          </div>
          <p className="text-xs text-gray-500 max-w-md">
            The restaurant gets this order only after payment. You can close this window; the order is cancelled automatically if it is not paid.
          </p>
        </>
      ) : (
        <>
          <AlertCircle className="w-14 h-14 text-amber-500" />
          <h3 className="text-lg font-bold text-gray-900">Payment {qrPayment.status === "expired" ? "QR expired" : "cancelled"}</h3>
          <button type="button" onClick={() => setQrPayment(null)} className="px-8 h-11 rounded-xl bg-[#FEC600] text-black font-bold cursor-pointer">Back to order</button>
        </>
      )}
    </div>
  )

  // Rendered on <body>: the admin sidebar (z-70) and navbar would otherwise cover the form
  return createPortal(
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center sm:p-4">
      <div role="dialog" aria-modal="true" aria-label="New phone order" className="bg-white sm:rounded-2xl w-full max-w-6xl h-[100dvh] sm:h-[94dvh] flex flex-col shadow-2xl overflow-hidden">
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-gray-200">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#FEC600] flex items-center justify-center text-black shrink-0">
              <PhoneCall className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-gray-900 truncate">New Phone Order</h2>
              <p className="text-xs text-gray-500 truncate">Cash on delivery or prepaid by UPI QR</p>
            </div>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="shrink-0 p-2 text-gray-500 hover:bg-gray-100 rounded-lg cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {qrView}

        {/* Kept mounted behind the QR view so the map and the typed details survive */}
        <div className={`flex-1 min-h-0 overflow-y-auto bg-gray-50 p-3 sm:p-5 grid-cols-1 lg:grid-cols-2 gap-4 items-start content-start ${qrPayment ? "hidden" : "grid"}`}>
          <div className="space-y-4 min-w-0">
            <section className={cardClass}>
              <h3 className="text-sm font-bold text-gray-900 flex items-center justify-between gap-2">
                1. Customer
                {customerLookupResult && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-700">
                    <CheckCircle2 className="w-3 h-3" /> Returning
                  </span>
                )}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelClass} htmlFor="po-phone">Mobile number*</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-500">+91</span>
                    <input id="po-phone" type="tel" inputMode="numeric" value={customerPhone} onChange={handlePhoneChange} placeholder="98765 43210" className={`${inputClass} !pl-12`} />
                    {isLookingUpCustomer && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-gray-400" />}
                  </div>
                </div>
                <div>
                  <label className={labelClass} htmlFor="po-name">Full name*</label>
                  <input id="po-name" type="text" value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Customer name" className={inputClass} />
                </div>
              </div>
              {customerLookupResult?.recentAddresses?.length > 0 && (
                <div>
                  <span className={labelClass}>Previous addresses</span>
                  <div className="flex flex-col gap-1.5">
                    {customerLookupResult.recentAddresses.slice(0, 3).map((addr, idx) => (
                      <button key={idx} type="button" onClick={() => applyRecentAddress(addr)} className="flex items-center gap-2 px-3 py-2 text-xs rounded-lg bg-gray-50 border border-gray-200 hover:border-[#FEC600] text-gray-800 text-left cursor-pointer min-w-0">
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{addr.street || addr.additionalDetails}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            <section className={cardClass}>
              <h3 className="text-sm font-bold text-gray-900">2. Delivery address</h3>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                <input ref={autocompleteInputRef} type="text" value={landmarkSearch} onChange={(e) => setLandmarkSearch(e.target.value)} placeholder="Search landmark, colony, road..." className={`${inputClass} !pl-9`} />
              </div>
              <div className="relative w-full h-[220px] rounded-xl overflow-hidden border border-gray-200 bg-gray-100">
                <div ref={mapContainerRef} className="w-full h-full" />
                {isMapLoading && (
                  <div className="absolute inset-0 bg-white/80 flex items-center justify-center gap-2 text-xs font-semibold text-gray-600">
                    <Loader2 className="w-5 h-5 animate-spin" /> Loading map...
                  </div>
                )}
                {mapError && (
                  <div className="absolute inset-0 bg-amber-50 flex flex-col items-center justify-center gap-1 p-4 text-center text-xs font-semibold text-amber-800">
                    <AlertCircle className="w-6 h-6" /> {mapError}
                  </div>
                )}
              </div>
              <p className="text-xs text-gray-500">Drag the pin or click the map to set the exact spot.</p>
              <div>
                <label className={labelClass} htmlFor="po-street">Address*</label>
                <input id="po-street" type="text" value={streetAddress} onChange={(e) => setStreetAddress(e.target.value)} placeholder="Filled in from the map pin" className={inputClass} />
              </div>
              <div>
                <label className={labelClass} htmlFor="po-landmark">House no. / directions</label>
                <input id="po-landmark" type="text" value={landmarkNotes} onChange={(e) => setLandmarkNotes(e.target.value)} placeholder="e.g. House 14, opposite Durga Mandir" className={inputClass} />
              </div>
            </section>
          </div>

          <div className="space-y-4 min-w-0">
            <section className={cardClass}>
              <h3 className="text-sm font-bold text-gray-900">3. Restaurant and dishes</h3>
              <select
                aria-label="Restaurant"
                value={selectedRestaurant?._id || ""}
                onChange={(e) => {
                  const found = restaurants.find((r) => r._id === e.target.value)
                  if (found) handleSelectRestaurant(found)
                }}
                disabled={isLoadingRestaurants}
                className={inputClass}
              >
                <option value="">{isLoadingRestaurants ? "Loading restaurants..." : "Choose restaurant"}</option>
                {restaurants.map((rest) => (
                  <option key={rest._id} value={rest._id}>
                    {rest.restaurantName}
                    {rest.pureVegRestaurant ? " (Pure Veg)" : ""}
                    {rest.address?.city ? ` • ${rest.address.city}` : ""}
                  </option>
                ))}
              </select>

              {selectedRestaurant && (
                <>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input type="text" value={dishSearch} onChange={(e) => setDishSearch(e.target.value)} placeholder="Search dish or combo..." className={`${inputClass} !pl-9`} />
                  </div>
                  {categories.length > 2 && (
                    <div className="flex gap-1.5 overflow-x-auto pb-1">
                      {categories.map((cat) => (
                        <button key={cat} type="button" onClick={() => setSelectedCategory(cat)} className={`shrink-0 px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap cursor-pointer ${selectedCategory === cat ? "bg-[#FEC600] text-black" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>
                          {cat}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="max-h-[340px] overflow-y-auto pr-1 divide-y divide-gray-100 border-t border-gray-100">
                    {isLoadingMenu ? (
                      <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
                    ) : visibleRows.length === 0 ? (
                      <p className="text-center py-8 text-sm text-gray-400">No available dishes found</p>
                    ) : (
                      visibleRows.map(renderRow)
                    )}
                  </div>
                </>
              )}
            </section>

            {cart.length > 0 && (
              <section className={cardClass}>
                <h3 className="text-sm font-bold text-gray-900">4. Basket ({itemCount})</h3>
                <div className="divide-y divide-gray-100">
                  {cart.map((line) => (
                    <div key={line.key} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900 break-words">
                          {line.name}
                          {line.variantName && <span className="text-gray-500"> ({line.variantName})</span>}
                        </p>
                        <p className="text-xs text-gray-500">₹{priceOf(line)} x {line.quantity} = <b>₹{priceOf(line) * line.quantity}</b></p>
                      </div>
                      {renderStepper(line)}
                    </div>
                  ))}
                </div>
                <input type="text" aria-label="Order note" value={orderNote} onChange={(e) => setOrderNote(e.target.value)} placeholder="Note for the order (optional)" className={inputClass} />
                <div className="space-y-1 text-sm text-gray-600 pt-2 border-t border-gray-200">
                  {pricingError ? (
                    <p className="text-red-600 font-medium">{pricingError}</p>
                  ) : !pricing ? (
                    <p className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Calculating bill...</p>
                  ) : (
                    [
                      ["Items", pricing.subtotal],
                      [`Delivery${pricing.deliveryFeeBreakdown?.distanceKm ? ` (${pricing.deliveryFeeBreakdown.distanceKm.toFixed(1)} km)` : ""}`, pricing.deliveryFee],
                      ["Packaging", pricing.packagingFee],
                      ["Platform fee", pricing.platformFee],
                      ["Taxes", pricing.tax],
                    ].map(([label, value]) => (
                      <div key={label} className="flex justify-between gap-3"><span>{label}</span><span className="font-semibold text-gray-900">₹{value || 0}</span></div>
                    ))
                  )}
                </div>
              </section>
            )}
          </div>
        </div>

        {!qrPayment && (
          <div className="shrink-0 border-t border-gray-200 bg-white px-3 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
            <div role="radiogroup" aria-label="Payment mode" className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-gray-100 sm:w-80">
              {[
                { id: "cash", label: "Cash on delivery", Icon: Banknote },
                { id: "qr", label: "Prepaid QR", Icon: QrCode },
              ].map(({ id, label, Icon }) => (
                <button key={id} type="button" role="radio" aria-checked={paymentMethod === id} onClick={() => setPaymentMethod(id)} className={`h-9 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer ${paymentMethod === id ? "bg-white text-black shadow-sm" : "text-gray-500"}`}>
                  <Icon className="w-4 h-4" /> {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handlePlaceOrder}
              disabled={isSubmitting || !pricing}
              className="sm:ml-auto h-11 px-6 rounded-xl bg-[#FEC600] hover:bg-[#e5b300] disabled:opacity-50 disabled:cursor-not-allowed text-black font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {isQr ? "Show payment QR" : "Place COD order"}
              {pricing ? ` • ₹${pricing.total}` : ""}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
