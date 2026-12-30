import { useState, useEffect, useRef, useMemo, Fragment } from "react"
import { createPortal } from "react-dom"
import { Link, useNavigate } from "react-router-dom"
import { AlertTriangle, Heart, Plus, Minus, ArrowLeft, ChevronRight, Clock, MapPin, Phone, FileText, Utensils, Tag, Percent, Share2, ChevronUp, ChevronDown, X, Check, Settings, CreditCard, Wallet, Building2, Sparkles, Banknote, Zap, CheckCircle2, MessageCircle, Send, Mail, Copy } from "lucide-react"
import { motion, AnimatePresence } from "framer-motion"
import confetti from "canvas-confetti"

import AnimatedPage from "@food/components/user/AnimatedPage"
import { Button } from "@food/components/ui/button"
import { useCart } from "@food/context/CartContext"
import { useProfile } from "@food/context/ProfileContext"
import { useOrders } from "@food/context/OrdersContext"
import { useAppLocation } from "@food/hooks/useAppLocation"
import { useLocationSelector } from "@food/components/user/UserLayout"
import { orderAPI, restaurantAPI, adminAPI, userAPI, publicAPI, API_ENDPOINTS } from "@food/api"
import { API_BASE_URL } from "@food/api/config"
import { initRazorpayPayment } from "@food/utils/razorpay"
import { toast } from "sonner"
import { getCompanyNameAsync } from "@food/utils/businessSettings"
import { calculateDistance } from "@food/utils/common"
import { useCompanyName } from "@food/hooks/useCompanyName"
import { getRestaurantAvailabilityStatus, checkAddressDeliverability, MAX_DELIVERY_RADIUS_KM } from "@food/utils/restaurantAvailability"
import useAppBackNavigation from "@food/hooks/useAppBackNavigation"
import { persistDeliveryAddressMode, readDeliveryAddressMode, readStoredUserLocation } from "@food/utils/locationPersistence"
import zoopSound from "@food/assets/audio/zomato_sms.mp3"
import { trackInitiateCheckout, trackPurchase } from "@/services/analytics/fbPixel"
const debugLog = (...args) => { }
const debugWarn = (...args) => { }
const debugError = (...args) => { }



// Removed hardcoded suggested items - now fetching approved addons from backend
// Coupons will be fetched from backend based on items in cart

/**
 * Format full address string from address object
 * @param {Object} address - Address object with street, additionalDetails, city, state, zipCode, or formattedAddress
 * @returns {String} Formatted address string
 */
const formatFullAddress = (address) => {
  if (!address) return ""

  const looksLikeLatLng = (s) => {
    if (!s) return false
    const v = String(s).trim()
    // Matches "12.34, 56.78" (lat,lng) with optional decimals/spaces
    return /^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(v)
  }

  // Priority 1: Use formattedAddress if available (for live location addresses)
  if (address.formattedAddress && address.formattedAddress !== "Select location") {
    // If formattedAddress is still raw coordinates, don't show it as-is.
    // Fall back to composing from city/state/area instead.
    if (!looksLikeLatLng(address.formattedAddress)) {
      return address.formattedAddress
    }
  }

  // Priority 2: Build address from parts
  const addressParts = []
  if (address.street) addressParts.push(address.street)
  if (address.additionalDetails) addressParts.push(address.additionalDetails)
  if (address.city) addressParts.push(address.city)
  if (address.state) addressParts.push(address.state)
  if (address.zipCode) addressParts.push(address.zipCode)

  if (addressParts.length > 0) {
    return addressParts.join(', ')
  }

  // Priority 3: Use address field if available
  if (address.address && address.address !== "Select location") {
    return address.address
  }

  return ""
}

const RUPEE_SYMBOL = "\u20B9"
const CART_RECIPIENT_DETAILS_STORAGE_KEY = "food-cart-recipient-details-v1"
const CART_ORDER_NOTE_STORAGE_KEY = "food-cart-order-note-v1"

export default function Cart() {
  const companyName = useCompanyName()
  const navigate = useNavigate()
  const goBack = useAppBackNavigation()
  const orderSuccessAudioRef = useRef(null)
  const hasRestoredRecipientRef = useRef(false)
  const hasRestoredNoteRef = useRef(false)

  // Defensive check: Ensure CartProvider is available
  let cartContext;
  try {
    cartContext = useCart();
  } catch (error) {
    debugError('? CartProvider not found. Make sure Cart component is rendered within UserLayout.');
    // Return early with error message
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f5f5f5] dark:bg-[#0a0a0a]">
        <div className="text-center p-8">
          <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-4">Cart Error</h2>
          <p className="text-gray-600 dark:text-gray-400">
            Cart functionality is not available. Please refresh the page.
          </p>
          <button
            onClick={() => navigate('/food/user')}
            className="mt-4 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
          >
            Go to Home
          </button>
        </div>
      </div>
    );
  }

  const { cart, updateQuantity, addToCart, getCartCount, clearCart, cleanCartForRestaurant } = cartContext;
  const { getDefaultAddress, getDefaultPaymentMethod, setDefaultAddress, addresses, paymentMethods, userProfile } = useProfile()
  const { createOrder } = useOrders()
  const { openLocationSelector } = useLocationSelector()
  const { location: currentLocation, effectiveLocation, loading: currentLocationLoading, zoneId, setSavedLocation } = useAppLocation()

  const [showCoupons, setShowCoupons] = useState(false)
  const [appliedCoupon, setAppliedCoupon] = useState(null)
  const [couponCode, setCouponCode] = useState("")
  const [manualCouponCode, setManualCouponCode] = useState("")
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState("cash")
  const [showPaymentSheet, setShowPaymentSheet] = useState(false)
  const [walletBalance, setWalletBalance] = useState(0)
  const [useReferral, setUseReferral] = useState(false)
  // Bumped to re-price the cart when the server refuses the referral amount
  const [pricingTick, setPricingTick] = useState(0)
  const [isLoadingWallet, setIsLoadingWallet] = useState(false)
  const [onlinePaymentOnly, setOnlinePaymentOnly] = useState(false)
  const [onlinePaymentEnabled, setOnlinePaymentEnabled] = useState(true)
  const [maxCodAmount, setMaxCodAmount] = useState(0)

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const response = await publicAPI.getBusinessSettings()
        if (response.data?.success && response.data?.data) {
          const isOnlineOnly = !!response.data.data.onlinePaymentOnly;
          const codLimit = Number(response.data.data.maxCodAmount) || 0;
          setOnlinePaymentOnly(isOnlineOnly)
          setOnlinePaymentEnabled(response.data.data.onlinePaymentEnabled !== false)
          setMaxCodAmount(codLimit)
        }
      } catch (error) {
        debugError("Error fetching business settings:", error)
      }
    }
    fetchSettings()
  }, [])

  const [restaurantNote, setRestaurantNote] = useState(() => {
    try {
      if (typeof window === "undefined") return ""
      const raw = window.localStorage.getItem(CART_ORDER_NOTE_STORAGE_KEY)
      if (!raw) return ""
      const stored = JSON.parse(raw)
      return String(stored?.restaurantNote || "")
    } catch {
      return ""
    }
  })
  const [showRestaurantNoteInput, setShowRestaurantNoteInput] = useState(() => {
    try {
      if (typeof window === "undefined") return false
      const raw = window.localStorage.getItem(CART_ORDER_NOTE_STORAGE_KEY)
      if (!raw) return false
      const stored = JSON.parse(raw)
      const storedRestaurantNote = String(stored?.restaurantNote || "")
      return Boolean(stored?.showRestaurantNoteInput) || storedRestaurantNote.trim().length > 0
    } catch {
      return false
    }
  })
  const [showShareModal, setShowShareModal] = useState(false)
  const [sharePayload, setSharePayload] = useState(null)
  const [isEditingRecipient, setIsEditingRecipient] = useState(false)
  const [recipientDetails, setRecipientDetails] = useState({
    name: "",
    phone: "",
  })

  const [sendCutlery, setSendCutlery] = useState(true)
  const [isPlacingOrder, setIsPlacingOrder] = useState(false)
  const [showBillDetails, setShowBillDetails] = useState(true)
  const [showGstModal, setShowGstModal] = useState(false)
  const [showPlacingOrder, setShowPlacingOrder] = useState(false)
  const [isScheduled, setIsScheduled] = useState(false)
  const [scheduledDate, setScheduledDate] = useState("")
  const [scheduledTime, setScheduledTime] = useState("")
  const [orderProgress, setOrderProgress] = useState(0)
  const [showSavingsCongrats, setShowSavingsCongrats] = useState(false)
  const [congratsSavingsAmount, setCongratssSavingsAmount] = useState(0)
  const [congratsSavingsPercentage, setCongratssSavingsPercentage] = useState(0)
  const [congratsSavingsItems, setCongratssSavingsItems] = useState([])
  const [showOrderSuccess, setShowOrderSuccess] = useState(false)
  const [orderSuccessSavingsAmount, setOrderSuccessSavingsAmount] = useState(0)
  const [placedOrderId, setPlacedOrderId] = useState(null)
  const [placedOrder, setPlacedOrder] = useState(null)
  const [selectedAddressId, setSelectedAddressId] = useState(null)
  const [deliveryAddressMode, setDeliveryAddressMode] = useState(() => {
    if (typeof window === "undefined") return "saved"
    return readDeliveryAddressMode()
  })

  useEffect(() => {
    const audio = new Audio(zoopSound)
    audio.preload = "auto"
    audio.volume = 0.8
    orderSuccessAudioRef.current = audio

    return () => {
      if (orderSuccessAudioRef.current) {
        orderSuccessAudioRef.current.pause()
        orderSuccessAudioRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!showOrderSuccess || !orderSuccessAudioRef.current) return

    orderSuccessAudioRef.current.currentTime = 0
    orderSuccessAudioRef.current.play().catch((error) => {
      debugWarn("Order success sound blocked by browser:", error?.message || error)
    })
  }, [showOrderSuccess])

  // Auto-transition from savings congratulations to order success after 3 seconds
  useEffect(() => {
    if (!showSavingsCongrats) return
    const timer = setTimeout(() => {
      setShowSavingsCongrats(false)
      setShowOrderSuccess(true)
    }, 3000)
    return () => clearTimeout(timer)
  }, [showSavingsCongrats])

  // Cleanup savings data when showing order success
  useEffect(() => {
    if (showOrderSuccess) {
      setCongratssSavingsAmount(0)
      setCongratssSavingsPercentage(0)
      setCongratssSavingsItems([])
    }
  }, [showOrderSuccess])

  // Restaurant and pricing state
  const [restaurantData, setRestaurantData] = useState(null)
  const [loadingRestaurant, setLoadingRestaurant] = useState(false)
  const [pricing, setPricing] = useState(null)
  const [deliveryTip, setDeliveryTip] = useState(0)
  const [customTipInput, setCustomTipInput] = useState("")
  const [showCustomTip, setShowCustomTip] = useState(false)
  const [loadingPricing, setLoadingPricing] = useState(false)

  // Addons state
  const [addons, setAddons] = useState([])
  const [loadingAddons, setLoadingAddons] = useState(false)

  // Coupons state - fetched from backend
  const [availableCoupons, setAvailableCoupons] = useState([])
  const [loadingCoupons, setLoadingCoupons] = useState(false)
  const [userOrderCount, setUserOrderCount] = useState(0)

  // Fee settings from database (used for platform fee and GST fallback only)
  const [feeSettings, setFeeSettings] = useState({
    deliveryFee: 0,
    deliveryFeeRanges: [],
    freeDeliveryUpTo: 0,
    freeDeliveryThreshold: 149,
    platformFee: 0,
    packagingFee: 0,
    gstRate: 0,
  })


  const availableTimeSlots = useMemo(() => {
    if (!isScheduled || !scheduledDate || !restaurantData) return []

    try {
      const targetDate = new Date(scheduledDate)
      const status = getRestaurantAvailabilityStatus(restaurantData, targetDate)

      let openingHour = 9
      let closingHour = 22

      if (status.openingTime) {
        const [h] = status.openingTime.split(':')
        openingHour = parseInt(h, 10)
      }

      if (status.closingTime) {
        const [h] = status.closingTime.split(':')
        closingHour = parseInt(h, 10)
      }

      if (closingHour < openingHour) {
        closingHour += 24 // Handle overnight slots
      }

      const slots = []
      const now = new Date()
      // Fix timezone date comparison by comparing date strings YYYY-MM-DD
      const nowStr = new Date(now.getTime() - (now.getTimezoneOffset() * 60000)).toISOString().split('T')[0]
      const targetStr = scheduledDate
      const isToday = targetStr === nowStr
      const currentHour = now.getHours()

      for (let h = openingHour; h <= closingHour; h++) {
        const actualHour = h % 24
        // Skip past hours if today. Add 1 hour buffer so they can't order right at the boundary
        if (isToday && h <= currentHour) continue

        const period = actualHour >= 12 ? 'PM' : 'AM'
        const display12 = actualHour % 12 || 12
        const timeString = `${String(actualHour).padStart(2, '0')}:00`
        const displayString = `${display12}:00 ${period}`

        slots.push({ value: timeString, label: displayString })
      }

      return slots
    } catch {
      return []
    }
  }, [isScheduled, scheduledDate, restaurantData])

  // Reset scheduledTime if it's no longer valid in the new slots
  useEffect(() => {
    if (isScheduled && availableTimeSlots.length > 0) {
      const isValid = availableTimeSlots.some(slot => slot.value === scheduledTime)
      if (!isValid) {
        setScheduledTime(availableTimeSlots[0].value)
      }
    } else if (!isScheduled) {
      setScheduledDate("")
      setScheduledTime("")
    }
  }, [isScheduled, availableTimeSlots, scheduledTime])

  const cartCount = getCartCount()
  const getAddressId = (address) => address?.id || address?._id || null
  const normalizeAddressLabel = (label) => {
    if (!label) return ""
    const value = String(label).trim().toLowerCase()
    if (value === "work" || value === "office") return "office"
    if (value === "home") return "home"
    if (value === "other") return "other"
    return value
  }
  const getDisplayAddressLabel = (label) => {
    const normalized = normalizeAddressLabel(label)
    if (normalized === "office") return "Work"
    if (normalized === "home") return "Home"
    if (normalized === "other") return "Other"
    return label || "Saved address"
  }
  const sanitizeRecipientPhone = (value) => String(value || "").replace(/[^\d+]/g, "").slice(0, 14)
  const savedAddress = getDefaultAddress()
  const selectedAddress = addresses.find((addr) => getAddressId(addr) && getAddressId(addr) === selectedAddressId)

  const currentLocationAddress = useMemo(() => {
    // `LocationSelectorOverlay` updates persisted location, but Cart's live hook might lag.
    // So we fall back to the shared persisted location when `currentLocation` doesn't have a usable payload yet.
    const locFromStorage = readStoredUserLocation()

    const loc = currentLocation?.latitude && currentLocation?.longitude ? currentLocation : locFromStorage
    if (!loc?.latitude || !loc?.longitude) return null

    const formattedAddress = loc?.formattedAddress || loc?.address || ""
    if (!formattedAddress || formattedAddress === "Select location") return null

    return {
      // Backend deliveryAddressSchema expects label in ['Home','Office','Other'].
      label: "Home",
      formattedAddress,
      address: formattedAddress,
      street: loc?.street || loc?.address || loc?.area || "Current Location",
      additionalDetails: loc?.area || "",
      city: loc?.city || loc?.area || "Current City",
      state: loc?.state || loc?.city || "Current State",
      zipCode: loc?.postalCode || loc?.zipCode || "",
      phone: userProfile?.phone || "",
      location: {
        type: "Point",
        coordinates: [loc.longitude, loc.latitude], // [lng, lat]
      },
    }
  }, [
    currentLocation?.latitude,
    currentLocation?.longitude,
    currentLocation?.formattedAddress,
    currentLocation?.address,
    currentLocation?.street,
    currentLocation?.area,
    currentLocation?.city,
    currentLocation?.state,
    currentLocation?.postalCode,
    currentLocation?.zipCode,
    userProfile?.phone,
    // Re-evaluate derived address when mode changes (overlay closes -> Cart rerenders).
    deliveryAddressMode,
  ])

  const defaultAddress = useMemo(() => {
    return deliveryAddressMode === "current"
      ? currentLocationAddress || selectedAddress || savedAddress || null
      : selectedAddress || savedAddress || currentLocationAddress || null
  }, [deliveryAddressMode, currentLocationAddress, selectedAddress, savedAddress])

  const hasSavedAddress = Boolean(defaultAddress && formatFullAddress(defaultAddress))
  const recipientName = String(recipientDetails.name || "").trim() || userProfile?.name || "Your Name"
  const recipientPhone = sanitizeRecipientPhone(recipientDetails.phone || "") || userProfile?.phone || ""
  const selectedAddressCoordinates = defaultAddress?.location?.coordinates
  // zoneId comes from centralized LocationProvider (uses GPS or saved address)
  const defaultPayment = getDefaultPaymentMethod()

  // Deliverability map for saved addresses relative to this restaurant
  const addressDeliverabilityMap = useMemo(() => {
    const map = new Map()
    if (!restaurantData || !Array.isArray(addresses)) return map
    addresses.forEach((addr) => {
      const id = getAddressId(addr)
      if (id) {
        map.set(id, checkAddressDeliverability(addr, restaurantData))
      }
    })
    return map
  }, [addresses, restaurantData])

  const currentAddressDeliverability = useMemo(() => {
    return checkAddressDeliverability(defaultAddress, restaurantData)
  }, [defaultAddress, restaurantData])

  const isCurrentAddressDeliverable = currentAddressDeliverability.isDeliverable



  useEffect(() => {
    // Sync delivery mode from overlay/localStorage changes.
    // No dependency array: overlay open/close re-renders Cart via provider state update,
    // even when GPS coords don't move enough to update `currentLocation`.
    try {
      const mode = readDeliveryAddressMode()
      setDeliveryAddressMode((prev) => (prev === mode ? prev : mode))
    } catch {
      // ignore
    }
  })

  useEffect(() => {
    if (typeof window === "undefined") return

    try {
      const raw = window.localStorage.getItem(CART_RECIPIENT_DETAILS_STORAGE_KEY)
      if (!raw) {
        hasRestoredRecipientRef.current = true
        return
      }

      const stored = JSON.parse(raw)
      setRecipientDetails({
        name: stored?.name || "",
        phone: sanitizeRecipientPhone(stored?.phone || ""),
      })
      setIsEditingRecipient(Boolean(stored?.isEditingRecipient))
    } catch {
      setRecipientDetails({ name: "", phone: "" })
      setIsEditingRecipient(false)
    } finally {
      hasRestoredRecipientRef.current = true
    }
  }, [])

  useEffect(() => {
    setRecipientDetails((prev) => ({
      name: prev.name || userProfile?.name || "",
      phone: prev.phone || userProfile?.phone || "",
    }))
  }, [userProfile?.name, userProfile?.phone])

  useEffect(() => {
    if (typeof window === "undefined") return
    if (!hasRestoredRecipientRef.current) return

    try {
      window.localStorage.setItem(
        CART_RECIPIENT_DETAILS_STORAGE_KEY,
        JSON.stringify({
          name: recipientDetails.name || "",
          phone: sanitizeRecipientPhone(recipientDetails.phone || ""),
          isEditingRecipient,
        })
      )
    } catch {
      // Ignore storage errors and keep cart flow working.
    }
  }, [recipientDetails, isEditingRecipient])

  useEffect(() => {
    hasRestoredNoteRef.current = true
  }, [])

  useEffect(() => {
    if (typeof window === "undefined") return
    if (!hasRestoredNoteRef.current) return

    try {
      window.localStorage.setItem(
        CART_ORDER_NOTE_STORAGE_KEY,
        JSON.stringify({
          restaurantNote,
          showRestaurantNoteInput,
        })
      )
    } catch {
      // Ignore storage errors and keep note flow working.
    }
  }, [restaurantNote, showRestaurantNoteInput])

  useEffect(() => {
    if (deliveryAddressMode === "current") {
      setSelectedAddressId(null)
    }
  }, [deliveryAddressMode])

  useEffect(() => {
    const defaultId = getAddressId(savedAddress)
    if (deliveryAddressMode !== "current" && !selectedAddressId && defaultId) {
      setSelectedAddressId(defaultId)
    }
  }, [savedAddress, selectedAddressId, deliveryAddressMode])

  // Get restaurant ID from cart or restaurant data
  // Priority: restaurantData > cart[0].restaurantId
  // DO NOT use cart[0].restaurant as slug fallback - it creates wrong slugs
  const restaurantId = cart.length > 0
    ? (restaurantData?._id || restaurantData?.restaurantId || cart[0]?.restaurantId || null)
    : null

  // Stable restaurant ID for addons fetch (memoized to prevent dependency array issues)
  // Prefer restaurantData IDs (more reliable) over slug from cart
  const restaurantIdForAddons = useMemo(() => {
    // Only use restaurantData if it's loaded, otherwise wait
    if (restaurantData) {
      return restaurantData._id || restaurantData.restaurantId || null
    }
    // If restaurantData is not loaded yet, return null to wait
    return null
  }, [restaurantData])



  // Lock body scroll and scroll to top when any full-screen modal opens
  useEffect(() => {
    if (showPlacingOrder || showOrderSuccess || showSavingsCongrats) {
      // Lock body scroll
      document.body.style.overflow = 'hidden'
      document.body.style.position = 'fixed'
      document.body.style.width = '100%'
      document.body.style.top = `-${window.scrollY}px`

      // Scroll window to top
      window.scrollTo({ top: 0, behavior: 'instant' })
    } else {
      // Restore body scroll
      const scrollY = document.body.style.top
      document.body.style.overflow = ''
      document.body.style.position = ''
      document.body.style.width = ''
      document.body.style.top = ''
      if (scrollY) {
        window.scrollTo(0, parseInt(scrollY || '0') * -1)
      }
    }

    return () => {
      // Cleanup on unmount
      document.body.style.overflow = ''
      document.body.style.position = ''
      document.body.style.width = ''
      document.body.style.top = ''
    }
  }, [showPlacingOrder, showOrderSuccess, showSavingsCongrats])

  // Fetch restaurant data when cart has items
  useEffect(() => {
    const fetchRestaurantData = async () => {
      if (cart.length === 0) {
        setRestaurantData(null)
        return
      }

      // If we already have restaurantData, don't fetch again
      if (restaurantData) {
        return
      }

      setLoadingRestaurant(true)

      // Strategy 1: Try using restaurantId from cart if available
      if (cart[0]?.restaurantId) {
        try {
          const cartRestaurantId = cart[0].restaurantId;
          const cartRestaurantName = cart[0].restaurant;

          debugLog("?? Fetching restaurant data by restaurantId from cart:", cartRestaurantId)
          const response = await restaurantAPI.getRestaurantById(cartRestaurantId)
          const data = response?.data?.data?.restaurant || response?.data?.restaurant

          if (data) {
            // CRITICAL: Validate that fetched restaurant matches cart items
            const fetchedRestaurantId = data.restaurantId || data._id?.toString();
            const fetchedRestaurantName = data.name;

            // Check if restaurantId matches
            const restaurantIdMatches =
              fetchedRestaurantId === cartRestaurantId ||
              data._id?.toString() === cartRestaurantId ||
              data.restaurantId === cartRestaurantId;

            // Check if restaurant name matches (if available in cart)
            const restaurantNameMatches =
              !cartRestaurantName ||
              fetchedRestaurantName?.toLowerCase().trim() === cartRestaurantName.toLowerCase().trim();

            if (!restaurantIdMatches) {
              debugError('? CRITICAL: Fetched restaurant ID does not match cart restaurantId!', {
                cartRestaurantId: cartRestaurantId,
                fetchedRestaurantId: fetchedRestaurantId,
                fetched_id: data._id?.toString(),
                fetched_restaurantId: data.restaurantId,
                cartRestaurantName: cartRestaurantName,
                fetchedRestaurantName: fetchedRestaurantName
              });
              // Don't set restaurantData if IDs don't match - this prevents wrong restaurant assignment
              setLoadingRestaurant(false);
              return;
            }

            if (!restaurantNameMatches) {
              debugWarn('?? WARNING: Restaurant name mismatch:', {
                cartRestaurantName: cartRestaurantName,
                fetchedRestaurantName: fetchedRestaurantName
              });
              // Still proceed but log warning
            }

            debugLog("? Restaurant data loaded from cart restaurantId:", {
              _id: data._id,
              restaurantId: data.restaurantId,
              name: data.name,
              cartRestaurantId: cartRestaurantId,
              cartRestaurantName: cartRestaurantName
            })
            setRestaurantData(data)
            setLoadingRestaurant(false)
            return
          }
        } catch (error) {
          debugWarn("?? Failed to fetch by cart restaurantId, trying fallback...", error)
        }
      }

      // Strategy 2: If no restaurantId in cart, search by restaurant name
      if (cart[0]?.restaurant && !restaurantData) {
        try {
          debugLog("?? Searching restaurant by name:", cart[0].restaurant)
          const searchResponse = await restaurantAPI.getRestaurants({ limit: 100 })
          const restaurants = searchResponse?.data?.data?.restaurants || searchResponse?.data?.data || []
          debugLog("?? Fetched", restaurants.length, "restaurants for name search")

          // Try exact match first
          let matchingRestaurant = restaurants.find(r =>
            r.name?.toLowerCase().trim() === cart[0].restaurant?.toLowerCase().trim()
          )

          // If no exact match, try partial match
          if (!matchingRestaurant) {
            debugLog("?? No exact match, trying partial match...")
            matchingRestaurant = restaurants.find(r =>
              r.name?.toLowerCase().includes(cart[0].restaurant?.toLowerCase().trim()) ||
              cart[0].restaurant?.toLowerCase().trim().includes(r.name?.toLowerCase())
            )
          }

          if (matchingRestaurant) {
            // CRITICAL: Validate that the found restaurant matches cart items
            const cartRestaurantName = cart[0]?.restaurant?.toLowerCase().trim();
            const foundRestaurantName = matchingRestaurant.name?.toLowerCase().trim();

            if (cartRestaurantName && foundRestaurantName && cartRestaurantName !== foundRestaurantName) {
              debugError("? CRITICAL: Restaurant name mismatch!", {
                cartRestaurantName: cart[0]?.restaurant,
                foundRestaurantName: matchingRestaurant.name,
                cartRestaurantId: cart[0]?.restaurantId,
                foundRestaurantId: matchingRestaurant.restaurantId || matchingRestaurant._id
              });
              // Don't set restaurantData if names don't match - this prevents wrong restaurant assignment
              setLoadingRestaurant(false);
              return;
            }

            debugLog("? Found restaurant by name:", {
              name: matchingRestaurant.name,
              _id: matchingRestaurant._id,
              restaurantId: matchingRestaurant.restaurantId,
              slug: matchingRestaurant.slug,
              cartRestaurantName: cart[0]?.restaurant
            })
            setRestaurantData(matchingRestaurant)
            setLoadingRestaurant(false)
            return
          } else {
            debugWarn("?? Restaurant not found even by name search. Searched in", restaurants.length, "restaurants")
            if (restaurants.length > 0) {
              debugLog("?? Available restaurant names:", restaurants.map(r => r.name).slice(0, 10))
            }
          }
        } catch (searchError) {
          debugWarn("?? Error searching restaurants by name:", searchError)
        }
      }

      // If all strategies fail, set to null
      setRestaurantData(null)
      setLoadingRestaurant(false)
    }

    fetchRestaurantData()
  }, [cart.length, cart[0]?.restaurantId, cart[0]?.restaurant])

  // Sync active cart restaurant to sessionStorage for address selectors
  useEffect(() => {
    if (restaurantData) {
      try {
        sessionStorage.setItem("cart_restaurant", JSON.stringify(restaurantData));
      } catch {}
    } else if (cart.length === 0) {
      try {
        sessionStorage.removeItem("cart_restaurant");
      } catch {}
    }
  }, [restaurantData, cart.length])

  // Fetch approved addons for the restaurant
  useEffect(() => {
    const fetchAddonsWithId = async (idToUse) => {

      debugLog("?? Addons fetch - Using ID:", {
        restaurantData: restaurantData ? {
          _id: restaurantData._id,
          restaurantId: restaurantData.restaurantId,
          name: restaurantData.name
        } : 'Not loaded',
        cartRestaurantId: restaurantId,
        idToUse: idToUse
      })

      // Convert to string for validation
      const idString = String(idToUse)
      debugLog("?? Restaurant ID string:", idString, "Type:", typeof idString, "Length:", idString.length)

      // Validate ID format (should be ObjectId or restaurantId format)
      const isValidIdFormat = /^[a-zA-Z0-9\-_]+$/.test(idString) && idString.length >= 3

      if (!isValidIdFormat) {
        debugWarn("?? Restaurant ID format invalid:", idString)
        setAddons([])
        return
      }

      try {
        setLoadingAddons(true)
        debugLog("?? Fetching addons for restaurant ID:", idString)
        const response = await restaurantAPI.getAddonsByRestaurantId(idString)
        debugLog("? Addons API response received:", response?.data)
        debugLog("?? Response structure:", {
          success: response?.data?.success,
          data: response?.data?.data,
          addons: response?.data?.data?.addons,
          directAddons: response?.data?.addons
        })

        const data = response?.data?.data?.addons || response?.data?.addons || []
        debugLog("?? Fetched addons count:", data.length)
        debugLog("?? Fetched addons data:", JSON.stringify(data, null, 2))

        if (data.length === 0) {
          debugWarn("?? No addons returned from API. Response:", response?.data)
        } else {
          debugLog("? Successfully fetched", data.length, "addons:", data.map(a => a.name))
        }

        setAddons(data)
      } catch (error) {
        // Log error for debugging
        debugError("? Addons fetch error:", {
          code: error.code,
          status: error.response?.status,
          message: error.message,
          url: error.config?.url,
          data: error.response?.data
        })
        // Silently handle network errors and 404 errors
        // Network errors (ERR_NETWORK) happen when backend is not running - this is OK for development
        // 404 errors mean restaurant might not have addons or restaurant not found - also OK
        if (error.code !== 'ERR_NETWORK' && error.response?.status !== 404) {
          debugError("Error fetching addons:", error)
        }
        // Continue with cart even if addons fetch fails
        setAddons([])
      } finally {
        setLoadingAddons(false)
      }
    }

    const fetchAddons = async () => {
      if (cart.length === 0) {
        setAddons([])
        return
      }

      // Wait for restaurantData to be loaded (including fallback search)
      if (loadingRestaurant) {
        debugLog("? Waiting for restaurantData to load (including fallback search)...")
        return
      }

      // Must have restaurantData to fetch addons
      if (!restaurantData) {
        debugWarn("?? No restaurantData available for addons fetch")
        setAddons([])
        return
      }

      // Use restaurantData ID (most reliable)
      const idToUse = restaurantData._id || restaurantData.restaurantId
      if (!idToUse) {
        debugWarn("?? No valid restaurant ID in restaurantData")
        setAddons([])
        return
      }

      debugLog("? Using restaurantData ID for addons:", idToUse)
      fetchAddonsWithId(idToUse)
    }

    fetchAddons()
  }, [restaurantData, cart.length, loadingRestaurant])

  // Fetch coupons for items in cart
  useEffect(() => {
    const fetchCouponsForCartItems = async () => {
      if (cart.length === 0 || !restaurantId) {
        setAvailableCoupons([])
        return
      }

      debugLog(`[CART-COUPONS] Fetching coupons for ${cart.length} items in cart`)
      setLoadingCoupons(true)

      const allCoupons = []
      const uniqueCouponCodes = new Set()

      // Fetch coupons for each item in cart
      for (const cartItem of cart) {
        const couponItemId = cartItem.itemId || cartItem.id
        if (!couponItemId) {
          debugLog(`[CART-COUPONS] Skipping item without id:`, cartItem)
          continue
        }

        try {
          debugLog(`[CART-COUPONS] Fetching coupons for itemId: ${couponItemId}, name: ${cartItem.name}`)
          const response = await restaurantAPI.getCouponsByItemIdPublic(restaurantId, couponItemId)

          if (response?.data?.success && response?.data?.data?.coupons) {
            const coupons = response.data.data.coupons
            debugLog(`[CART-COUPONS] Found ${coupons.length} coupons for item ${couponItemId}`)

            // Add coupons, avoiding duplicates
            coupons.forEach(coupon => {
              if (!uniqueCouponCodes.has(coupon.couponCode)) {
                uniqueCouponCodes.add(coupon.couponCode)
                const isPercentage = coupon.discountType === "percentage"
                const flatDiscount = isPercentage
                  ? 0
                  : Number(coupon.discountValue || coupon.discount || coupon.originalPrice || 0)
                const pctDiscount = isPercentage
                  ? Number(coupon.discountPercentage || coupon.discountValue || 0)
                  : 0
                allCoupons.push({
                  code: coupon.couponCode,
                  discount: flatDiscount,
                  discountValue: Number(coupon.discountValue || flatDiscount || pctDiscount || 0),
                  discountPercentage: pctDiscount,
                  discountDisplay: isPercentage
                    ? `${pctDiscount}% OFF`
                    : `${RUPEE_SYMBOL}${flatDiscount} OFF`,
                  minOrder: coupon.minOrderValue || coupon.minOrder || 0,
                  description: isPercentage
                    ? `${pctDiscount}% OFF with '${coupon.couponCode}'`
                    : `Save ${RUPEE_SYMBOL}${flatDiscount} with '${coupon.couponCode}'`,
                  originalPrice: coupon.originalPrice,
                  discountedPrice: coupon.discountedPrice,
                  customerGroup: coupon.customerGroup || "all",
                  isGlobalCoupon: Boolean(coupon.isGlobalCoupon),
                  discountType: coupon.discountType,
                  itemId: couponItemId,
                  itemName: cartItem.name,
                })
              }
            })
          }
        } catch (error) {
          debugError(`[CART-COUPONS] Error fetching coupons for item ${cartItem.id}:`, error)
        }
      }

      debugLog(`[CART-COUPONS] Total unique coupons found: ${allCoupons.length}`, allCoupons)
      setAvailableCoupons(allCoupons)
      setLoadingCoupons(false)
    }

    fetchCouponsForCartItems()
  }, [cart, restaurantId])

  // Calculate pricing from backend whenever cart, address, or coupon changes
  useEffect(() => {
    let cancelled = false
    const calculatePricing = async () => {
      if (cart.length === 0 || !hasSavedAddress) {
        setPricing(null)
        return
      }

      try {
        setLoadingPricing(true)
        const items = cart.map(item => ({
          itemId: item.itemId || item.id,
          name: item.name,
          price: item.price, // Price should already be in INR
          variantId: item.variantId || undefined,
          variantName: item.variantName || undefined,
          variantPrice: item.variantPrice || item.price,
          codPrice: item.codPrice != null ? Number(item.codPrice) : undefined,
          prepaidPrice: item.prepaidPrice != null ? Number(item.prepaidPrice) : undefined,
          quantity: item.quantity || 1,
          isCombo: item.isCombo === true ? true : undefined,
          comboId: item.isCombo === true ? String(item.comboId || item.itemId || item.id) : undefined,
          comboItems: item.isCombo === true && Array.isArray(item.comboItems) ? item.comboItems : undefined,
          image: item.image,
          description: item.description,
          isVeg: item.isVeg !== false
        }))

        const resolvedRestaurantId = restaurantData?.restaurantId || restaurantData?._id || restaurantId || undefined
        const resolvedCouponCode = appliedCoupon?.code || couponCode || undefined

        const response = await orderAPI.calculateOrder({
          items,
          restaurantId: resolvedRestaurantId,
          deliveryAddress: defaultAddress,
          couponCode: resolvedCouponCode,
          paymentMethod: selectedPaymentMethod,
          deliveryTip: deliveryTip || 0,
          useReferral
        })

        // A newer request (e.g. user switched COD <-> online again) supersedes this one.
        if (cancelled) return
        if (response?.data?.success && response?.data?.data?.pricing) {
          const newPricing = response.data.data.pricing
          setPricing(newPricing)

          if (newPricing.couponError && appliedCoupon) {
            toast.error(newPricing.couponError)
            setAppliedCoupon(null)
            setCouponCode("")
            setManualCouponCode("")
          } else if (newPricing.appliedCoupon && !appliedCoupon) {
            const coupon = availableCoupons.find(c => c.code === newPricing.appliedCoupon.code)
            if (coupon) {
              setAppliedCoupon(coupon)
            }
          } else if (!newPricing.appliedCoupon && appliedCoupon) {
            setAppliedCoupon(null)
            setCouponCode("")
            setManualCouponCode("")
          }
        }
      } catch (error) {
        // Network errors or 404 errors - silently handle, fallback to frontend calculation
        if (error.code !== 'ERR_NETWORK' && error.response?.status !== 404) {
          debugError("Error calculating pricing:", error)
        }
        // Fallback to frontend calculation if backend fails
        if (!cancelled) setPricing(null)
      } finally {
        if (!cancelled) setLoadingPricing(false)
      }
    }

    calculatePricing()
    return () => { cancelled = true }
    // COD and prepaid prices differ, so the payment method must trigger a recalculation.
  }, [cart, defaultAddress, appliedCoupon, couponCode, restaurantId, selectedPaymentMethod, deliveryTip, useReferral, pricingTick])

  // Fetch wallet balance
  useEffect(() => {
    const fetchWalletBalance = async () => {
      try {
        setIsLoadingWallet(true)
        const response = await userAPI.getWallet()
        if (response?.data?.success && response?.data?.data?.wallet) {
          setWalletBalance(response.data.data.wallet.spendableBalance ?? (response.data.data.wallet.balance || 0))
        }
      } catch (error) {
        debugError("Error fetching wallet balance:", error)
        setWalletBalance(0)
      } finally {
        setIsLoadingWallet(false)
      }
    }
    fetchWalletBalance()
  }, [])

  // Fetch user order count (used for first-time coupon eligibility)
  useEffect(() => {
    const fetchOrderCount = async () => {
      try {
        const response = await userAPI.getOrders({ page: 1, limit: 1 })
        if (response?.data?.success) {
          const totalOrders = response?.data?.data?.pagination?.total || 0
          setUserOrderCount(totalOrders)
        }
      } catch (error) {
        debugError("Error fetching user order count:", error)
        setUserOrderCount(0)
      }
    }

    fetchOrderCount()
  }, [])

  // Fetch fee settings on mount
  useEffect(() => {
    const fetchFeeSettings = async () => {
      try {
        const response = await adminAPI.getPublicFeeSettings()
        if (response.data.success && response.data.data.feeSettings) {
          setFeeSettings({
            deliveryFee: response.data.data.feeSettings.deliveryFee ?? 0,
            deliveryFeeRanges: response.data.data.feeSettings.deliveryFeeRanges ?? [],
            freeDeliveryUpTo: response.data.data.feeSettings.freeDeliveryUpTo ?? 0,
            freeDeliveryThreshold: response.data.data.feeSettings.freeDeliveryThreshold ?? 149,
            platformFee: response.data.data.feeSettings.platformFee ?? 0,
            packagingFee: response.data.data.feeSettings.packagingFee ?? 0,
            gstRate: response.data.data.feeSettings.gstRate ?? 0,
            gstOnDeliveryFee: response.data.data.feeSettings.gstOnDeliveryFee ?? 0,
            gstOnPlatformFee: response.data.data.feeSettings.gstOnPlatformFee ?? 0,
            gstOnPackagingFee: response.data.data.feeSettings.gstOnPackagingFee ?? 0,
          })
        }
      } catch (error) {
        debugError('Error fetching fee settings:', error)
        // Keep default values on error
      }
    }

    const handleFocus = () => {
      fetchFeeSettings()
    }

    fetchFeeSettings()
    window.addEventListener("focus", handleFocus)
    const intervalId = setInterval(fetchFeeSettings, 30000)

    return () => {
      window.removeEventListener("focus", handleFocus)
      clearInterval(intervalId)
    }
  }, [])

    const isCodSelected = selectedPaymentMethod === "cash";
  const getItemEffectivePrice = (item) => {
    if (isCodSelected && item.codPrice != null && Number(item.codPrice) > 0) {
      return Number(item.codPrice);
    }
    if (!isCodSelected && item.prepaidPrice != null && Number(item.prepaidPrice) > 0) {
      return Number(item.prepaidPrice);
    }
    return Number(item.price) || 0;
  };

  const cashlessSavings = useMemo(() => {
    if (pricing && Number.isFinite(Number(pricing.codSubtotal)) && Number.isFinite(Number(pricing.prepaidSubtotal))) {
      return Math.max(0, Math.round((Number(pricing.codSubtotal) - Number(pricing.prepaidSubtotal)) * 100) / 100);
    }
    return cart.reduce((sum, item) => {
      const codP = (item.codPrice != null && Number(item.codPrice) > 0) ? Number(item.codPrice) : null;
      const preP = (item.prepaidPrice != null && Number(item.prepaidPrice) > 0) ? Number(item.prepaidPrice) : Number(item.price) || 0;
      if (codP && codP > preP) {
        return sum + (codP - preP) * (item.quantity || 1);
      }
      return sum;
    }, 0);
  }, [cart, pricing]);

  // Item total for each payment mode, shown next to the payment options.
  const modeItemTotals = useMemo(() => {
    const pre = Number(pricing?.prepaidSubtotal);
    const cod = Number(pricing?.codSubtotal);
    if (!Number.isFinite(pre) || !Number.isFinite(cod) || Math.abs(pre - cod) < 0.01) return null;
    return { prepaid: pre, cod };
  }, [pricing]);

// Use backend pricing if available, otherwise fallback to database fee settings
  const subtotal = pricing?.subtotal || cart.reduce((sum, item) => sum + getItemEffectivePrice(item) * (item.quantity || 1), 0)
  const orderDistanceKm = useMemo(() => {
    const rCoords = restaurantData?.location?.coordinates
    const dCoords = defaultAddress?.location?.coordinates
    if (!Array.isArray(rCoords) || !Array.isArray(dCoords)) return null
    if (rCoords.length !== 2 || dCoords.length !== 2) return null
    const [rLng, rLat] = rCoords
    const [dLng, dLat] = dCoords
    return calculateDistance(rLat, rLng, dLat, dLng)
  }, [restaurantData, defaultAddress])

  const fallbackDeliveryFee = (() => {
    if (appliedCoupon?.freeDelivery) {
      return 0
    }

    const freeUpTo = Number(feeSettings.freeDeliveryUpTo || 0)
    if (Number.isFinite(freeUpTo) && freeUpTo > 0 && subtotal >= freeUpTo) {
      return 0
    }

    const distanceKm = orderDistanceKm

    const ranges = Array.isArray(feeSettings.deliveryFeeRanges) ? [...feeSettings.deliveryFeeRanges] : []
    if (ranges.length > 0 && Number.isFinite(distanceKm)) {
      const sortedRanges = ranges.sort((a, b) => Number(a.min) - Number(b.min))
      for (let i = 0; i < sortedRanges.length; i += 1) {
        const range = sortedRanges[i]
        const min = Number(range.min)
        const max = Number(range.max)
        const fee = Number(range.fee)
        const isLastRange = i === sortedRanges.length - 1
        const inRange = isLastRange
          ? distanceKm >= min
          : distanceKm >= min && distanceKm < max

        if (inRange) return fee
      }

      return Number(feeSettings.deliveryFee || 0)
    }

    return Number(feeSettings.deliveryFee || 0)
  })()
  const deliveryFee = pricing != null ? (pricing.deliveryFee ?? 0) : fallbackDeliveryFee
  const deliveryFeeBreakdown = pricing?.deliveryFeeBreakdown || null
  const hasDistanceDeliveryBreakdown =
    deliveryFeeBreakdown?.source === "distance" &&
    Number.isFinite(Number(deliveryFeeBreakdown?.distanceKm))
  const deliveryFeeBreakdownText = hasDistanceDeliveryBreakdown
    ? `Distance ${Number(deliveryFeeBreakdown.distanceKm).toFixed(1)} km`
    : null
  const platformFee = pricing != null ? (pricing.platformFee ?? 0) : (feeSettings.platformFee ?? 0)
  const packagingFee = pricing != null ? (pricing.packagingFee ?? 0) : (feeSettings.packagingFee ?? 0)
  const gstOnItemTotal = pricing?.taxBreakdown?.itemTax ?? (subtotal * ((feeSettings.gstRate ?? 0) / 100));
  const gstOnDeliveryFee = pricing?.taxBreakdown?.deliveryTax ?? (fallbackDeliveryFee * ((feeSettings.gstOnDeliveryFee ?? 0) / 100));
  const gstOnPlatformFee = pricing?.taxBreakdown?.platformTax ?? ((feeSettings.platformFee ?? 0) * ((feeSettings.gstOnPlatformFee ?? 0) / 100));
  const gstOnPackagingFee = pricing?.taxBreakdown?.packagingTax ?? ((feeSettings.packagingFee ?? 0) * ((feeSettings.gstOnPackagingFee ?? 0) / 100));
  const gstCharges = pricing != null ? (pricing.tax ?? 0) : Math.round(gstOnItemTotal + gstOnDeliveryFee + gstOnPlatformFee + gstOnPackagingFee);
  const itemDiscount = pricing?.itemDiscount || 0;
  const couponDiscount = pricing?.couponDiscount || (appliedCoupon ? Math.min(appliedCoupon.discount, subtotal * 0.5) : 0);
  const discount = pricing?.discount || couponDiscount;
  const totalBeforeDiscount = subtotal + deliveryFee + platformFee + packagingFee + gstCharges + (Number(deliveryTip) || 0);
  const total = pricing?.total != null ? (pricing.total + (pricing.deliveryTip != null ? 0 : (Number(deliveryTip) || 0))) : Math.max(0, totalBeforeDiscount - discount);
  // Referral money: limit, balance and amount all come from the server
  const referral = pricing?.referral || null
  const referralUsable = Number(referral?.usable) || 0
  const referralUsed = Number(pricing?.referralUsed) || 0
  const showReferral = Number(referral?.maxUsagePercent) > 0 && Number(referral?.balance) > 0
  const savings = pricing?.savings ?? Math.max(0, totalBeforeDiscount - total - referralUsed)

  // Determine if COD should be hidden
  const isCodHidden = onlinePaymentOnly || (maxCodAmount > 0 && total > maxCodAmount) || userProfile?.codEnabled === false

  const isOnlineHidden = !onlinePaymentEnabled

  // Ensure valid payment method is selected (wallet is the last resort when COD and online are both unavailable)
  useEffect(() => {
    if (isCodHidden && selectedPaymentMethod === "cash") {
      setSelectedPaymentMethod(isOnlineHidden ? "wallet" : "razorpay")
    } else if (isOnlineHidden && selectedPaymentMethod === "razorpay") {
      setSelectedPaymentMethod(isCodHidden ? "wallet" : "cash")
    }
  }, [isCodHidden, isOnlineHidden, selectedPaymentMethod, total])

  // Calculate platform pricing comparison savings
  const platformPricingSavings = useMemo(() => {
    let totalPlatformPrice = 0
    let totalPlatformGst = 0
    let totalFoodelloPrice = 0
    let comparison = []
    let hasAnyPlatformPrice = false

    cart.forEach(item => {
      debugLog('Cart item:', item.name, 'priceOnOtherPlatforms:', item.priceOnOtherPlatforms, 'price:', item.price)
      if (item.priceOnOtherPlatforms && item.priceOnOtherPlatforms > 0) {
        hasAnyPlatformPrice = true
        const itemQuantity = item.quantity || 1
        const platformPrice = (item.priceOnOtherPlatforms || 0) * itemQuantity
        const platformGstRate = Number(item.otherPlatformGst || 0)
        const platformGst = platformGstRate > 0
          ? Math.round(platformPrice * (platformGstRate / 100))
          : 0
        const foodelloPrice = (item.price || 0) * itemQuantity
        const itemSavings = Math.max(0, platformPrice + platformGst - foodelloPrice)

        totalPlatformPrice += platformPrice
        totalPlatformGst += platformGst
        totalFoodelloPrice += foodelloPrice

        comparison.push({
          name: item.name,
          foodelloPrice: (item.price || 0),
          platformPrice: item.priceOnOtherPlatforms,
          platformGstRate,
          platformGst,
          savings: itemSavings,
          quantity: itemQuantity
        })
      }
    })

    const totalPlatformPriceWithGst = totalPlatformPrice + totalPlatformGst
    const totalSavings = Math.max(0, totalPlatformPriceWithGst - total - referralUsed)
    const savingsPercentage = totalPlatformPriceWithGst > 0
      ? ((totalSavings / totalPlatformPriceWithGst) * 100).toFixed(1)
      : 0

    debugLog('Platform pricing savings:', { hasPlatformPricing: hasAnyPlatformPrice, totalSavings, savingsPercentage })

    return {
      hasPlatformPricing: hasAnyPlatformPrice,
      totalPlatformPrice,
      totalPlatformGst,
      totalPlatformPriceWithGst,
      totalSavings,
      savingsPercentage,
      items: comparison
    }
  }, [cart, total, referralUsed])
  const selectedPaymentLabel =
    selectedPaymentMethod === "wallet"
      ? "Wallet"
      : selectedPaymentMethod === "razorpay"
        ? "Online Payment"
        : "Cash on Delivery"

  // Restaurant name from data or cart
  const restaurantName = restaurantData?.name || cart[0]?.restaurant || "Restaurant"

  const handleShare = async () => {
    const restaurantNameStr = restaurantName || companyName || "this restaurant"
    const shareUrl = window.location.href
    const shareText = `Check out what I'm ordering from ${restaurantNameStr}! ${shareUrl}`

    const payload = {
      title: `My Cart at ${restaurantNameStr}`,
      text: shareText,
      url: shareUrl,
    }

    if (isMobileDevice()) {
      openShareModal(payload)
      return
    }

    const shared = await tryNativeShare(payload)
    if (shared) {
      toast.success("Link shared successfully")
      return
    }

    openShareModal(payload)
  }

  const openShareModal = (payload) => {
    setSharePayload(payload)
    setShowShareModal(true)
  }

  const tryNativeShare = async (payload) => {
    if (typeof navigator === "undefined" || !navigator.share) return false
    try {
      await navigator.share(payload)
      return true
    } catch (error) {
      if (error?.name === "AbortError") return true
      return false
    }
  }

  const isMobileDevice = () => {
    if (typeof window === "undefined" || typeof navigator === "undefined") return false
    const mobileUA = /Android|iPhone|iPad|iPod|Windows Phone|Opera Mini|IEMobile/i.test(navigator.userAgent)
    const smallViewport = window.matchMedia?.("(max-width: 768px)")?.matches
    return Boolean(mobileUA || smallViewport)
  }

  const openShareTarget = (target) => {
    if (!sharePayload?.url) return

    const text = sharePayload.text || ""
    const url = sharePayload.url
    const encodedText = encodeURIComponent(text)
    const encodedUrl = encodeURIComponent(url)

    let shareLink = ""

    if (target === "whatsapp") {
      shareLink = `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`
    } else if (target === "telegram") {
      shareLink = `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`
    } else if (target === "email") {
      shareLink = `mailto:?subject=${encodeURIComponent(sharePayload.title || "Check this out")}&body=${encodeURIComponent(`${text}\n\n${url}`)}`
    }

    if (shareLink) {
      window.open(shareLink, "_blank", "noopener,noreferrer")
      setShowShareModal(false)
    }
  }

  const copyShareLink = async () => {
    if (!sharePayload?.url) return
    await copyToClipboard(sharePayload.url)
    setShowShareModal(false)
  }

  const copyToClipboard = async (text) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success("Link copied to clipboard!")
    } catch (error) {
      // Fallback for older browsers
      const textArea = document.createElement("textarea")
      textArea.value = text
      textArea.style.position = "fixed"
      textArea.style.opacity = "0"
      document.body.appendChild(textArea)
      textArea.select()
      try {
        document.execCommand("copy")
        toast.success("Link copied to clipboard!")
      } catch (err) {
        toast.error("Failed to copy link")
      }
      document.body.removeChild(textArea)
    }
  }

  const handleSystemShareFromModal = async () => {
    if (!sharePayload) return
    const shared = await tryNativeShare(sharePayload)
    if (shared) {
      setShowShareModal(false)
      toast.success("Shared successfully")
    }
  }

  const handleBack = () => {
    // Priority: slug > restaurantId (both work for the restaurant details route)
    const idOrSlug = restaurantData?.slug || restaurantId
    if (idOrSlug) {
      navigate(`/food/user/restaurants/${idOrSlug}`)
    } else {
      goBack()
    }
  }

  // Handler to select address by label (Home, Office, Other)
  const handleSelectAddressByLabel = async (label) => {
    try {
      // Find address with matching label
      const targetLabel = normalizeAddressLabel(label)
      const address = addresses.find(addr => normalizeAddressLabel(addr.label) === targetLabel)

      if (!address) {
        toast.error(`No ${label} address found. Please add an address first.`)
        return
      }

      await handleSelectSavedAddress(address)
    } catch (error) {
      debugError(`Error selecting ${label} address:`, error)
      toast.error(`Failed to select ${label} address. Please try again.`)
    }
  }

  const handleSelectSavedAddress = async (address) => {
    try {
      const addressId = getAddressId(address)
      if (addressId) {
        setSelectedAddressId(addressId)
        setDefaultAddress(addressId)
      }

      if (restaurantData) {
        const deliverability = checkAddressDeliverability(address, restaurantData)
        if (!deliverability.isDeliverable) {
          toast.error("Unable to deliver to this address. Please choose a nearby address.")
        } else {
          toast.success(`${address.label || "Saved"} address selected!`)
        }
      }
    } catch (error) {
      debugError("Error selecting saved address:", error)
      toast.error("Failed to select address. Please try again.")
    }
  }

  const handleApplyCoupon = async (coupon) => {
    if (coupon?.customerGroup === "new" && userOrderCount > 0) {
      toast.error("This coupon is only for first-time users")
      return
    }

    if (subtotal < (Number(coupon.minOrder) || 0)) {
      toast.error(`Min order ${RUPEE_SYMBOL}${Number(coupon.minOrder || 0)}`)
      return
    }

    // Validate with backend first; only set applied if backend accepts
    if (cart.length === 0) {
      toast.error("Add items to cart first")
      return
    }
    if (!hasSavedAddress) {
      toast.error("Add delivery address first")
      return
    }

    try {
        const items = cart.map(item => ({
          itemId: item.itemId || item.id,
          name: item.name,
          price: item.price,
          originalPrice: item.originalPrice ?? item.price,
          variantId: item.variantId || undefined,
          variantName: item.variantName || undefined,
          variantPrice: item.variantPrice || item.price,
          quantity: item.quantity || 1,
          isCombo: item.isCombo === true ? true : undefined,
          comboId: item.isCombo === true ? String(item.comboId || item.itemId || item.id) : undefined,
          comboItems: item.isCombo === true && Array.isArray(item.comboItems) ? item.comboItems : undefined,
          image: item.image,
          description: item.description,
          isVeg: item.isVeg !== false
        }))

        const response = await orderAPI.calculateOrder({
          items,
          restaurantId: restaurantData?.restaurantId || restaurantData?._id || restaurantId || null,
          deliveryAddress: defaultAddress,
          couponCode: coupon.code,
          paymentMethod: selectedPaymentMethod,
          deliveryTip: deliveryTip || 0,
          useReferral
        })

        const pricingData = response?.data?.data?.pricing
        if (pricingData?.couponError) {
          toast.error(pricingData.couponError)
          return
        }

        if (!pricingData || !pricingData.appliedCoupon) {
          toast.error("Coupon not applicable")
          return
        }

        setPricing(pricingData)
        setAppliedCoupon({
          ...coupon,
          discount: Number(pricingData.appliedCoupon.discount || pricingData.couponDiscount || coupon.discount || 0),
        })
        setCouponCode(coupon.code)
        setManualCouponCode(coupon.code)
        setShowCoupons(false)
      } catch (error) {
        debugError("Error recalculating pricing:", error)
        toast.error("Failed to apply coupon")
      }
  }

  const handleApplyCouponCode = async () => {
    const inputCode = manualCouponCode.trim().toUpperCase()
    if (!inputCode) {
      toast.error("Enter coupon code")
      return
    }

    if (cart.length === 0 || !hasSavedAddress) {
      toast.error("Add items and delivery address first")
      return
    }

    const matchedCoupon = availableCoupons.find(
      (coupon) => String(coupon.code || "").toUpperCase() === inputCode,
    )

    // If we know this is first-time only and user already ordered, block early.
    if (matchedCoupon?.customerGroup === "new" && userOrderCount > 0) {
      toast.error("This coupon is only for first-time users")
      return
    }

    try {
      const items = cart.map(item => ({
        itemId: item.itemId || item.id,
        name: item.name,
        price: item.price,
        originalPrice: item.originalPrice ?? item.price,
        variantId: item.variantId || undefined,
        variantName: item.variantName || undefined,
        variantPrice: item.variantPrice || item.price,
        quantity: item.quantity || 1,
        isCombo: item.isCombo === true ? true : undefined,
        comboId: item.isCombo === true ? String(item.comboId || item.itemId || item.id) : undefined,
        comboItems: item.isCombo === true && Array.isArray(item.comboItems) ? item.comboItems : undefined,
        image: item.image,
        description: item.description,
        isVeg: item.isVeg !== false
      }))

      const response = await orderAPI.calculateOrder({
        items,
        restaurantId: restaurantData?.restaurantId || restaurantData?._id || restaurantId || null,
        deliveryAddress: defaultAddress,
        couponCode: inputCode,
        paymentMethod: selectedPaymentMethod,
        deliveryTip: deliveryTip || 0,
        useReferral
      })

      const pricingData = response?.data?.data?.pricing
      if (!pricingData) {
        toast.error("Unable to validate coupon")
        return
      }

      if (pricingData.couponError) {
        toast.error(pricingData.couponError)
        setCouponCode("")
        return
      }

      if (!pricingData.appliedCoupon) {
        toast.error("Invalid or unavailable coupon code")
        setCouponCode("")
        return
      }

      setPricing(pricingData)
      setCouponCode(inputCode)
      setAppliedCoupon(
        matchedCoupon || {
          code: inputCode,
          discount: pricingData.appliedCoupon.discount || 0,
          minOrder: 0,
          customerGroup: "all",
        },
      )
      setShowCoupons(false)
      toast.success("Coupon applied")
    } catch (error) {
      debugError("Error applying coupon code:", error)
      toast.error("Failed to apply coupon")
    }
  }


  const handleRemoveCoupon = async () => {
    setAppliedCoupon(null)
    setCouponCode("")
    setManualCouponCode("")

    // Recalculate pricing without coupon
    if (cart.length > 0 && hasSavedAddress) {
      try {
        const items = cart.map(item => ({
          itemId: item.itemId || item.id,
          name: item.name,
          price: item.price,
          originalPrice: item.originalPrice ?? item.price,
          variantId: item.variantId || undefined,
          variantName: item.variantName || undefined,
          variantPrice: item.variantPrice || item.price,
          quantity: item.quantity || 1,
          isCombo: item.isCombo === true ? true : undefined,
          comboId: item.isCombo === true ? String(item.comboId || item.itemId || item.id) : undefined,
          comboItems: item.isCombo === true && Array.isArray(item.comboItems) ? item.comboItems : undefined,
          image: item.image,
          description: item.description,
          isVeg: item.isVeg === true || item.foodType === 'Veg'
        }))

        const response = await orderAPI.calculateOrder({
          items,
          restaurantId: restaurantData?.restaurantId || restaurantData?._id || restaurantId || null,
          deliveryAddress: defaultAddress,
          couponCode: null,
          paymentMethod: selectedPaymentMethod,
          deliveryTip: deliveryTip || 0,
          useReferral
        })

        if (response?.data?.success && response?.data?.data?.pricing) {
          setPricing(response.data.data.pricing)
        }
      } catch (error) {
        debugError("Error recalculating pricing:", error)
      }
    }
  }


  const handlePlaceOrder = async () => {


    if (!hasSavedAddress) {
      toast.error("Please choose a delivery location to continue")
      openLocationSelector()
      return
    }

    if (!isCurrentAddressDeliverable) {
      toast.error(currentAddressDeliverability.reason || "The selected delivery address is out of this restaurant's delivery zone. Please choose a nearby address.")
      return
    }

    if (isScheduled) {
      if (!scheduledDate || !scheduledTime) {
        toast.error("Please select both date and time to schedule your order")
        return
      }
      const scheduleString = `${scheduledDate}T${scheduledTime}:00`
      const scheduleDateObj = new Date(scheduleString)
      if (scheduleDateObj < new Date()) {
        toast.error("Scheduled time must be in the future")
        return
      }
    }

    if (cart.length === 0) {
      alert("Your cart is empty")
      return
    }

    setIsPlacingOrder(true)

    // Use API_BASE_URL from config (supports both dev and production)

    try {
      debugLog("?? Starting order placement process...")
      debugLog("?? Cart items:", cart.map(item => ({ id: item.id, name: item.name, quantity: item.quantity, price: item.price })))
      debugLog("?? Applied coupon:", appliedCoupon?.code || "None")
      debugLog("?? Delivery address:", defaultAddress?.label || defaultAddress?.city)

      // Ensure couponCode is included in pricing
      const orderPricing = pricing ? {
        ...pricing,
        deliveryTip: Number(deliveryTip) || 0,
        total: pricing.total + (pricing.deliveryTip != null ? 0 : (Number(deliveryTip) || 0))
      } : {
        subtotal,
        deliveryFee,
        tax: gstCharges,
        platformFee,
        discount,
        total,
        couponCode: appliedCoupon?.code || null
      };

      // Add couponCode if not present but coupon is applied
      if (!orderPricing.couponCode && appliedCoupon?.code) {
        orderPricing.couponCode = appliedCoupon.code;
      }

      // Include all cart items (main items + addons)
      // Note: Addons are added as separate cart items when user clicks the + button
      const orderItems = cart.map(item => ({
        itemId: item.itemId || item.id,
        name: item.name,
        price: getItemEffectivePrice(item),
        codPrice: item.codPrice != null ? Number(item.codPrice) : undefined,
        prepaidPrice: item.prepaidPrice != null ? Number(item.prepaidPrice) : undefined,
        originalPrice: item.originalPrice ?? item.price,
        variantId: item.variantId || undefined,
        variantName: item.variantName || undefined,
        variantPrice: item.variantPrice || item.price,
        quantity: item.quantity || 1,
        isCombo: item.isCombo === true ? true : undefined,
        comboId: item.isCombo === true ? String(item.comboId || item.itemId || item.id) : undefined,
        comboItems: item.isCombo === true && Array.isArray(item.comboItems) ? item.comboItems : undefined,
        image: item.image || "",
        description: item.description || "",
        isVeg: item.isVeg === true || item.foodType === 'Veg',
        preparationTime: item.preparationTime
      }))

      debugLog("?? Order items to send:", orderItems)
      debugLog("?? Order pricing:", orderPricing)

      // Check API base URL before making request (for debugging)
      const fullUrl = `${API_BASE_URL}${API_ENDPOINTS.ORDER.CREATE}`;
      debugLog("?? Making request to:", fullUrl)
      debugLog("?? Authentication token present:", !!localStorage.getItem('accessToken') || !!localStorage.getItem('user_accessToken'))

      // CRITICAL: Validate restaurant ID before placing order
      // Ensure we're using the correct restaurant from restaurantData (most reliable)
      const finalRestaurantId = restaurantData?.restaurantId || restaurantData?._id || null;
      const finalRestaurantName = restaurantData?.name || null;

      // Validate restaurant availability (timings & operational status) for immediate orders
      if (!isScheduled && restaurantData) {
        const availability = getRestaurantAvailabilityStatus(restaurantData);
        if (!availability.isOpen) {
          toast.error("Restaurant is currently offline or timing is not available. Please order during open hours.");
          setIsPlacingOrder(false);
          return;
        }
      }

      if (!finalRestaurantId) {
        debugError('? CRITICAL: Cannot place order - Restaurant ID is missing!');
        debugError('?? Debug info:', {
          restaurantData: restaurantData ? {
            _id: restaurantData._id,
            restaurantId: restaurantData.restaurantId,
            name: restaurantData.name
          } : 'Not loaded',
          cartRestaurantId: restaurantId,
          cartRestaurantName: cart[0]?.restaurant,
          cartItems: cart.map(item => ({
            id: item.id,
            name: item.name,
            restaurant: item.restaurant,
            restaurantId: item.restaurantId
          }))
        });
        alert('Error: Restaurant information is missing. Please refresh the page and try again.');
        setIsPlacingOrder(false);
        return;
      }

      // CRITICAL: Validate that ALL cart items belong to the SAME restaurant
      const cartRestaurantIds = cart
        .map(item => item.restaurantId)
        .filter(Boolean)
        .map(id => String(id).trim()); // Normalize to string and trim

      const cartRestaurantNames = cart
        .map(item => item.restaurant)
        .filter(Boolean)
        .map(name => name.trim().toLowerCase()); // Normalize names

      // Get unique values (after normalization)
      const uniqueRestaurantIds = [...new Set(cartRestaurantIds)];
      const uniqueRestaurantNames = [...new Set(cartRestaurantNames)];

      // Check if cart has items from multiple restaurants
      // Note: If restaurant names match, allow even if IDs differ (same restaurant, different ID format)
      if (uniqueRestaurantNames.length > 1) {
        // Different restaurant names = definitely different restaurants
        debugError('? CRITICAL ERROR: Cart contains items from multiple restaurants!', {
          restaurantIds: uniqueRestaurantIds,
          restaurantNames: uniqueRestaurantNames,
          cartItems: cart.map(item => ({
            id: item.id,
            name: item.name,
            restaurant: item.restaurant,
            restaurantId: item.restaurantId
          }))
        });

        // Automatically clean cart to keep items from the restaurant matching restaurantData
        if (finalRestaurantId && finalRestaurantName) {
          debugLog('?? Auto-cleaning cart to keep items from:', finalRestaurantName);
          cleanCartForRestaurant(finalRestaurantId, finalRestaurantName);
          toast.error('Cart contained items from different restaurants. Items from other restaurants have been removed.');
        } else {
          // If restaurantData is not available, keep items from first restaurant in cart
          const firstRestaurantId = cart[0]?.restaurantId;
          const firstRestaurantName = cart[0]?.restaurant;
          if (firstRestaurantId && firstRestaurantName) {
            debugLog('?? Auto-cleaning cart to keep items from first restaurant:', firstRestaurantName);
            cleanCartForRestaurant(firstRestaurantId, firstRestaurantName);
            toast.error('Cart contained items from different restaurants. Items from other restaurants have been removed.');
          } else {
            toast.error('Cart contains items from different restaurants. Please clear cart and try again.');
          }
        }

        setIsPlacingOrder(false);
        return;
      }

      // If restaurant names match but IDs differ, that's OK (same restaurant, different ID format)
      // But log a warning in development
      if (uniqueRestaurantIds.length > 1 && uniqueRestaurantNames.length === 1) {
        if (process.env.NODE_ENV === 'development') {
          debugWarn('?? Cart items have different restaurant IDs but same name. This is OK if IDs are in different formats.', {
            restaurantIds: uniqueRestaurantIds,
            restaurantName: uniqueRestaurantNames[0]
          });
        }
      }

      // Validate that cart items' restaurantId matches the restaurantData
      if (cartRestaurantIds.length > 0) {
        const cartRestaurantId = cartRestaurantIds[0];

        // Check if cart restaurantId matches restaurantData
        const restaurantIdMatches =
          cartRestaurantId === finalRestaurantId ||
          cartRestaurantId === restaurantData?._id?.toString() ||
          cartRestaurantId === restaurantData?.restaurantId;

        if (!restaurantIdMatches) {
          debugError('? CRITICAL ERROR: Cart restaurantId does not match restaurantData!', {
            cartRestaurantId: cartRestaurantId,
            finalRestaurantId: finalRestaurantId,
            restaurantDataId: restaurantData?._id?.toString(),
            restaurantDataRestaurantId: restaurantData?.restaurantId,
            restaurantDataName: restaurantData?.name,
            cartRestaurantName: cartRestaurantNames[0]
          });
          alert(`Error: Cart items belong to "${cartRestaurantNames[0] || 'Unknown Restaurant'}" but restaurant data doesn't match. Please refresh the page and try again.`);
          setIsPlacingOrder(false);
          return;
        }
      }

      // Validate restaurant name matches
      if (cartRestaurantNames.length > 0 && finalRestaurantName) {
        const cartRestaurantName = cartRestaurantNames[0];
        if (cartRestaurantName.toLowerCase().trim() !== finalRestaurantName.toLowerCase().trim()) {
          debugError('? CRITICAL ERROR: Restaurant name mismatch!', {
            cartRestaurantName: cartRestaurantName,
            finalRestaurantName: finalRestaurantName
          });
          alert(`Error: Cart items belong to "${cartRestaurantName}" but restaurant data shows "${finalRestaurantName}". Please refresh the page and try again.`);
          setIsPlacingOrder(false);
          return;
        }
      }

      // Log order details for debugging
      debugLog('? Order validation passed - Placing order with restaurant:', {
        restaurantId: finalRestaurantId,
        restaurantName: finalRestaurantName,
        restaurantDataId: restaurantData?._id,
        restaurantDataRestaurantId: restaurantData?.restaurantId,
        cartRestaurantId: cartRestaurantIds[0],
        cartRestaurantName: cartRestaurantNames[0],
        cartItemCount: cart.length
      });

      // FINAL VALIDATION: Double-check restaurantId before sending to backend
      const cartRestaurantId = cart[0]?.restaurantId;
      if (cartRestaurantId && cartRestaurantId !== finalRestaurantId &&
        cartRestaurantId !== restaurantData?._id?.toString() &&
        cartRestaurantId !== restaurantData?.restaurantId) {
        debugError('? CRITICAL: Final validation failed - restaurantId mismatch!', {
          cartRestaurantId: cartRestaurantId,
          finalRestaurantId: finalRestaurantId,
          restaurantDataId: restaurantData?._id?.toString(),
          restaurantDataRestaurantId: restaurantData?.restaurantId,
          cartRestaurantName: cart[0]?.restaurant,
          finalRestaurantName: finalRestaurantName
        });
        alert('Error: Restaurant information mismatch detected. Please refresh the page and try again.');
        setIsPlacingOrder(false);
        return;
      }

      const orderPayload = {
        items: orderItems,
        address: {
          ...defaultAddress,
          phone: recipientPhone || defaultAddress?.phone || "",
          name: recipientName,
          fullName: recipientName,
        },
        customerName: recipientName,
        customerPhone: recipientPhone || defaultAddress?.phone || "",
        restaurantId: finalRestaurantId,
        restaurantName: finalRestaurantName || undefined,
        pricing: orderPricing,
        note: "",
        restaurantNote: restaurantNote || "",
        sendCutlery: sendCutlery !== false,
        paymentMethod: selectedPaymentMethod,
        // `useZone()` can return `null`. Zod expects string/undefined, not null.
        zoneId: zoneId || undefined,
        scheduledAt: isScheduled ? new Date(`${scheduledDate}T${scheduledTime}:00`).toISOString() : undefined,
      };
      // Log final order details (including paymentMethod for COD debugging)
      debugLog('?? FINAL: Sending order to backend with:', {
        restaurantId: finalRestaurantId,
        restaurantName: finalRestaurantName,
        itemCount: orderItems.length,
        totalAmount: orderPricing.total,
        paymentMethod: orderPayload.paymentMethod
      });

      // Check wallet balance if wallet payment selected
      if (selectedPaymentMethod === "wallet" && walletBalance < total) {
        toast.error(`Insufficient wallet balance. Required: ${RUPEE_SYMBOL}${total.toFixed(0)}, Available: ${RUPEE_SYMBOL}${walletBalance.toFixed(0)}`)
        setIsPlacingOrder(false)
        return
      }

      // Check if any delivery partners are available online in the zone (for immediate orders)
      if (!isScheduled) {
        try {
          const availRes = await orderAPI.checkRiderAvailability({
            restaurantId: finalRestaurantId,
            zoneId: zoneId || defaultAddress?.zoneId || undefined,
          });
          if (availRes?.data?.data && availRes.data.data.available === false) {
            toast.error("All riders are busy, kindly try after some time");
            setIsPlacingOrder(false);
            return;
          }
        } catch (availErr) {
          const msg = availErr?.response?.data?.message || availErr?.message;
          if (msg && msg.toLowerCase().includes('busy')) {
            toast.error("All riders are busy, kindly try after some time");
            setIsPlacingOrder(false);
            return;
          }
        }
      }

      // Create order in backend
      const orderResponse = await orderAPI.createOrder(orderPayload)

      debugLog("? Order created successfully:", orderResponse.data)

      const { order, razorpay } = orderResponse.data.data

      // Cash flow: order placed without online payment
      if (selectedPaymentMethod === "cash") {
        toast.success("Order placed with Cash on Delivery")
        setPlacedOrderId(order?._id || order?.orderId || order?.id || null)
        setPlacedOrder(order || null)
        setOrderSuccessSavingsAmount(platformPricingSavings.totalSavings > 0 ? platformPricingSavings.totalSavings : 0)
        if (platformPricingSavings.totalSavings > 0) {
          setCongratssSavingsAmount(platformPricingSavings.totalSavings)
          setCongratssSavingsPercentage(platformPricingSavings.savingsPercentage)
          setCongratssSavingsItems(platformPricingSavings.items)
          setShowSavingsCongrats(true)
        } else {
          setShowOrderSuccess(true)
        }
        window.dispatchEvent(new CustomEvent('order-placed', { detail: { order } }))
        try { trackPurchase(order, total); } catch (_) {}
        clearCart()
        setRestaurantNote("")
        setShowRestaurantNoteInput(false)
        try {
          window.localStorage.removeItem(CART_ORDER_NOTE_STORAGE_KEY)
        } catch {
          // ignore
        }
        setIsPlacingOrder(false)
        return
      }

      // Wallet flow: order placed with wallet payment (already processed in backend)
      if (selectedPaymentMethod === "wallet") {
        toast.success("Order placed with Wallet payment")
        setPlacedOrderId(order?._id || order?.orderId || order?.id || null)
        setPlacedOrder(order || null)
        setOrderSuccessSavingsAmount(platformPricingSavings.totalSavings > 0 ? platformPricingSavings.totalSavings : 0)
        if (platformPricingSavings.totalSavings > 0) {
          setCongratssSavingsAmount(platformPricingSavings.totalSavings)
          setCongratssSavingsPercentage(platformPricingSavings.savingsPercentage)
          setCongratssSavingsItems(platformPricingSavings.items)
          setShowSavingsCongrats(true)
        } else {
          setShowOrderSuccess(true)
        }
        window.dispatchEvent(new CustomEvent('order-placed', { detail: { order } }))
        try { trackPurchase(order, total); } catch (_) {}
        clearCart()
        setRestaurantNote("")
        setShowRestaurantNoteInput(false)
        try {
          window.localStorage.removeItem(CART_ORDER_NOTE_STORAGE_KEY)
        } catch {
          // ignore
        }
        setIsPlacingOrder(false)
        // Refresh wallet balance
        try {
          const walletResponse = await userAPI.getWallet()
          if (walletResponse?.data?.success && walletResponse?.data?.data?.wallet) {
            setWalletBalance(walletResponse.data.data.wallet.spendableBalance ?? (walletResponse.data.data.wallet.balance || 0))
          }
        } catch (error) {
          debugError("Error refreshing wallet balance:", error)
        }
        return
      }

      if (!razorpay || !razorpay.orderId || !razorpay.key) {
        debugError("? Razorpay initialization failed:", { razorpay, order })
        throw new Error(razorpay ? "Razorpay payment gateway is not configured. Please contact support." : "Failed to initialize payment")
      }

      debugLog("?? Razorpay order created:", {
        orderId: razorpay.orderId,
        amount: razorpay.amount,
        currency: razorpay.currency,
        keyPresent: !!razorpay.key
      })

      // Get user info for Razorpay prefill
      const userInfo = userProfile || {}
      const userPhone = recipientPhone || userInfo.phone || defaultAddress?.phone || ""
      const userEmail = userInfo.email || ""
      const userName = recipientName || userInfo.name || ""

      // Format phone number (remove non-digits, take last 10 digits)
      const formattedPhone = userPhone.replace(/\D/g, "").slice(-10)

      debugLog("?? User info for payment:", {
        name: userName,
        email: userEmail,
        phone: formattedPhone
      })

      // Get company name for Razorpay
      const companyName = await getCompanyNameAsync()

      // Flag to prevent double-cancellation (Razorpay can fire both onError + onClose)
      let paymentHandled = false

      // Initialize Razorpay payment
      await initRazorpayPayment({
        key: razorpay.key,
        amount: razorpay.amount, // Already in paise from backend
        currency: razorpay.currency || 'INR',
        order_id: razorpay.orderId,
        name: companyName,
        description: `Order ${order._id || order.orderId} - ${RUPEE_SYMBOL}${(razorpay.amount / 100).toFixed(2)}`,
        prefill: {
          name: userName,
          email: userEmail,
          contact: formattedPhone
        },
        notes: {
          orderId: order._id || order.orderId,
          userId: userInfo.id || "",
          restaurantId: restaurantId || "unknown"
        },
        handler: async (response) => {
          paymentHandled = true
          try {
            debugLog("? Payment successful, verifying...", {
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id
            })

            // Verify payment with backend
            const verifyOrderId = order?._id || order?.id || order?.orderMongoId
            if (!verifyOrderId) {
              throw new Error("Unable to verify payment: missing order id from create-order response")
            }
            const verifyResponse = await orderAPI.verifyPayment({
              orderId: verifyOrderId,
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature
            })

            debugLog("? Payment verification response:", verifyResponse.data)

            if (verifyResponse.data.success) {
              // Payment successful
              debugLog("?? Order placed successfully:", {
                orderId: order._id || order.orderId,
                paymentId: verifyResponse.data.data?.payment?.paymentId
              })
              setPlacedOrderId(order._id || order.orderId)
              setPlacedOrder(order || null)
              setOrderSuccessSavingsAmount(platformPricingSavings.totalSavings > 0 ? platformPricingSavings.totalSavings : 0)
              if (platformPricingSavings.totalSavings > 0) {
                setCongratssSavingsAmount(platformPricingSavings.totalSavings)
                setCongratssSavingsPercentage(platformPricingSavings.savingsPercentage)
                setCongratssSavingsItems(platformPricingSavings.items)
                setShowSavingsCongrats(true)
              } else {
                setShowOrderSuccess(true)
              }
              window.dispatchEvent(new CustomEvent('order-placed', { detail: { order } }))
              try { trackPurchase(order, total); } catch (_) {}
              clearCart()
              setIsPlacingOrder(false)
            } else {
              throw new Error(verifyResponse.data.message || "Payment verification failed")
            }
          } catch (error) {
            debugError("? Payment verification error:", error)
            const errorMessage =
              error?.response?.data?.message ||
              error?.response?.data?.error?.message ||
              error?.response?.data?.errors?.[0]?.message ||
              error?.message ||
              "Payment verification failed. Please contact support."
            alert(errorMessage)
            setIsPlacingOrder(false)
          }
        },
        onError: async (error) => {
          if (paymentHandled) return
          paymentHandled = true
          debugError("? Razorpay payment error:", error)
          // Auto-cancel the unpaid order in backend
          const cancelOrderId = order?._id || order?.id || order?.orderMongoId
          if (cancelOrderId) {
            try {
              await orderAPI.cancelOrder(cancelOrderId, {
                reason: "Payment failed or was not completed"
              })
            } catch (cancelErr) {
              debugError("Failed to cancel unpaid order:", cancelErr)
            }
          }
          // Don't show alert for user cancellation
          if (error?.code !== 'PAYMENT_CANCELLED' && error?.message !== 'PAYMENT_CANCELLED') {
            const errorMessage = error?.description || error?.message || "Payment failed. Please try again."
            alert(errorMessage)
          } else {
            toast.info("Payment was cancelled. No order has been placed.")
          }
          setIsPlacingOrder(false)
        },
        onClose: async () => {
          if (paymentHandled) return
          paymentHandled = true
          debugLog("?? Payment modal closed by user")
          // Auto-cancel the unpaid order since user left without paying
          const cancelOrderId = order?._id || order?.id || order?.orderMongoId
          if (cancelOrderId) {
            try {
              await orderAPI.cancelOrder(cancelOrderId, {
                reason: "User closed payment gateway without paying"
              })
              toast.info("Payment was not completed. No order has been placed.")
            } catch (cancelErr) {
              debugError("Failed to cancel unpaid order:", cancelErr)
              toast.warning("Payment was not completed. If you see a pending order, please cancel it manually.")
            }
          }
          setIsPlacingOrder(false)
        }
      })
    } catch (error) {
      debugError("? Order creation error:", error)

      let errorMessage = "Failed to create order. Please try again."

      // Handle network errors
      if (error.code === 'ERR_NETWORK' || error.message === 'Network Error') {
        const backendUrl = API_BASE_URL.replace('/api', '');
        errorMessage = `Network Error: Cannot connect to backend server.\n\n` +
          `Expected backend URL: ${backendUrl}\n\n` +
          `Please check:\n` +
          `1. Backend server is running\n` +
          `2. Backend is accessible at ${backendUrl}\n` +
          `3. Check browser console (F12) for more details\n\n` +
          `If backend is not running, start it with:\n` +
          `cd Backend && npm start`

        debugError("?? Network Error Details:", {
          code: error.code,
          message: error.message,
          config: {
            url: error.config?.url,
            baseURL: error.config?.baseURL,
            fullUrl: error.config?.baseURL + error.config?.url,
            method: error.config?.method
          },
          backendUrl: backendUrl,
          apiBaseUrl: API_BASE_URL
        })

        // Backend disconnected - no health check (new backend in progress)
      }
      // Handle timeout errors
      else if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
        errorMessage = "Request timed out. The server is taking too long to respond. Please try again."
      }
      // Handle other axios errors
      else if (error.response) {
        // Server responded with error status
        errorMessage = error.response.data?.message || `Server error: ${error.response.status}`
      }
      // Handle other errors
      else if (error.message) {
        errorMessage = error.message
      }

      const isRiderBusy =
        errorMessage?.toLowerCase?.().includes('all riders are busy') ||
        error?.response?.data?.code === 'NO_RIDERS_AVAILABLE' ||
        error?.response?.data?.data?.reason === 'all_riders_busy' ||
        error?.response?.data?.data?.reason === 'no_online_riders';

      if (isRiderBusy) {
        toast.error("All riders are busy, kindly try after some time");
      } else {
        toast.error(errorMessage);
      }
      // Limit or balance changed since the cart was priced: show the new amount
      if (referralUsed > 0 && error?.response) setPricingTick((t) => t + 1)
      setIsPlacingOrder(false)
    }
  }

  const handleGoToOrders = () => {
    setShowOrderSuccess(false)
    setShowSavingsCongrats(false)
    setCongratssSavingsAmount(0)
    setCongratssSavingsPercentage(0)
    setCongratssSavingsItems([])
    setOrderSuccessSavingsAmount(0)
    navigate(`/user/orders/${placedOrderId}?confirmed=true`, {
      state: { order: placedOrder },
    })
  }

  // Empty cart state - but don't show if order success or placing order modal is active
  if (cart.length === 0 && !showOrderSuccess && !showPlacingOrder && !showSavingsCongrats) {
    return (
      <AnimatedPage className="min-h-screen bg-gray-50 dark:bg-[#0a0a0a]">
        <div className="bg-white dark:bg-[#1a1a1a] border-b dark:border-gray-800 sticky top-0 z-10">
          <div className="flex items-center gap-3 px-4 py-3">
            <Button 
              variant="ghost" 
              size="icon" 
              className="h-8 w-8 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
              onClick={handleBack}
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <span className="font-semibold text-gray-800 dark:text-white">Cart</span>
          </div>
        </div>
        <div className="flex flex-col items-center justify-center py-20 px-4">
          <div className="w-24 h-24 bg-gray-100 rounded-full flex items-center justify-center mb-4">
            <Utensils className="h-10 w-10 text-gray-400" />
          </div>
          <h2 className="text-lg font-semibold text-gray-800 dark:text-white mb-1">Your cart is empty</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mb-4 text-center">Add items from a restaurant to start a new order</p>
          <Link to="/user">
            <Button className="bg-primary hover:bg-secondary text-black">Browse Restaurants</Button>
          </Link>
        </div>
      </AnimatedPage>
    )
  }

  return (
    <div className="relative min-h-screen bg-slate-50 dark:bg-[#0a0a0a]">
      {/* Header - Sticky at top */}
      <div className="bg-white dark:bg-[#1a1a1a] border-b dark:border-gray-800 sticky top-0 z-20 flex-shrink-0">
        <div className="max-w-7xl mx-auto">
          <div className="flex items-center justify-between px-3 md:px-6 py-2 md:py-3">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <Button 
                variant="ghost" 
                size="icon" 
                className="h-7 w-7 md:h-8 md:w-8 flex-shrink-0 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
                onClick={handleBack}
              >
                <ArrowLeft className="h-4 w-4 md:h-5 md:w-5" />
              </Button>
              <div className="min-w-0">
                <p className="text-xs md:text-sm text-gray-500 dark:text-gray-400">{restaurantName}</p>
                <p className="text-sm md:text-base font-medium text-gray-800 dark:text-white truncate">
                  {restaurantData?.estimatedDeliveryTime || "10-15 mins"} to <span className="font-semibold">Location</span>
                  <span className="text-gray-400 dark:text-gray-500 ml-1 text-xs md:text-sm">{defaultAddress ? (formatFullAddress(defaultAddress) || defaultAddress?.formattedAddress || defaultAddress?.address || defaultAddress?.city || "Select address") : "Select address"}</span>
                </p>
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 md:h-8 md:w-8 flex-shrink-0"
              onClick={handleShare}
            >
              <Share2 className="h-4 w-4 md:h-5 md:w-5" />
            </Button>
          </div>
        </div>
      </div>

      {/* Scrollable Content Area */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden pb-44 md:pb-52">
        {/* Savings Banner */}
        {savings > 0 && (
          <div className="bg-blue-100 dark:bg-blue-900/20 px-4 md:px-6 py-2 md:py-3 flex-shrink-0">
            <div className="max-w-7xl mx-auto">
              <p className="text-sm md:text-base font-medium text-blue-800 dark:text-blue-200">
                Saved {RUPEE_SYMBOL}{savings} on this order
              </p>
            </div>
          </div>
        )}

        <div className="max-w-7xl mx-auto px-4 md:px-6 py-4 md:py-6">
          <div className="max-w-3xl mx-auto">
            {/* Main Cart Content */}
            <div className="space-y-2 md:space-y-4">
              {/* Cart Items */}
              <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-4 md:py-5 rounded-2xl md:rounded-3xl shadow-sm border border-slate-100 dark:border-gray-800">
                <div className="space-y-3 md:space-y-4">
                  <div className="space-y-6">
                    {cart.map((item, index) => {
                      const storedPrice = Number(item.price) || 0;
                      let originalDisplayPrice = Math.max(
                        storedPrice,
                        Number(item.originalPrice) || 0,
                      );
                      let displayPrice = storedPrice;
                      let bestDiscountAmount = 0;

                      // Older locally stored cart entries may not have originalPrice yet.
                      // Recalculate only for those entries; new entries already carry both prices.
                      if (originalDisplayPrice <= storedPrice && restaurantData?.itemDiscounts?.length > 0) {
                        const itemDiscountRule = restaurantData.itemDiscounts.find(
                          (rule) => String(rule.itemId) === String(item.itemId || item.id)
                        );
                        if (itemDiscountRule) {
                          const discountVal = Number(itemDiscountRule.discountValue) || 0;
                          if (discountVal > 0) {
                            if (itemDiscountRule.discountType === 'FLAT') {
                              bestDiscountAmount = Math.min(originalDisplayPrice, discountVal);
                            } else {
                              bestDiscountAmount = originalDisplayPrice * (discountVal / 100);
                            }
                          }
                        }
                      }

                      if (originalDisplayPrice <= storedPrice) {
                        const matchingRule = (restaurantData?.discountRules || []).find((rule) => {
                          const conditionValue = Number(rule.conditionValue);
                          return (
                            (rule.conditionType === 'PRICE_ABOVE' && originalDisplayPrice > conditionValue) ||
                            (rule.conditionType === 'PRICE_BELOW' && originalDisplayPrice < conditionValue)
                          );
                        });
                        if (matchingRule) {
                          bestDiscountAmount = Math.max(
                            bestDiscountAmount,
                            originalDisplayPrice * ((Number(matchingRule.discountValue) || 0) / 100),
                          );
                        }
                      }

                      if (originalDisplayPrice <= storedPrice && restaurantData?.discount > 0) {
                        const globalDiscountVal = Number(restaurantData.discount);
                        const globalDiscountAmount = originalDisplayPrice * (globalDiscountVal / 100);
                        if (globalDiscountAmount > bestDiscountAmount) {
                          bestDiscountAmount = globalDiscountAmount;
                        }
                      }

                      if (originalDisplayPrice <= storedPrice && bestDiscountAmount > 0) {
                        displayPrice = Math.max(0, originalDisplayPrice - bestDiscountAmount);
                      }

                      return (
                        <div key={item.id}>
                          <div className="flex items-center gap-4">
                          {/* Veg/Non-veg indicator */}
                          <div className={`w-4 h-4 border-2 ${item.isVeg === true || item.foodType === 'Veg' ? 'border-green-600' : 'border-red-600'} flex items-center justify-center flex-shrink-0 rounded-[2px]`}>
                            <div className={`w-2 h-2 rounded-full ${item.isVeg === true || item.foodType === 'Veg' ? 'bg-green-600' : 'bg-red-600'}`} />
                          </div>

                          <div className="flex-1 min-w-0 flex items-center gap-4">
                            {item.image && (
                              <div className="w-16 h-16 md:w-20 md:h-20 flex-shrink-0 rounded-2xl overflow-hidden shadow-sm border border-gray-100 dark:border-gray-800">
                                <img
                                  src={item.image}
                                  alt={item.name}
                                  className="w-full h-full object-cover transform hover:scale-110 transition-transform duration-700"
                                  onError={(e) => {
                                    e.target.style.display = 'none';
                                  }}
                                />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <h3 className="text-sm md:text-base font-bold text-gray-900 dark:text-gray-100 leading-tight truncate">{item.name}</h3>
                              {item.variantName ? (
                                <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400 mt-1 font-medium bg-gray-50 dark:bg-gray-800/50 w-fit px-2 py-0.5 rounded-full">
                                  {item.variantName}
                                </p>
                              ) : null}
                              {item.isCombo && Array.isArray(item.comboItems) && item.comboItems.length > 0 ? (
                                <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400 mt-1 line-clamp-2">
                                  <span className="font-semibold text-primary">Combo:</span>{" "}
                                  {item.comboItems.map((ci) => `${ci.quantity || 1} x ${ci.name}${ci.variantName ? ` (${ci.variantName})` : ""}`).join(", ")}
                                </p>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-2.5 flex-shrink-0">
                            <div className="flex items-center border border-primary/30 dark:border-primary/40 rounded-lg overflow-hidden bg-white dark:bg-gray-900 shadow-sm">
                              <button
                                onClick={() => updateQuantity(item.id, item.quantity - 1)}
                                className="px-2.5 py-1.5 hover:bg-primary/5 text-primary transition-colors"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="px-2 text-sm md:text-base font-black text-primary min-w-[28px] text-center">
                                {item.quantity}
                              </span>
                              <button
                                onClick={() => updateQuantity(item.id, item.quantity + 1)}
                                className="px-2.5 py-1.5 hover:bg-primary/5 text-primary transition-colors"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className="flex flex-col items-end text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                {originalDisplayPrice > displayPrice && (
                                  <p className="text-xs md:text-sm text-gray-400 line-through">
                                    {RUPEE_SYMBOL}{(originalDisplayPrice * (item.quantity || 1)).toFixed(0)}
                                  </p>
                                )}
                                <p className="text-sm md:text-base font-black text-gray-900 dark:text-gray-100">
                                  {RUPEE_SYMBOL}{(displayPrice * (item.quantity || 1)).toFixed(0)}
                                </p>
                              </div>
                              {originalDisplayPrice > displayPrice && (
                                <div className="mt-1 flex flex-col items-end">
                                  <span className="text-[10px] font-bold text-green-600 bg-green-50 border border-green-200 px-1 py-0.5 rounded uppercase">
                                    {Math.round(((originalDisplayPrice - displayPrice) / originalDisplayPrice) * 100)}% OFF
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                        {index < cart.length - 1 && (
                          <div className="mt-6 border-b border-gray-100 dark:border-gray-800/40 border-dashed" />
                        )}
                      </div>
                    )})}
                  </div>
                </div>

                {/* Add more items */}
                <button
                  onClick={handleBack}
                  className="flex items-center gap-2 mt-4 md:mt-6 text-primary dark:text-primary"
                >
                  <Plus className="h-4 w-4 md:h-5 md:w-5" />
                  <span className="text-sm md:text-base font-medium">Add more items</span>
                </button>
              </div>


              {/* Note & Cutlery */}
              <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-4 rounded-2xl shadow-sm border border-slate-100 dark:border-gray-800 flex flex-col sm:flex-row gap-3">
                <div className="flex-1 flex flex-col gap-2">
                  <button
                    onClick={() => setShowRestaurantNoteInput(!showRestaurantNoteInput)}
                    className="flex-1 flex items-center gap-2 px-3 md:px-4 py-2 md:py-3 border border-gray-200 dark:border-gray-700 rounded-lg md:rounded-xl text-sm md:text-base text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
                  >
                    <Utensils className="h-4 w-4 md:h-5 md:w-5" />
                    <span className="truncate">{restaurantNote || "Add note for restaurant"}</span>
                  </button>
                </div>
                <button
                  onClick={() => setSendCutlery(!sendCutlery)}
                  className={`flex items-center gap-2 px-3 md:px-4 py-2 md:py-3 border rounded-lg md:rounded-xl text-sm md:text-base h-full ${sendCutlery ? 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300' : 'border-primary dark:border-primary/50 text-primary dark:text-primary bg-[#7e386605] dark:bg-[#7e386610]'}`}
                >
                  <Utensils className="h-4 w-4 md:h-5 md:w-5" />
                  <span className="whitespace-nowrap">
                    {sendCutlery ? "Send cutlery" : "Don't send"}
                  </span>
                </button>
              </div>

              {/* Restaurant Note Input */}
              {showRestaurantNoteInput && (
                <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-3 md:py-4 rounded-lg md:rounded-xl border border-slate-100 dark:border-gray-800">
                  <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
                    Restaurant instructions
                  </p>
                  <textarea
                    value={restaurantNote}
                    onChange={(e) => setRestaurantNote(e.target.value)}
                    placeholder="Eg. Don't add onions, make it extra spicy, etc."
                     className="w-full border border-gray-200 dark:border-gray-700 rounded-lg md:rounded-xl p-3 md:p-4 text-sm md:text-base resize-none h-20 md:h-24 focus:outline-none focus:border-primary dark:focus:border-primary bg-white dark:bg-[#0a0a0a] text-gray-900 dark:text-gray-100"
                    maxLength={240}
                  />
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <p className="text-[11px] text-gray-500 dark:text-gray-400">
                      Note for restaurant.
                    </p>
                    <span className="text-[11px] text-gray-400 dark:text-gray-500 whitespace-nowrap">
                      {restaurantNote.length}/240
                    </span>
                  </div>
                </div>
              )}

              {/* Complete your meal section - Approved Addons */}
              {addons.length > 0 && (
                <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-5 rounded-2xl shadow-sm border border-slate-100 dark:border-gray-800">
                  <div className="flex items-center gap-2 md:gap-3 mb-3 md:mb-4">
                    <div className="w-6 h-6 md:w-8 md:h-8 bg-gray-100 dark:bg-gray-800 rounded flex items-center justify-center">
                       <Sparkles className="h-4 w-4 md:h-5 md:w-5 text-primary" />
                    </div>
                    <span className="text-sm md:text-base font-semibold text-gray-800 dark:text-gray-200">Complete your meal with</span>
                  </div>
                  {loadingAddons ? (
                    <div className="flex gap-3 md:gap-4 overflow-x-auto pb-2 -mx-4 md:-mx-6 px-4 md:px-6 scrollbar-hide">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="flex-shrink-0 w-28 md:w-36 animate-pulse">
                          <div className="w-full h-28 md:h-36 bg-gray-200 dark:bg-gray-700 rounded-lg md:rounded-xl" />
                          <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded mt-2" />
                          <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded mt-1 w-2/3" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex gap-3 md:gap-4 overflow-x-auto pb-2 -mx-4 md:-mx-6 px-4 md:px-6 scrollbar-hide">
                      {addons.map((addon) => (
                        <div key={addon.id} className="flex-shrink-0 w-28 md:w-36">
                          <div className="relative bg-gray-100 dark:bg-gray-800 rounded-lg md:rounded-xl overflow-hidden">
                            <img
                              src={addon.image || (addon.images && addon.images[0]) || "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=200&h=200&fit=crop"}
                              alt={addon.name}
                              className="w-full h-28 md:h-36 object-cover rounded-lg md:rounded-xl"
                              onError={(e) => {
                                e.target.onerror = null
                                e.target.src = "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=200&h=200&fit=crop"
                              }}
                            />
                            <div className="absolute top-1 md:top-2 left-1 md:left-2">
                              <div className="w-3.5 h-3.5 md:w-4 md:h-4 bg-white border border-green-600 flex items-center justify-center rounded">
                                <div className="w-1.5 h-1.5 md:w-2 md:h-2 rounded-full bg-green-600" />
                              </div>
                            </div>
                            <button
                              onClick={() => {
                                // Use restaurant info from existing cart items to ensure format consistency
                                const cartRestaurantId = cart[0]?.restaurantId || restaurantId;
                                const cartRestaurantName = cart[0]?.restaurant || restaurantName;

                                if (!cartRestaurantId || !cartRestaurantName) {
                                  debugError('? Cannot add addon: Missing restaurant information', {
                                    cartRestaurantId,
                                    cartRestaurantName,
                                    restaurantId,
                                    restaurantName,
                                    cartItem: cart[0]
                                  });
                                  toast.error('Restaurant information is missing. Please refresh the page.');
                                  return;
                                }

                                addToCart({
                                  id: addon.id,
                                  name: addon.name,
                                  price: addon.price,
                                  image: addon.image || (addon.images && addon.images[0]) || "",
                                  description: addon.description || "",
                                  isVeg: true,
                                  restaurant: cartRestaurantName,
                                  restaurantId: cartRestaurantId
                                });
                              }}
                               className="absolute bottom-1 md:bottom-2 right-1 md:right-2 w-6 h-6 md:w-7 md:h-7 bg-white border border-primary rounded flex items-center justify-center shadow-sm hover:bg-[#7e386605] dark:hover:bg-[#7e386610] transition-colors"
                            >
                               <Plus className="h-3.5 w-3.5 md:h-4 md:w-4 text-primary" />
                            </button>
                          </div>
                          <p className="text-xs md:text-sm font-medium text-gray-800 dark:text-gray-200 mt-1.5 md:mt-2 line-clamp-2 leading-tight">{addon.name}</p>
                          {addon.description && (
                            <p className="text-xs md:text-sm text-gray-500 dark:text-gray-400 mt-0.5 line-clamp-1">{addon.description}</p>
                          )}
                          <p className="text-xs md:text-sm text-gray-800 dark:text-gray-200 font-semibold mt-0.5">{RUPEE_SYMBOL}{addon.price}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Coupon Section */}
              <div className="bg-white dark:bg-[#1a1a1a] rounded-2xl overflow-hidden border border-slate-100 dark:border-gray-800 shadow-sm flex flex-col">
                {deliveryFee === 0 && (
                  <div className="px-4 py-3 md:px-6 md:py-4 border-b border-dashed border-gray-200 dark:border-gray-800 flex items-center gap-3 bg-[#f4fcf7] dark:bg-green-900/10">
                    <CheckCircle2 className="h-5 w-5 text-green-600 fill-green-600/20" />
                    <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">You saved {RUPEE_SYMBOL}{feeSettings.deliveryFee || 25} on delivery</span>
                  </div>
                )}

                {/* Applied Coupon View */}
                {appliedCoupon ? (
                  <div className="px-4 py-3 md:px-6 md:py-4 flex items-center justify-between">
                    <div className="flex items-start gap-3">
                       <Percent className="h-5 w-5 text-primary mt-0.5" />
                      <div>
                        <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">'{appliedCoupon.code}' applied</p>
                         <p className="text-xs text-primary font-medium mt-0.5">You saved {RUPEE_SYMBOL}{discount}</p>
                      </div>
                    </div>
                     <button onClick={handleRemoveCoupon} className="text-primary text-xs font-semibold px-2 hover:underline">REMOVE</button>
                  </div>
                ) : (
                  /* Available / Input View */
                  <div className="px-4 py-3 md:px-6 md:py-4 flex flex-col gap-3">
                    {loadingCoupons ? (
                      <p className="text-sm text-gray-500">Loading offers...</p>
                    ) : availableCoupons.length > 0 ? (
                      <div className="flex items-start justify-between w-full">
                        <div className="flex items-start gap-3 flex-1">
                          <Percent className="h-5 w-5 text-gray-700 dark:text-gray-300 mt-0.5" />
                          <div className="flex-1">
                            <p className="text-sm font-semibold text-gray-800 dark:text-gray-200 leading-tight mb-0.5">
                              {availableCoupons[0].discountDisplay || `Save ${RUPEE_SYMBOL}${availableCoupons[0].discount}`} with '{availableCoupons[0].code}'
                            </p>
                            {availableCoupons[0].customerGroup === "new" ? (
                               <p className="text-[11px] text-primary mb-1">First-time users only</p>
                            ) : subtotal < availableCoupons[0].minOrder ? (
                              <p className="text-xs text-blue-600 font-medium mb-1">Add items worth {RUPEE_SYMBOL}{(availableCoupons[0].minOrder - subtotal).toFixed(0)} more to unlock</p>
                            ) : null}

                            {availableCoupons.length > 1 && (
                               <button onClick={() => setShowCoupons(!showCoupons)} className="text-[11px] text-primary hover:underline flex items-center mt-1">
                                 View all coupons <ChevronRight className="h-3 w-3 ml-0.5" />
                               </button>
                            )}
                          </div>
                        </div>
                        <button
                           className="border border-primary text-primary dark:hover:bg-[#7e386610] rounded px-3 py-1.5 text-xs font-semibold uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed ml-2 shadow-sm"
                          onClick={() => handleApplyCoupon(availableCoupons[0])}
                          disabled={subtotal < availableCoupons[0].minOrder || (availableCoupons[0].customerGroup === "new" && userOrderCount > 0)}
                        >
                          APPLY
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-3">
                        <Percent className="h-5 w-5 text-gray-400" />
                        <p className="text-sm text-gray-500">No offers available</p>
                      </div>
                    )}

                    {/* Show All Coupons List */}
                    {showCoupons && !appliedCoupon && availableCoupons.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-dashed border-gray-200 dark:border-gray-800 space-y-4">
                        {/* Input for manual code */}
                        <div className="flex flex-col sm:flex-row gap-2 mb-4">
                          <input
                            type="text"
                            value={manualCouponCode}
                            onChange={(e) => setManualCouponCode(e.target.value.toUpperCase())}
                            placeholder="Enter coupon code"
                             className="flex-1 h-9 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-[#0a0a0a] px-3 text-sm text-gray-800 dark:text-gray-200 focus:outline-none focus:border-primary"
                          />
                          <button
                             className="bg-white dark:bg-[#1a1a1a] border border-primary text-primary rounded px-4 h-9 text-xs font-semibold uppercase hover:bg-[#7e386605] dark:hover:bg-[#7e386610]"
                            onClick={handleApplyCouponCode}
                          >
                            APPLY
                          </button>
                        </div>
                        {availableCoupons.slice(1).map((coupon) => (
                          <div key={coupon.code} className="flex items-start justify-between">
                            <div className="flex items-start gap-3 flex-1">
                              <Percent className="h-5 w-5 text-gray-700 dark:text-gray-300 mt-0.5 opacity-50" />
                              <div className="flex-1">
                                <p className="text-sm font-semibold text-gray-800 dark:text-gray-200 leading-tight mb-0.5">
                                  {coupon.discountDisplay || `Save ${RUPEE_SYMBOL}${coupon.discount}`} with '{coupon.code}'
                                </p>
                                {coupon.customerGroup === "new" ? (
                                   <p className="text-[11px] text-primary mb-1">First-time users only</p>
                                ) : subtotal < coupon.minOrder ? (
                                  <p className="text-xs text-blue-600 font-medium mb-1 line-clamp-1">Add items worth {RUPEE_SYMBOL}{(coupon.minOrder - subtotal).toFixed(0)} more to unlock</p>
                                ) : (
                                  <p className="text-xs text-gray-500 mb-1 line-clamp-1">{coupon.description}</p>
                                )}
                              </div>
                            </div>
                            <button
                              className="border border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-400 rounded px-3 py-1.5 text-xs font-semibold uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed ml-2"
                              onClick={() => handleApplyCoupon(coupon)}
                              disabled={subtotal < coupon.minOrder || (coupon.customerGroup === "new" && userOrderCount > 0)}
                            >
                              APPLY
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Referral money */}
              {showReferral && (
                <label className={`bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-4 rounded-2xl shadow-sm border border-slate-100 dark:border-gray-800 flex items-center gap-3 md:gap-4 ${referralUsable > 0 ? "cursor-pointer" : ""}`}>
                  <Wallet className="h-5 w-5 text-green-600 shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-semibold text-gray-800 dark:text-gray-200">
                      {referralUsed > 0
                        ? `${RUPEE_SYMBOL}${referralUsed} referral money applied`
                        : referralUsable > 0
                          ? `Use ${RUPEE_SYMBOL}${referralUsable} referral money`
                          : "Referral money"}
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      Balance {RUPEE_SYMBOL}{referral.balance} • {referralUsable > 0
                        ? `Up to ${referral.maxUsagePercent}% of each order`
                        : `Add more items to use it (up to ${referral.maxUsagePercent}% of the order)`}
                    </span>
                  </span>
                  {referralUsable > 0 && (
                    <input
                      type="checkbox"
                      checked={useReferral}
                      onChange={(e) => setUseReferral(e.target.checked)}
                      className="h-5 w-5 accent-green-600 shrink-0"
                    />
                  )}
                </label>
              )}

              {/* Delivery Time */}
              <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-5 rounded-2xl shadow-sm border border-slate-100 dark:border-gray-800">
                <div className="flex items-start gap-3 md:gap-4">
                  <div className="mt-0.5">
                    <Zap className="h-5 w-5 text-green-600 fill-green-600/20" />
                  </div>
                  <div className="flex-1">
                    <p className="text-base text-gray-800 dark:text-gray-200">
                      Delivery in <span className="text-green-600 font-bold">{restaurantData?.estimatedDeliveryTime || "15-20 mins"}</span>
                    </p>
                    <p className="text-sm text-gray-600 dark:text-gray-400 mt-1 flex items-center gap-1">
                      Want this later?
                      <button onClick={() => {
                        const next = !isScheduled
                        setIsScheduled(next)
                        if (next && !scheduledDate) {
                          // Auto-set today's date so time slots populate immediately
                          const now = new Date()
                          const todayStr = new Date(now.getTime() - (now.getTimezoneOffset() * 60000)).toISOString().split('T')[0]
                          setScheduledDate(todayStr)
                        }
                      }} className="border-b border-dashed border-gray-500 font-medium outline-none">
                        {isScheduled ? "Cancel schedule" : "Schedule it"}
                      </button>
                    </p>
                  </div>
                </div>

                {isScheduled && (
                  <div className="mt-5 flex flex-col sm:flex-row gap-3 pt-3 border-t border-gray-100 dark:border-gray-800">
                    <div className="flex-1">
                      <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Date (Up to Tomorrow)</label>
                      <input
                        type="date"
                        min={new Date().toLocaleDateString('en-CA')}
                        max={new Date(Date.now() + 86400000).toLocaleDateString('en-CA')}
                        value={scheduledDate}
                        onChange={(e) => setScheduledDate(e.target.value)}
                        className="w-full text-sm p-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-[#0a0a0a] text-gray-800 dark:text-gray-200 focus:outline-none focus:border-primary"
                      />
                    </div>
                    <div className="flex-1">
                      <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Time</label>
                      {availableTimeSlots.length > 0 ? (
                        <div className="relative">
                          <select
                            value={scheduledTime}
                            onChange={(e) => setScheduledTime(e.target.value)}
                             className="w-full text-sm p-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-[#0a0a0a] text-gray-800 dark:text-gray-200 focus:outline-none focus:border-primary appearance-none pr-8"
                          >
                            {availableTimeSlots.map(slot => (
                              <option key={slot.value} value={slot.value}>{slot.label}</option>
                            ))}
                          </select>
                          <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-500 pointer-events-none" />
                        </div>
                      ) : (
                        <div className="w-full text-sm p-2 bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 rounded-md text-center border border-gray-200 dark:border-gray-700">
                          {scheduledDate ? "No slots available" : "Select date first"}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Delivery Address */}
              <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-5 rounded-2xl shadow-sm border border-slate-100 dark:border-gray-800">
                <div className="flex items-start justify-between w-full text-left">
                  <div className="flex items-start gap-4 flex-1">
                     <div className="bg-[#7e386605] dark:bg-[#7e386610] p-2 rounded-xl mt-0.5">
                       <MapPin className="h-5 w-5 text-primary" />
                     </div>
                    <div className="flex-1">
                        <div className="flex flex-col">
                          <p className="text-sm md:text-base text-gray-800 dark:text-gray-200">
                            Delivery at{" "}
                            <span className="font-semibold">
                              {deliveryAddressMode === "current" ? "Current location" : "Location"}
                            </span>
                          </p>
                          {deliveryAddressMode === "current" ? (
                            <div className="mt-1">
                              {currentLocationLoading || !currentLocationAddress ? (
                                <p className="text-xs md:text-sm text-gray-500 dark:text-gray-400 animate-pulse">
                                  Finding your current address...
                                </p>
                              ) : (
                                <p className="text-xs md:text-sm text-gray-500 dark:text-gray-400 line-clamp-2">
                                  {formatFullAddress(currentLocationAddress) ||
                                    currentLocationAddress?.formattedAddress ||
                                    currentLocationAddress?.address ||
                                    "Add delivery address"}
                                </p>
                              )}
                              <div className="mt-1 flex items-center gap-2">
                                 <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] md:text-[11px] font-semibold bg-[#7e386605] text-primary dark:bg-[#7e386610] dark:text-primary border border-primary/30">
                                   GPS enabled
                                 </span>
                              </div>
                            </div>
                          ) : (
                            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1 line-clamp-2 pr-4">
                              {defaultAddress ? (formatFullAddress(defaultAddress) || defaultAddress?.formattedAddress || defaultAddress?.address || "Add delivery address") : "Add delivery address"}
                            </p>
                          )}
                        </div>
                        {!hasSavedAddress && (
                           <p className="text-sm text-primary mt-2 font-medium">
                             Select a delivery location to continue
                           </p>
                        )}
                        {hasSavedAddress && !isCurrentAddressDeliverable && (
                          <div className="mt-3 p-3 bg-red-50 dark:bg-red-950/30 border border-red-300 dark:border-red-800 rounded-xl flex items-start gap-2.5">
                            <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-bold text-red-600 dark:text-red-400">
                                Unable to deliver to this address
                              </p>
                              <p className="text-xs font-normal text-red-600/90 dark:text-red-400/90 mt-0.5">
                                {currentAddressDeliverability.reason || "This restaurant cannot deliver to this address because it is outside their delivery zone. Please choose a nearby address."}
                              </p>
                            </div>
                          </div>
                        )}
                        {/* Address Selection Buttons */}
                        <div className="flex flex-wrap gap-2 mt-3">
                          {["Home", "Work", "Other"].map((label) => {
                            const normalizedLabel = normalizeAddressLabel(label)
                            const matchingAddr = addresses.find(addr => normalizeAddressLabel(addr.label) === normalizedLabel)
                            const addressExists = Boolean(matchingAddr)
                            const addrDeliverability = matchingAddr && restaurantData
                              ? (addressDeliverabilityMap.get(getAddressId(matchingAddr)) || checkAddressDeliverability(matchingAddr, restaurantData))
                              : { isDeliverable: true }
                            const isDeliverable = addressExists && addrDeliverability.isDeliverable

                            return (
                              <button
                                key={label}
                                onClick={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  if (!addressExists) {
                                    toast.error(`No ${label} address found. Please add an address first.`)
                                    return
                                  }
                                  handleSelectAddressByLabel(label)
                                }}
                                disabled={!addressExists}
                                className={`text-xs px-3.5 py-1.5 rounded-full font-semibold transition-all ${
                                  !addressExists
                                    ? 'bg-gray-50 text-gray-400 border border-gray-100 cursor-not-allowed dark:bg-gray-900'
                                    : !isDeliverable
                                      ? 'bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 dark:bg-red-950/20 dark:border-red-900/30'
                                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-gray-800 dark:text-gray-300'
                                  }`}
                              >
                                {label}{addressExists && !isDeliverable ? " (Unable to deliver)" : ""}
                              </button>
                            )
                          })}
                        </div>
                        {addresses.length > 0 && (
                          <div className="mt-4 space-y-3">
                            {addresses.map((address) => {
                              const addressId = getAddressId(address)
                              const isSelected = addressId && addressId === selectedAddressId
                              const deliverability = addressDeliverabilityMap.get(addressId) || checkAddressDeliverability(address, restaurantData)
                              const isDeliverable = deliverability.isDeliverable

                              return (
                                <div key={addressId || `${address.label}-${address.street}-${address.city}`} className="relative">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.preventDefault()
                                      e.stopPropagation()
                                      handleSelectSavedAddress(address)
                                    }}
                                    className={`w-full text-left rounded-xl border-2 p-3 transition-colors cursor-pointer ${
                                      isSelected && !isDeliverable
                                        ? "border-red-500 bg-red-50/30 dark:bg-red-950/20 shadow-sm"
                                        : isSelected
                                          ? "border-primary bg-[#7e386605] dark:bg-primary/5 shadow-sm"
                                          : !isDeliverable
                                            ? "border-red-200/70 bg-red-50/10 dark:border-red-900/30 hover:border-red-300"
                                            : "border-slate-100 dark:border-gray-800 hover:border-slate-200"
                                    }`}
                                  >
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2">
                                          <p className="text-sm font-bold text-gray-900 dark:text-gray-100">
                                            {getDisplayAddressLabel(address.label)}
                                          </p>
                                          {!isDeliverable && (
                                            <span className="text-[10px] bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 px-2 py-0.5 rounded font-bold whitespace-nowrap">
                                              Unable to deliver
                                            </span>
                                          )}
                                        </div>
                                        <p className="text-xs text-gray-500 dark:text-gray-400 line-clamp-2 mt-1">
                                          {formatFullAddress(address) || address.address || "Address details"}
                                        </p>
                                        {!isDeliverable && (
                                          <p className="text-[11px] text-red-500 dark:text-red-400 font-medium mt-1.5 flex items-center gap-1">
                                            <span>⚠️ Unable to deliver here {deliverability.distanceKm ? `(${deliverability.distanceKm.toFixed(0)} km away)` : "(Out of delivery area)"}</span>
                                          </p>
                                        )}
                                      </div>
                                      {isSelected && (
                                        <span className={`text-[10px] text-white px-2 py-0.5 rounded uppercase font-bold tracking-wider whitespace-nowrap ${
                                          isDeliverable ? "bg-primary" : "bg-red-600"
                                        }`}>
                                          Selected
                                        </span>
                                      )}
                                    </div>
                                  </button>
                                </div>
                              )
                            })}
                          </div>
                        )}
                    </div>
                  </div>
                  <button
                    type="button"
                     onClick={openLocationSelector}
                     className="p-2 text-primary bg-[#7e386605] rounded-full hover:bg-[#7e386610] transition-colors dark:bg-[#7e386615] dark:hover:bg-[#7e386620]"
                     aria-label="Open location selector"
                   >
                     <ChevronRight className="h-5 w-5" />
                   </button>
                </div>
              </div>

              {/* Contact */}
              <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-4 rounded-2xl shadow-sm border border-slate-100 dark:border-gray-800">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 md:gap-4 flex-1 min-w-0">
                    <Phone className="h-4 w-4 md:h-5 md:w-5 text-gray-500 dark:text-gray-400 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm md:text-base text-gray-800 dark:text-gray-200 font-medium">
                        {recipientName}, <span className="font-semibold">{recipientPhone || "+91-XXXXXXXXXX"}</span>
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                        Order recipient details
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsEditingRecipient((prev) => !prev)}
                     className="text-primary text-xs md:text-sm font-semibold whitespace-nowrap"
                  >
                    {isEditingRecipient ? "Done" : "Change"}
                  </button>
                </div>

                {isEditingRecipient && (
                  <div className="mt-4 pt-4 border-t border-dashed border-gray-200 dark:border-gray-800 space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
                        Name
                      </label>
                      <input
                        type="text"
                        value={recipientDetails.name}
                        onChange={(e) =>
                          setRecipientDetails((prev) => ({
                            ...prev,
                            name: e.target.value,
                          }))
                        }
                        placeholder="Enter recipient name"
                         className="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#111111] px-3 py-2.5 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:border-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
                        Phone Number
                      </label>
                      <input
                        type="tel"
                        value={recipientDetails.phone}
                        onChange={(e) =>
                          setRecipientDetails((prev) => ({
                            ...prev,
                            phone: sanitizeRecipientPhone(e.target.value),
                          }))
                        }
                        placeholder="Enter recipient phone"
                         className="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#111111] px-3 py-2.5 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:border-primary"
                      />
                    </div>
                    <p className="text-[11px] text-gray-500 dark:text-gray-400">
                      Agar aap kisi aur ke liye order kar rahe ho, to yahan uska naam aur phone save kar do.
                    </p>
                  </div>
                )}
              </div>

              {/* Tip your delivery partner */}
              <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-4 rounded-2xl shadow-sm border border-slate-100 dark:border-gray-800 space-y-3">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-rose-50 dark:bg-rose-950/40 text-rose-500 rounded-xl">
                    <Heart className="w-5 h-5 fill-rose-500" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                      Tip your delivery partner
                    </h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      100% of your tip goes directly to your delivery partner
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap pt-1">
                  {[10, 20, 30, 50].map((amount) => {
                    const isSelected = deliveryTip === amount;
                    return (
                      <button
                        key={amount}
                        type="button"
                        onClick={() => {
                          setDeliveryTip(isSelected ? 0 : amount);
                          setShowCustomTip(false);
                        }}
                        className={`px-3.5 py-1.5 rounded-full text-xs font-bold border transition-all ${
                          isSelected
                            ? "bg-orange-500 text-white border-orange-500 shadow-sm"
                            : "bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-orange-300"
                        }`}
                      >
                        {RUPEE_SYMBOL}{amount}
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => setShowCustomTip(!showCustomTip)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-bold border transition-all ${
                      showCustomTip || (deliveryTip > 0 && ![10, 20, 30, 50].includes(deliveryTip))
                        ? "bg-primary text-white border-primary shadow-sm"
                        : "bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-primary/40"
                    }`}
                  >
                    {deliveryTip > 0 && ![10, 20, 30, 50].includes(deliveryTip)
                      ? `${RUPEE_SYMBOL}${deliveryTip} (Custom)`
                      : "Custom"}
                  </button>

                  {deliveryTip > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeliveryTip(0);
                        setCustomTipInput("");
                        setShowCustomTip(false);
                      }}
                      className="text-xs text-rose-500 font-semibold hover:underline ml-auto"
                    >
                      Clear Tip
                    </button>
                  )}
                </div>

                {showCustomTip && (
                  <div className="flex items-center gap-2 pt-1">
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-gray-500">
                        {RUPEE_SYMBOL}
                      </span>
                      <input
                        type="number"
                        min="1"
                        max="1000"
                        placeholder="Enter tip amount"
                        value={customTipInput}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCustomTipInput(val);
                          const num = Math.max(0, parseInt(val, 10) || 0);
                          setDeliveryTip(num);
                        }}
                        className="w-full pl-7 pr-3 py-1.5 text-xs rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-primary"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowCustomTip(false)}
                      className="px-3 py-1.5 text-xs font-bold rounded-xl bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300"
                    >
                      Done
                    </button>
                  </div>
                )}
              </div>

              {/* Bill Details */}
              <div className="bg-white dark:bg-[#1a1a1a] px-4 md:px-6 py-5 rounded-2xl shadow-sm border border-slate-100 dark:border-gray-800">
                <button
                  onClick={() => setShowBillDetails(!showBillDetails)}
                  className="flex items-center justify-between w-full"
                >
                  <div className="flex items-center gap-3 md:gap-4">
                    <FileText className="h-5 w-5 text-gray-500 dark:text-gray-400" />
                    <div className="text-left">
                      <div className="flex items-center gap-2 flex-wrap mb-0.5">
                        <span className="text-base text-green-600 dark:text-green-500 font-bold tracking-wide">To Pay</span>
                        {platformPricingSavings.hasPlatformPricing && (
                          <span className="text-base text-gray-400 dark:text-gray-500 line-through font-medium">
                            {RUPEE_SYMBOL}{platformPricingSavings.totalPlatformPriceWithGst.toFixed(2)}
                          </span>
                        )}
                        <span className="text-base font-bold text-green-600 dark:text-green-500">
                          {RUPEE_SYMBOL}{total.toFixed(2)}
                        </span>
                      </div>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Incl. taxes and charges</p>
                    </div>
                  </div>
                  <ChevronRight className={`h-5 w-5 text-gray-400 transition-transform ${showBillDetails ? 'rotate-90' : ''}`} />
                </button>

                {showBillDetails && (
                  <div className="mt-4 pt-4 border-t border-dashed border-gray-200 dark:border-gray-800 space-y-3">
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600 dark:text-gray-400">Item Total</span>
                      <span className="text-gray-800 dark:text-gray-200 font-medium">{RUPEE_SYMBOL}{subtotal.toFixed(2)}</span>
                    </div>

                    {cashlessSavings > 0 && !isCodSelected && (
                      <div className="flex justify-between text-xs text-emerald-600 dark:text-emerald-400 font-semibold bg-emerald-50 dark:bg-emerald-950/30 px-2.5 py-1.5 rounded-lg border border-emerald-200/50">
                        <span className="flex items-center gap-1">
                          <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                          Online payment price applied
                        </span>
                        <span>You save {RUPEE_SYMBOL}{cashlessSavings.toFixed(2)}</span>
                      </div>
                    )}

                    {cashlessSavings > 0 && isCodSelected && !isOnlineHidden && (
                      <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/60 text-xs text-amber-800 dark:text-amber-300 flex items-center justify-between">
                        <span>💡 Save {RUPEE_SYMBOL}{Number.isInteger(cashlessSavings) ? cashlessSavings : cashlessSavings.toFixed(2)} with Cashless Payment</span>
                        <button
                          type="button"
                          onClick={() => setSelectedPaymentMethod("razorpay")}
                          className="font-bold underline text-primary"
                        >
                          Pay Online
                        </button>
                      </div>
                    )}

                    {deliveryTip > 0 && (
                      <div className="flex justify-between text-sm py-0.5">
                        <span className="text-gray-600 dark:text-gray-400 flex items-center gap-1.5">
                          <Heart className="w-3.5 h-3.5 text-rose-500 fill-rose-500" />
                          Delivery Partner Tip
                        </span>
                        <span className="text-gray-800 dark:text-gray-200 font-medium">
                          {RUPEE_SYMBOL}{Number(deliveryTip).toFixed(2)}
                        </span>
                      </div>
                    )}

                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600 dark:text-gray-400">Delivery Fee</span>
                       <span className={deliveryFee === 0 ? "text-primary font-medium" : "text-gray-800 dark:text-gray-200 font-medium"}>
                         {deliveryFee === 0 ? "FREE" : `${RUPEE_SYMBOL}${deliveryFee.toFixed(2)}`}
                       </span>
                    </div>
                    {deliveryFeeBreakdownText && (
                      <div className="text-[11px] text-gray-500 dark:text-gray-400 -mt-1.5 ml-1 border-l-2 border-gray-100 pl-2">
                        {deliveryFeeBreakdownText}
                      </div>
                    )}
                    {Number((pricing?.freeDeliveryUpTo ?? feeSettings.freeDeliveryUpTo) || 0) > 0 && (
                      <div className="-mt-1.5">
                        <div className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-primary/10 via-primary/20 to-primary/10 text-primary border border-primary/25 px-2.5 py-1 text-[11px] font-semibold shadow-sm animate-pulse">
                          <Sparkles className="h-3 w-3" />
                          <span>Free delivery at</span>
                          <span className="text-secondary">
                            {RUPEE_SYMBOL}{Number((pricing?.freeDeliveryUpTo ?? feeSettings.freeDeliveryUpTo) || 0).toFixed(0)}+
                          </span>
                        </div>
                      </div>
                    )}
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600 dark:text-gray-400">Platform Fee</span>
                      <span className="text-gray-800 dark:text-gray-200 font-medium">{RUPEE_SYMBOL}{platformFee.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600 dark:text-gray-400">Packaging Charges</span>
                      <span className="text-gray-800 dark:text-gray-200 font-medium">{RUPEE_SYMBOL}{packagingFee.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span 
                        className="text-gray-600 dark:text-gray-400 border-b border-dashed border-gray-400 cursor-pointer"
                        onClick={() => setShowGstModal(true)}
                      >
                        GST
                      </span>
                      <span className="text-gray-800 dark:text-gray-200 font-medium">{RUPEE_SYMBOL}{gstCharges.toFixed(2)}</span>
                    </div>
                    {couponDiscount > 0 && (
                       <div className="flex justify-between text-sm text-primary font-medium">
                         <span>Coupon Discount</span>
                         <span>-{RUPEE_SYMBOL}{couponDiscount.toFixed(2)}</span>
                       </div>
                    )}
                    {referralUsed > 0 && (
                      <div className="flex justify-between text-sm text-green-600 font-medium">
                        <span>Referral Money Used</span>
                        <span>-{RUPEE_SYMBOL}{referralUsed.toFixed(2)}</span>
                      </div>
                    )}

                    {/* Platform Pricing Comparison - Bottom */}
                    {platformPricingSavings.hasPlatformPricing && (
                      <div className="rounded-lg bg-gradient-to-r from-primary/5 via-primary/12 to-primary/5 dark:from-primary/10 dark:via-primary/15 dark:to-primary/10 border border-primary/20 p-3 space-y-2 mt-2 shadow-sm animate-pulse">
                        <div className="flex items-center justify-between text-sm">
                          <div className="flex items-center gap-2">
                            <Sparkles className="h-4 w-4 text-primary" />
                            <span className="font-semibold text-primary">Other platform total</span>
                          </div>
                          <span className="text-gray-700 dark:text-gray-300 font-medium">{RUPEE_SYMBOL}{platformPricingSavings.totalPlatformPrice.toFixed(2)}</span>
                        </div>
                        <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-400">
                          <span>GST on other platforms</span>
                          <span className="font-medium">{RUPEE_SYMBOL}{platformPricingSavings.totalPlatformGst.toFixed(2)}</span>
                        </div>
                        <div className="flex items-center justify-between text-sm font-semibold text-gray-800 dark:text-gray-200">
                          <span>Other platform total (incl. GST)</span>
                          <span>{RUPEE_SYMBOL}{platformPricingSavings.totalPlatformPriceWithGst.toFixed(2)}</span>
                        </div>
                        {platformPricingSavings.items.length > 0 && (
                          <div className="text-xs text-gray-600 dark:text-gray-400 space-y-1 border-t border-primary/15 pt-2">
                            {platformPricingSavings.items.slice(0, 2).map((item, idx) => (
                              <div key={idx} className="flex justify-between">
                                <span>{item.name} x{item.quantity}</span>
                                <span className="font-medium text-primary">-{RUPEE_SYMBOL}{item.savings.toFixed(0)}</span>
                              </div>
                            ))}
                            {platformPricingSavings.items.length > 2 && (
                              <div className="text-center font-semibold text-primary">
                                +{platformPricingSavings.items.length - 2} more items
                              </div>
                            )}
                          </div>
                        )}
                        <div className="flex items-center justify-between text-xs font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/50 rounded px-2.5 py-1.5 -mx-3 -mb-3">
                          <span>You save approx</span>
                          <span>{RUPEE_SYMBOL}{platformPricingSavings.totalSavings.toFixed(0)} ({platformPricingSavings.savingsPercentage}%)</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Cancellation Policy */}
              <div className="bg-gray-50 dark:bg-[#1a1a1a]/30 px-4 md:px-6 py-4 rounded-2xl text-left">
                <h3 className="text-[15px] font-bold text-gray-400 dark:text-gray-500 mb-0.5 tracking-tight">
                  Cancellation policy:
                </h3>
                <p className="text-[13px] text-gray-400 dark:text-gray-500 leading-snug tracking-tight">
                  Please double-check your order and address details.<br />
                  Orders are non-refundable once placed.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Sticky - Place Order */}
      <div
        className="bg-white dark:bg-[#1a1a1a] border-t dark:border-gray-800 shadow-lg z-30 flex-shrink-0 fixed bottom-0 left-0 right-0"
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      >
        <div className="max-w-7xl mx-auto px-4 md:px-6 py-3 md:py-4">
          <div className="w-full max-w-lg mx-auto space-y-3">
            {/* Pay Using - Slim Pro UI */}
            <div
              className="flex items-center justify-between p-2 bg-gray-50 dark:bg-[#222222] rounded-xl border border-gray-100 dark:border-gray-800 cursor-pointer hover:bg-gray-100 dark:hover:bg-[#282828] active:scale-[0.98] transition-all duration-200 shadow-sm"
              onClick={() => { setShowPaymentSheet(true); try { trackInitiateCheckout(total, cart); } catch (_) {} }}
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-[#7e386610] dark:bg-[#7e386620] flex items-center justify-center flex-shrink-0">
                  {selectedPaymentMethod === "wallet" ? (
                    <Wallet className="h-5 w-5 text-primary" />
                  ) : selectedPaymentMethod === "razorpay" ? (
                    <Zap className="h-5 w-5 text-primary" />
                  ) : (
                    <Banknote className="h-5 w-5 text-primary" />
                  )}
                </div>
                <div className="leading-tight">
                  <p className="text-[10px] uppercase tracking-wider text-gray-500 dark:text-gray-400 font-bold opacity-80">
                    PAYING WITH
                  </p>
                  <div className="flex items-center gap-1.5">
                    <p className="text-sm font-bold text-gray-800 dark:text-gray-100">
                      {selectedPaymentLabel}
                    </p>
                    {selectedPaymentMethod === "wallet" && (
                      <p className="text-[10px] text-green-600 dark:text-green-400 font-bold bg-green-50 dark:bg-green-900/20 px-1 rounded">
                        {RUPEE_SYMBOL}{walletBalance.toFixed(0)}
                      </p>
                    )}
                  </div>
                </div>
              </div>

               <div className="flex items-center gap-0.5 text-orange-600 dark:text-orange-400 font-bold text-[11px] uppercase tracking-widest bg-orange-50 dark:bg-orange-950/30 px-2.5 py-1 rounded-lg">
                CHANGE <ChevronRight className="h-3.5 w-3.5" />
              </div>
            </div>

            {/* Place Order Button */}
            <button
              onClick={handlePlaceOrder}
              disabled={isPlacingOrder || (selectedPaymentMethod === "wallet" && walletBalance < total)}
              className="w-full bg-orange-500 hover:bg-orange-600 text-white px-6 h-12 md:h-14 rounded-2xl font-bold shadow-lg shadow-orange-500/30 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between transition-transform active:scale-[0.98]"
            >
              {(selectedPaymentMethod === "razorpay" || selectedPaymentMethod === "wallet" || selectedPaymentMethod === "cash") && (
                <div className="text-left flex flex-col justify-center border-r-[1.5px] border-white/20 pr-4">
                  <span className="text-xs md:text-sm font-semibold text-white/90">{RUPEE_SYMBOL}{total.toFixed(2)}</span>
                  <span className="text-[9px] md:text-[10px] uppercase font-bold tracking-wider text-white/80 mt-[-2px]">Total</span>
                </div>
              )}
              <div className="flex items-center gap-1 mx-auto text-sm md:text-lg tracking-wide">
                {isPlacingOrder
                  ? "Processing..."
                  : !hasSavedAddress
                    ? "Select Address"
                    : "Place Order"}
                <div className="flex align-center h-full">
                  <ChevronRight className="h-4 w-4 md:h-5 md:w-5" />
                </div>
              </div>
            </button>
          </div>
        </div>
      </div>

          {/* Placing Order Modal */}
          {showPlacingOrder && (
            <div className="fixed inset-0 z-[60] h-screen w-screen overflow-hidden">
              {/* Backdrop */}
              <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />

              {/* Modal Sheet */}
              <div
                className="absolute bottom-0 left-0 right-0 bg-white rounded-t-3xl shadow-2xl overflow-hidden"
                style={{ animation: 'slideUpModal 0.4s cubic-bezier(0.16, 1, 0.3, 1)' }}
              >
                <div className="px-6 py-8">
                  {/* Title */}
                  <h2 className="text-2xl font-bold text-gray-900 mb-6">Placing your order</h2>

                  {/* Payment Info */}
                  <div className="flex items-center gap-4 mb-5">
                    <div className="w-14 h-14 rounded-xl border border-gray-200 flex items-center justify-center bg-white shadow-sm">
                      <CreditCard className="w-6 h-6 text-gray-600" />
                    </div>
                    <div>
                      <p className="text-lg font-semibold text-gray-900">
                        {selectedPaymentMethod === "razorpay"
                          ? `Pay ${RUPEE_SYMBOL}${total.toFixed(2)} online (Razorpay)`
                          : selectedPaymentMethod === "wallet"
                            ? `Pay ${RUPEE_SYMBOL}${total.toFixed(2)} from Wallet`
                            : `Pay on delivery (COD)`}
                      </p>
                    </div>
                  </div>

                  {/* Delivery Address */}
                  <div className="flex items-center gap-4 mb-8">
                    <div className="w-14 h-14 rounded-xl border border-gray-200 flex items-center justify-center bg-gray-50">
                      <svg className="w-7 h-7 text-gray-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                        <path d="M9 22V12h6v10" />
                      </svg>
                    </div>
                    <div>
                      <p className="text-lg font-semibold text-gray-900">Delivering to Location</p>
                      <p className="text-sm text-gray-600 mt-1">
                        {defaultAddress ? (formatFullAddress(defaultAddress) || defaultAddress?.formattedAddress || defaultAddress?.address || "Address") : "Add address"}
                      </p>
                      <p className="text-sm text-gray-500">
                        {defaultAddress ? (formatFullAddress(defaultAddress) || "Address") : "Address"}
                      </p>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="relative mb-6">
                    <div className="h-2.5 bg-gray-200 rounded-full overflow-hidden">
                      <div
                         className="h-full bg-gradient-to-r from-primary to-secondary rounded-full transition-all duration-100 ease-linear"
                        style={{
                           width: `${orderProgress}%`,
                           boxShadow: '0 0 10px rgba(126, 56, 102, 0.5)'
                         }}
                      />
                    </div>
                    {/* Animated shimmer effect */}
                    <div
                      className="absolute inset-0 h-2.5 rounded-full overflow-hidden pointer-events-none"
                      style={{
                        background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.4), transparent)',
                        animation: 'shimmer 1.5s infinite',
                        width: `${orderProgress}%`
                      }}
                    />
                  </div>

                  {/* Cancel Button */}
                   <button
                    onClick={() => {
                      setShowPlacingOrder(false)
                      setIsPlacingOrder(false)
                    }}
                    className="w-full text-right"
                  >
                    <span className="text-primary font-semibold text-base hover:text-secondary transition-colors">
                      CANCEL
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Savings Congratulations Page */}
          {showSavingsCongrats && (
            <div
              className="fixed inset-0 z-[70] bg-gradient-to-br from-green-50 to-emerald-50 dark:from-[#0a1a0a] dark:to-[#0a2a0a] flex flex-col items-center justify-center h-screen w-screen overflow-hidden"
              style={{ animation: 'fadeIn 0.3s ease-out' }}
            >
              {/* Confetti Animation */}
              <div className="absolute inset-0 overflow-hidden pointer-events-none">
                {[...Array(40)].map((_, i) => (
                  <div
                    key={i}
                    className="absolute w-2 h-2 rounded-full"
                    style={{
                      left: `${Math.random() * 100}%`,
                      top: `-10%`,
                      backgroundColor: ['#22c55e', '#10b981', '#34d399', '#6ee7b7'][Math.floor(Math.random() * 4)],
                      animation: `confettiFall ${2.5 + Math.random() * 1.5}s linear ${Math.random() * 1}s infinite`,
                      transform: `rotate(${Math.random() * 360}deg)`,
                    }}
                  />
                ))}
              </div>

              {/* Content */}
              <div className="relative z-10 flex flex-col items-center px-6 py-12">
                {/* Trophy/Congrats Icon */}
                <div
                  className="mb-8"
                  style={{ animation: 'bounce 0.8s ease-in-out infinite' }}
                >
                  <div className="w-24 h-24 bg-gradient-to-br from-yellow-400 to-yellow-500 rounded-full flex items-center justify-center shadow-2xl shadow-yellow-300/60 dark:shadow-yellow-900/40">
                    <span className="text-5xl">ðŸŽ‰</span>
                  </div>
                </div>

                {/* Congratulations Text */}
                <h1 className="text-4xl md:text-5xl font-bold text-gray-900 dark:text-white mb-4 text-center">
                  Congratulations!
                </h1>

                {/* Savings Amount */}
                <div className="text-center">
                  <p className="text-gray-600 dark:text-gray-300 text-lg mb-2">You saved approx</p>
                  <div className="text-5xl md:text-6xl font-bold text-green-600 dark:text-green-400 mb-4">
                    {RUPEE_SYMBOL}{congratsSavingsAmount.toFixed(0)}
                  </div>
                  <p className="text-gray-600 dark:text-gray-400 text-base">
                    {congratsSavingsPercentage}% cheaper than other platforms
                  </p>
                </div>

                {/* Items breakdown */}
                {congratsSavingsItems.length > 0 && (
                  <div className="mt-8 max-w-sm bg-white dark:bg-[#1a1a1a] rounded-lg p-4 border border-green-200 dark:border-green-900/50">
                    <p className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3 text-center">Savings on your items:</p>
                    <div className="space-y-2">
                      {congratsSavingsItems.slice(0, 3).map((item, idx) => (
                        <div key={idx} className="flex justify-between text-sm">
                          <span className="text-gray-600 dark:text-gray-400">{item.name}</span>
                          <span className="font-semibold text-green-600 dark:text-green-400">-{RUPEE_SYMBOL}{item.savings.toFixed(0)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Order Success Celebration Page */}
          {showOrderSuccess && (
            <div
              className="fixed inset-0 z-[70] bg-white dark:bg-[#0a0a0a] flex flex-col items-center justify-center h-screen w-screen overflow-hidden"
              style={{ animation: 'fadeIn 0.3s ease-out' }}
            >
              {/* Confetti Background */}
              <div className="absolute inset-0 overflow-hidden pointer-events-none">
                {/* Animated confetti pieces */}
                {[...Array(50)].map((_, i) => (
                  <div
                    key={i}
                    className="absolute w-3 h-3 rounded-sm"
                    style={{
                      left: `${Math.random() * 100}%`,
                      top: `-10%`,
                      backgroundColor: ['#7e3866', '#3b82f6', '#f59e0b', '#ef4444', '#55254b', '#ec4899'][Math.floor(Math.random() * 6)],
                      animation: `confettiFall ${2 + Math.random() * 2}s linear ${Math.random() * 2}s infinite`,
                      transform: `rotate(${Math.random() * 360}deg)`,
                    }}
                  />
                ))}
              </div>

              {/* Success Content */}
              <div className="relative z-10 flex flex-col items-center px-6">
                {/* Success Tick Circle */}
                <div
                  className="relative mb-8"
                  style={{ animation: 'scaleIn 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) 0.2s both' }}
                >
                  {/* Outer ring animation */}
                  <div
                    className="absolute inset-0 w-32 h-32 rounded-full border-4 border-green-500 dark:border-green-400"
                    style={{
                      animation: 'ringPulse 1.5s ease-out infinite',
                      opacity: 0.3
                    }}
                  />
                  {/* Main circle */}
                  <div className="w-32 h-32 bg-gradient-to-br from-green-500 to-green-600 dark:from-green-500 dark:to-emerald-500 rounded-full flex items-center justify-center shadow-2xl shadow-green-200/60 dark:shadow-green-900/40">
                    <svg
                      className="w-16 h-16 text-white"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{ animation: 'checkDraw 0.5s ease-out 0.5s both' }}
                    >
                      <path d="M5 12l5 5L19 7" className="check-path" />
                    </svg>
                  </div>
                  {/* Sparkles */}
                  {[...Array(6)].map((_, i) => (
                    <div
                      key={i}
                      className="absolute w-2 h-2 bg-yellow-400 dark:bg-yellow-300 rounded-full"
                      style={{
                        top: '50%',
                        left: '50%',
                        animation: `sparkle 0.6s ease-out ${0.3 + i * 0.1}s both`,
                        transform: `rotate(${i * 60}deg) translateY(-80px)`,
                      }}
                    />
                  ))}
                </div>

                {/* Location Info */}
                <div
                  className="text-center"
                  style={{ animation: 'slideUp 0.5s ease-out 0.6s both' }}
                >
                  <div className="flex items-center justify-center gap-2 mb-2">
                    <div className="w-5 h-5 text-red-500 dark:text-red-400">
                      <svg viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z" />
                      </svg>
                    </div>
                    <h2 className="text-2xl font-bold text-gray-900 dark:text-white">
                      {defaultAddress?.city || "Your Location"}
                    </h2>
                  </div>
                  <p className="text-gray-500 dark:text-gray-400 text-base">
                    {defaultAddress ? (formatFullAddress(defaultAddress) || defaultAddress?.formattedAddress || defaultAddress?.address || "Delivery Address") : "Delivery Address"}
                  </p>
                </div>

                {/* Order Placed Message */}
                 <div
                  className="mt-12 text-center"
                  style={{ animation: 'slideUp 0.5s ease-out 0.8s both' }}
                >
                  <h3 className="text-3xl font-bold text-primary dark:text-[#a65d8a] mb-2">Order Placed!</h3>
                  <p className="text-gray-600 dark:text-gray-300">Your delicious food is on its way</p>
                  {orderSuccessSavingsAmount > 0 && (
                    <p className="mt-2 text-sm text-primary dark:text-[#a65d8a]">
                      You save approx {RUPEE_SYMBOL}{orderSuccessSavingsAmount.toFixed(0)} on this order
                    </p>
                  )}
                </div>

                {/* Platform Pricing Savings Celebration */}
                {platformPricingSavings.hasPlatformPricing && platformPricingSavings.totalSavings > 0 && (
                  <motion.div
                    className="mt-8 w-full max-w-sm bg-gradient-to-br from-primary/10 to-primary/5 dark:from-primary/20 dark:to-primary/10 border border-primary/30 rounded-2xl p-4"
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ duration: 0.6, delay: 1.0 }}
                  >
                    <div className="flex items-center justify-center gap-2 mb-3">
                      <Sparkles className="h-5 w-5 text-primary" />
                      <span className="font-bold text-primary">You Saved on this Order</span>
                    </div>
                    <div className="text-center space-y-1">
                      <div className="text-4xl font-black text-primary">
                        {RUPEE_SYMBOL}{platformPricingSavings.totalSavings.toFixed(0)}
                      </div>
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        {platformPricingSavings.savingsPercentage}% cheaper than other platforms
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-500 mt-2">
                        By ordering with us instead of Swiggy, Zomato, & others
                      </p>
                    </div>
                  </motion.div>
                )}

                {/* Action Button */}
                 <button
                  onClick={handleGoToOrders}
                  className="mt-10 bg-primary hover:bg-secondary text-white font-semibold py-4 px-12 rounded-xl shadow-lg shadow-primary/20 dark:shadow-primary/40 transition-all hover:shadow-xl hover:scale-105"
                  style={{ animation: 'slideUp 0.5s ease-out 1s both' }}
                >
                  Track Your Order
                </button>
              </div>
            </div>
          )}

          {/* Payment Selection Bottom Sheet */}
          <AnimatePresence>
            {showPaymentSheet && (
              <>
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => setShowPaymentSheet(false)}
                  className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100]"
                />
                <motion.div
                  initial={{ y: "100%" }}
                  animate={{ y: 0 }}
                  exit={{ y: "100%" }}
                  transition={{ type: "spring", damping: 30, stiffness: 350 }}
                  className="fixed bottom-0 left-0 right-0 bg-white dark:bg-[#1a1a1a] rounded-t-[2rem] z-[101] shadow-2xl overflow-hidden max-h-[82vh] md:max-h-[60vh] flex flex-col"
                  style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
                >
                  <div className="p-5 md:p-6 flex flex-col h-full min-h-0">
                    {/* Compact Drag handle */}
                    <div className="w-10 h-1 bg-gray-200 dark:bg-gray-800 rounded-full mx-auto mb-5" />

                    <div className="flex items-center justify-between mb-5">
                      <div>
                        <h2 className="text-xl font-extrabold text-gray-900 dark:text-white leading-none">Payment Method</h2>
                        <p className="text-[11px] font-bold text-gray-400 uppercase tracking-tighter mt-1">Select how you want to pay</p>
                      </div>
                      <button
                        onClick={() => setShowPaymentSheet(false)}
                        className="w-8 h-8 flex items-center justify-center bg-gray-100 dark:bg-gray-800 rounded-full hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                      >
                        <X className="w-4 h-4 text-gray-500" />
                      </button>
                    </div>

                    <div className="space-y-3 overflow-y-auto pr-1 custom-scrollbar pb-4 flex-1 min-h-0">
                      {[
                        {
                          id: 'razorpay',
                          name: 'Online Payment',
                          description: 'UPI, Cards, Netbanking',
                          icon: <Zap className="w-5 h-5" />,
                          color: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400 border border-emerald-200/60 dark:border-emerald-800/40',
                          badge: 'SECURE',
                          hidden: isOnlineHidden,
                          priceHint: modeItemTotals ? `Item total ${RUPEE_SYMBOL}${modeItemTotals.prepaid.toFixed(2)}` : null
                        },
                        {
                          id: 'wallet',
                          name: 'Quick Wallet',
                          description: 'Pay from your wallet',
                          icon: <Wallet className="w-5 h-5" />,
                          color: 'bg-blue-50 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400 border border-blue-200/60 dark:border-blue-800/40',
                          subInfo: `Bal: ${RUPEE_SYMBOL}${walletBalance.toFixed(0)}`,
                          disabled: walletBalance < total,
                          disabledText: 'Low Balance',
                          priceHint: modeItemTotals ? `Item total ${RUPEE_SYMBOL}${modeItemTotals.prepaid.toFixed(2)}` : null
                        },
                        {
                          id: 'cash',
                          name: 'Cash on Delivery',
                          description: 'Pay when order arrives',
                          icon: <Banknote className="w-5 h-5" />,
                          color: 'bg-orange-50 text-orange-600 dark:bg-orange-950/50 dark:text-orange-400 border border-orange-200/60 dark:border-orange-800/40',
                          hidden: isCodHidden,
                          priceHint: modeItemTotals ? `Item total ${RUPEE_SYMBOL}${modeItemTotals.cod.toFixed(2)}` : null
                        }
                      ].filter(opt => !opt.hidden).map((option) => {
                        const isSelected = selectedPaymentMethod === option.id;
                        return (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() => {
                              if (!option.disabled) {
                                setSelectedPaymentMethod(option.id)
                                setShowPaymentSheet(false)
                              }
                            }}
                            className={`w-full flex items-center justify-between p-4 rounded-2xl border-2 transition-all duration-200 ${
                              isSelected
                                ? 'border-orange-500 bg-orange-50/50 dark:bg-orange-950/20 shadow-sm'
                                : 'border-gray-200/80 dark:border-gray-800 bg-white dark:bg-[#222222] hover:border-gray-300 dark:hover:border-gray-700'
                            } ${option.disabled ? 'opacity-40 grayscale-[0.8] cursor-not-allowed' : 'cursor-pointer active:scale-[0.99]'}`}
                          >
                            <div className="flex items-center gap-3.5">
                              <div className={`w-11 h-11 rounded-xl flex items-center justify-center transition-all ${option.color}`}>
                                {option.icon}
                              </div>
                              <div className="text-left">
                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-bold tracking-tight text-gray-900 dark:text-gray-100">
                                    {option.name}
                                  </span>
                                  {option.badge && (
                                    <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full tracking-wider bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400">
                                      {option.badge}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 mt-1">
                                  <p className="text-xs font-normal text-gray-500 dark:text-gray-400">
                                    {option.description}
                                  </p>
                                  {option.subInfo && !option.disabled && (
                                    <>
                                      <span className="w-1 h-1 rounded-full bg-gray-300 dark:bg-gray-600" />
                                      <p className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                                        {option.subInfo}
                                      </p>
                                    </>
                                  )}
                                </div>
                                {option.priceHint && (
                                  <p className="text-[11px] font-semibold text-gray-700 dark:text-gray-300 mt-0.5">
                                    {option.priceHint}
                                  </p>
                                )}
                                {option.disabled && (
                                  <p className="text-[10px] font-bold text-red-500 mt-1 uppercase tracking-wide">
                                    {option.disabledText}
                                  </p>
                                )}
                              </div>
                            </div>

                            <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-all ${
                              isSelected
                                ? 'bg-orange-500 border-orange-500 text-white'
                                : 'border-gray-300 dark:border-gray-600 bg-transparent'
                            }`}>
                              {isSelected && <Check className="w-3.5 h-3.5 text-white" strokeWidth={3.5} />}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    <div
                      className="mt-auto pt-4 border-t border-gray-100 dark:border-gray-800 flex items-center gap-4 bg-white dark:bg-[#1a1a1a]"
                      style={{ paddingBottom: "max(0.25rem, env(safe-area-inset-bottom, 0px))" }}
                    >
                      <div className="flex-shrink-0">
                         <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest leading-none mb-1">Total Pay</p>
                         <p className="text-xl font-black text-gray-900 dark:text-white tabular-nums">{RUPEE_SYMBOL}{total.toFixed(0)}</p>
                       </div>
                       <Button
                        onClick={() => setShowPaymentSheet(false)}
                        className="flex-1 bg-orange-500 hover:bg-orange-600 text-white h-12 rounded-xl text-sm font-bold shadow-md shadow-orange-500/25 transition-all active:scale-[0.98]"
                      >
                        Confirm Order
                      </Button>
                    </div>
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>

          {/* Animation Styles */}
          <style>{`
        @keyframes fadeInBackdrop {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes slideUpBannerSmooth {
          from { transform: translateY(100%) scale(0.95); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
        @keyframes slideUpBanner {
          from { transform: translateY(100%); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
        @keyframes shimmerBanner {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(100%); }
        }
        @keyframes scaleInBounce {
          0% { transform: scale(0); opacity: 0; }
          50% { transform: scale(1.1); }
          100% { transform: scale(1); opacity: 1; }
        }
        @keyframes pulseRing {
          0% { transform: scale(1); opacity: 0.3; }
          50% { transform: scale(1.4); opacity: 0; }
          100% { transform: scale(1); opacity: 0; }
        }
        @keyframes checkMarkDraw {
          0% { stroke-dasharray: 100; stroke-dashoffset: 100; opacity: 0; }
          50% { opacity: 1; }
          100% { stroke-dasharray: 100; stroke-dashoffset: 0; opacity: 1; }
        }
        @keyframes slideUpFull {
          from { transform: translateY(100%); }
          to { transform: translateY(0); }
        }
        @keyframes slideUpModal {
          from { transform: translateY(100%); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
        @keyframes shimmer {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(100%); }
        }
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes scaleIn {
          from { transform: scale(0); opacity: 0; }
          to { transform: scale(1); opacity: 1; }
        }
        @keyframes checkDraw {
          0% { stroke-dasharray: 100; stroke-dashoffset: 100; }
          100% { stroke-dasharray: 100; stroke-dashoffset: 0; }
        }
        @keyframes ringPulse {
          0% { transform: scale(1); opacity: 0.3; }
          50% { transform: scale(1.3); opacity: 0; }
          100% { transform: scale(1); opacity: 0; }
        }
        @keyframes sparkle {
          0% { transform: rotate(var(--rotation, 0deg)) translateY(0) scale(0); opacity: 1; }
          100% { transform: rotate(var(--rotation, 0deg)) translateY(-80px) scale(1); opacity: 0; }
        }
        @keyframes slideUp {
          from { transform: translateY(30px); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
        @keyframes confettiFall {
          0% { transform: translateY(-10vh) rotate(0deg); opacity: 1; }
          100% { transform: translateY(110vh) rotate(720deg); opacity: 0; }
        }
        .animate-slideUpFull {
          animation: slideUpFull 0.3s ease-out;
        }
        .check-path {
          stroke-dasharray: 100;
          stroke-dashoffset: 0;
        }
      `}</style>

      {/* GST Modal */}
      {typeof window !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {showGstModal && (
              <>
                <motion.div
                  className="fixed inset-0 bg-black/50 z-[10020]"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => setShowGstModal(false)}
                />
                <motion.div
                  className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[10021] w-[90vw] max-w-[320px] bg-white dark:bg-[#1a1a1a] rounded-xl shadow-2xl overflow-hidden"
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  transition={{ duration: 0.16 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="p-5">
                    <p className="text-[13px] text-gray-600 dark:text-gray-400 leading-relaxed mb-4">
                      {companyName} has no role to play in taxes levied by the govt.
                    </p>
                    
                    <div className="space-y-3">
                      <div className="flex justify-between items-center text-[13px]">
                        <span className="text-gray-800 dark:text-gray-200">GST on item total</span>
                        <span className="text-gray-900 dark:text-gray-100 font-medium">{RUPEE_SYMBOL}{gstOnItemTotal.toFixed(2)}</span>
                      </div>
                      
                      {gstOnPackagingFee > 0 && (
                        <div className="flex justify-between items-center text-[13px]">
                          <span className="text-gray-800 dark:text-gray-200">GST on restaurant packaging charges</span>
                          <span className="text-gray-900 dark:text-gray-100 font-medium">{RUPEE_SYMBOL}{gstOnPackagingFee.toFixed(2)}</span>
                        </div>
                      )}
                      
                      {gstOnDeliveryFee > 0 && (
                        <div className="flex justify-between items-center text-[13px]">
                          <span className="text-gray-800 dark:text-gray-200">GST on delivery partner fee</span>
                          <span className="text-gray-900 dark:text-gray-100 font-medium">{RUPEE_SYMBOL}{gstOnDeliveryFee.toFixed(2)}</span>
                        </div>
                      )}
                      
                      {gstOnPlatformFee > 0 && (
                        <div className="flex justify-between items-center text-[13px]">
                          <span className="text-gray-800 dark:text-gray-200">GST on platform fee</span>
                          <span className="text-gray-900 dark:text-gray-100 font-medium">{RUPEE_SYMBOL}{gstOnPlatformFee.toFixed(2)}</span>
                        </div>
                      )}

                      <div className="flex justify-between items-center text-[14px] font-bold pt-3 mt-1 border-t border-gray-100 dark:border-gray-800">
                        <span className="text-gray-900 dark:text-white">Total</span>
                        <span className="text-gray-900 dark:text-white">{RUPEE_SYMBOL}{gstCharges.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>

                  <button
                    className="w-full py-3 text-center text-primary font-semibold text-sm hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors border-t border-gray-100 dark:border-gray-800"
                    onClick={() => setShowGstModal(false)}
                  >
                    OKAY
                  </button>
                </motion.div>
              </>
            )}
          </AnimatePresence>,
          document.body
        )}

      {/* Share Modal */}
      {typeof window !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {showShareModal && sharePayload && (
              <>
                <motion.div
                  className="fixed inset-0 bg-black/50 z-[10020]"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => setShowShareModal(false)}
                />
                <motion.div
                  className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[10021] w-[92vw] max-w-md bg-white dark:bg-[#1a1a1a] rounded-2xl shadow-2xl"
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  transition={{ duration: 0.16 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="px-5 pt-5 pb-3 border-b border-gray-200 dark:border-gray-800 flex items-center justify-between gap-3">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white truncate">Share</h3>
                    <button
                      className="p-1 rounded-md hover:bg-gray-100 dark:hover:bg-gray-800"
                      onClick={() => setShowShareModal(false)}
                      aria-label="Close share modal"
                    >
                      <X className="h-4 w-4 text-gray-600 dark:text-gray-300" />
                    </button>
                  </div>

                  <div className="px-5 py-4 space-y-2">
                    {typeof navigator !== "undefined" && navigator.share && (
                      <button
                        className="w-full flex items-center gap-3 px-3 py-3 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-left"
                        onClick={handleSystemShareFromModal}
                      >
                        <Share2 className="h-5 w-5 text-gray-700 dark:text-gray-300" />
                        <span className="text-sm font-medium text-gray-900 dark:text-white">Share via system apps</span>
                      </button>
                    )}
                    <button
                      className="w-full flex items-center gap-3 px-3 py-3 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-left"
                      onClick={() => openShareTarget("whatsapp")}
                    >
                      <MessageCircle className="h-5 w-5 text-gray-700 dark:text-gray-300" />
                      <span className="text-sm font-medium text-gray-900 dark:text-white">WhatsApp</span>
                    </button>
                    <button
                      className="w-full flex items-center gap-3 px-3 py-3 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-left"
                      onClick={() => openShareTarget("telegram")}
                    >
                      <Send className="h-5 w-5 text-gray-700 dark:text-gray-300" />
                      <span className="text-sm font-medium text-gray-900 dark:text-white">Telegram</span>
                    </button>
                    <button
                      className="w-full flex items-center gap-3 px-3 py-3 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-left"
                      onClick={() => openShareTarget("email")}
                    >
                      <Mail className="h-5 w-5 text-gray-700 dark:text-gray-300" />
                      <span className="text-sm font-medium text-gray-900 dark:text-white">Email</span>
                    </button>
                    <button
                      className="w-full flex items-center gap-3 px-3 py-3 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-left"
                      onClick={copyShareLink}
                    >
                      <Copy className="h-5 w-5 text-gray-700 dark:text-gray-300" />
                      <span className="text-sm font-medium text-gray-900 dark:text-white">Copy link</span>
                    </button>
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  )
}      


