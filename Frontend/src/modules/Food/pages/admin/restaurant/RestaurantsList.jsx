import { useState, useMemo, useEffect, useRef } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { Search, Download, ChevronDown, Eye, Settings, ArrowUpDown, Loader2, X, MapPin, Phone, Mail, Clock, Star, Building2, User, FileText, CreditCard, Calendar, Image as ImageIcon, ExternalLink, ShieldX, ShieldCheck, AlertTriangle, Trash2, Plus, Map, Package, PackageSearch } from "lucide-react"
import { adminAPI, restaurantAPI, uploadAPI } from "@food/api"
import { clearModuleAuth } from "@food/utils/auth"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@food/components/ui/dropdown-menu"
import { exportRestaurantsToPDF } from "@food/components/admin/restaurants/restaurantsExportUtils"
import FranchiseManagementModal from "@food/components/admin/restaurants/FranchiseManagementModal"
import { getGoogleMapsApiKey } from "@food/utils/googleMapsApiKey"
import { getMediaUrl } from "@/shared/utils/media.js"
import { getImageValidationError, getUploadErrorMessage } from '@/shared/utils/uploadErrors.js'

// Import icons from Dashboard-icons
const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}

const getDefaultDays = () => ({
  Monday: { isOpen: true, openingTime: "11:00", closingTime: "23:00" },
  Tuesday: { isOpen: true, openingTime: "11:00", closingTime: "23:00" },
  Wednesday: { isOpen: true, openingTime: "11:00", closingTime: "23:00" },
  Thursday: { isOpen: true, openingTime: "11:00", closingTime: "23:00" },
  Friday: { isOpen: true, openingTime: "11:00", closingTime: "23:00" },
  Saturday: { isOpen: true, openingTime: "11:00", closingTime: "23:00" },
  Sunday: { isOpen: true, openingTime: "11:00", closingTime: "23:00" },
})

// Inline placeholder (no external request, avoids referrer policy / 500 from via.placeholder)
const PLACEHOLDER_40 = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'%3E%3Crect fill='%23e2e8f0' width='40' height='40'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='middle' text-anchor='middle' fill='%2394a3b8' font-size='12' font-family='sans-serif'%3E?%3C/text%3E%3C/svg%3E"
const PLACEHOLDER_128 = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='128' height='128'%3E%3Crect fill='%23e2e8f0' width='128' height='128'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='middle' text-anchor='middle' fill='%2394a3b8' font-size='32' font-family='sans-serif'%3E?%3C/text%3E%3C/svg%3E"

const normalizeApprovalStatus = (restaurant) => {
  if (restaurant?.isBanned || (restaurant?.status === "rejected" && (restaurant?.rejectionReason === "Disabled by admin" || /disabled by admin|banned/i.test(restaurant?.rejectionReason || "")))) {
    return "banned"
  }
  const raw = String(restaurant?.status || "").trim().toLowerCase()
  if (raw === "approved" || raw === "pending" || raw === "rejected" || raw === "banned") return raw
  return "pending"
}

const approvalStatusLabel = (status) => {
  if (status === "banned") return "Banned"
  if (status === "approved") return "Approved"
  if (status === "rejected") return "Rejected"
  return "Pending"
}

const approvalStatusBadgeClass = (status) => {
  if (status === "banned") return "bg-red-100 text-red-700 border border-red-200"
  if (status === "approved") return "bg-emerald-100 text-emerald-700 border border-emerald-200"
  if (status === "rejected") return "bg-rose-100 text-rose-700 border border-rose-200"
  return "bg-amber-100 text-amber-700 border border-amber-200"
}

const normalizeTimeValue = (value) => {
  const raw = String(value || "").trim()
  if (!raw) return ""
  const hhmm = raw.match(/^(\d{1,2}):(\d{2})$/)
  if (hhmm) {
    const h = Number(hhmm[1]); const m = Number(hhmm[2])
    if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return ""
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
  }
  const ampm = raw.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/)
  if (ampm) {
    let h = Number(ampm[1]); const m = Number(ampm[2]); const p = ampm[3].toUpperCase()
    if (!Number.isFinite(h) || !Number.isFinite(m) || h < 1 || h > 12 || m < 0 || m > 59) return ""
    if (p === "AM") h = h === 12 ? 0 : h
    if (p === "PM") h = h === 12 ? 12 : h + 12
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
  }
  const parsed = new Date(raw)
  if (!Number.isNaN(parsed.getTime())) {
    return `${String(parsed.getHours()).padStart(2, "0")}:${String(parsed.getMinutes()).padStart(2, "0")}`
  }
  return ""
}

const timeToMinutes = (value) => {
  const normalized = normalizeTimeValue(value)
  if (!normalized) return null
  const [h, m] = normalized.split(":").map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null
  return h * 60 + m
}

const formatTime12Hour = (value) => {
  const normalized = normalizeTimeValue(value)
  if (!normalized) return value || "N/A"
  const [h, m] = normalized.split(":").map(Number)
  const hour12 = h % 12 === 0 ? 12 : h % 12
  const period = h >= 12 ? "PM" : "AM"
  return `${String(hour12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${period}`
}

const normalizeImageUrl = (image) => {
  if (!image) return ""
  const rawValue = typeof image === "string" ? image : (image.url || image.secure_url || "")
  return rawValue ? getMediaUrl(rawValue) : ""
}

const normalizeFileUrl = (file) => {
  if (!file) return ""
  const rawValue = typeof file === "string" ? file : (file.url || file.secure_url || "")
  return rawValue ? getMediaUrl(rawValue) : ""
}

const getPrimaryRestaurantImage = (restaurant, fallback = "") => {
  const profileImage = normalizeImageUrl(restaurant?.profileImage)
  if (profileImage) return profileImage

  const coverImages = Array.isArray(restaurant?.coverImages) ? restaurant.coverImages : []
  const firstCoverImage = coverImages.map(normalizeImageUrl).find(Boolean)
  if (firstCoverImage) return firstCoverImage

  const menuImages = Array.isArray(restaurant?.menuImages) ? restaurant.menuImages : []
  const firstMenuImage = menuImages.map(normalizeImageUrl).find(Boolean)
  if (firstMenuImage) return firstMenuImage

  return (
    normalizeImageUrl(restaurant?.logo) ||
    normalizeImageUrl(restaurant?.restaurantImage) ||
    fallback
  )
}


export default function RestaurantsList() {
  const navigate = useNavigate()
  const [searchQuery, setSearchQuery] = useState("")
  const [restaurants, setRestaurants] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [selectedRestaurant, setSelectedRestaurant] = useState(null)
  const [restaurantDetails, setRestaurantDetails] = useState(null)
  const [loadingDetails, setLoadingDetails] = useState(false)
  const [banConfirmDialog, setBanConfirmDialog] = useState(null) // { restaurant, action: 'ban' | 'unban' }
  const [banning, setBanning] = useState(false)
  const [deleteConfirmDialog, setDeleteConfirmDialog] = useState(null) // { restaurant }
  const [franchiseModalRestaurant, setFranchiseModalRestaurant] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [sortConfig, setSortConfig] = useState({ key: null, direction: "asc" })
  const [isEditingDetails, setIsEditingDetails] = useState(false)
  const [savingDetails, setSavingDetails] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const itemsPerPage = 50

  const [detailsForm, setDetailsForm] = useState({
    name: "",
    pureVegRestaurant: false,
    ownerName: "",
    ownerEmail: "",
    ownerPhone: "",
    primaryContactNumber: "",
    email: "",
    estimatedDeliveryTime: "",
    openingTime: "",
    closingTime: "",
    outletTimings: getDefaultDays(),
    isActive: true,
  })
  const [profileImageFile, setProfileImageFile] = useState(null)
  const [profileImagePreview, setProfileImagePreview] = useState("")
  const [isEditingLocation, setIsEditingLocation] = useState(false)
  const [savingLocation, setSavingLocation] = useState(false)
  const [locationEditError, setLocationEditError] = useState("")
  const [zones, setZones] = useState([])
  const [zonesLoading, setZonesLoading] = useState(false)
  const [locationForm, setLocationForm] = useState({
    zoneId: "",
    latitude: "",
    longitude: "",
    formattedAddress: "",
    addressLine1: "",
    addressLine2: "",
    area: "",
    city: "",
    state: "",
    landmark: "",
    pincode: "",
  })
  const locationSearchInputRef = useRef(null)
  const placesAutocompleteRef = useRef(null)

  // Format Restaurant ID to REST format (e.g., REST422829)
  const formatRestaurantId = (id) => {
    if (!id) return "REST000000"

    const idString = String(id)
    // Extract last 6 digits from the ID
    // Handle formats like "REST-1768045396242-2829" or "1768045396242-2829"
    const parts = idString.split(/[-.]/)
    let lastDigits = ""

    // Get the last part and extract digits
    if (parts.length > 0) {
      const lastPart = parts[parts.length - 1]
      // Extract only digits from the last part
      const digits = lastPart.match(/\d+/g)
      if (digits && digits.length > 0) {
        // Get last 6 digits from all digits found
        const allDigits = digits.join("")
        lastDigits = allDigits.slice(-6).padStart(6, "0")
      } else {
        // If no digits in last part, look for digits in all parts
        const allParts = parts.join("")
        const allDigits = allParts.match(/\d+/g)
        if (allDigits && allDigits.length > 0) {
          const combinedDigits = allDigits.join("")
          lastDigits = combinedDigits.slice(-6).padStart(6, "0")
        }
      }
    }

    // If no digits found, use a hash of the ID
    if (!lastDigits) {
      const hash = idString.split("").reduce((acc, char) => {
        return ((acc << 5) - acc) + char.charCodeAt(0) | 0
      }, 0)
      lastDigits = Math.abs(hash).toString().slice(-6).padStart(6, "0")
    }

    return `REST${lastDigits}`
  }

  // Fetch restaurants from backend API
  useEffect(() => {
    let cancelled = false
    const fetchRestaurants = async () => {
      try {
        setLoading(true)
        setError(null)

        const response = await adminAPI.getRestaurants({ status: 'live_and_banned' })

        if (cancelled) return

        const body = response?.data
        const data = body?.data
        const rawList = Array.isArray(data?.restaurants)
          ? data.restaurants
          : Array.isArray(data)
            ? data
            : Array.isArray(body?.restaurants)
              ? body.restaurants
              : []

        const zoneLabelFromRestaurant = (restaurant) => {
          const zid = restaurant?.zoneId
          const zoneName =
            (typeof zid === "object" ? (zid?.name || zid?.zoneName) : "") ||
            ""
          if (zoneName) return zoneName

          const zoneIdString =
            typeof zid === "string"
              ? zid
              : (zid?._id || zid?.id || "")
          if (zoneIdString && Array.isArray(zones) && zones.length > 0) {
            const match = zones.find((z) => (z?._id || z?.id) === zoneIdString)
            const label = match?.name || match?.zoneName
            if (label) return label
          }

          return (
            restaurant?.zone ||
            restaurant?.location?.area ||
            restaurant?.location?.city ||
            restaurant?.area ||
            restaurant?.city ||
            "N/A"
          )
        }

        if (rawList.length > 0 || body?.success === true) {
          const mappedRestaurants = rawList.map((restaurant, index) => {
            const isBanned = Boolean(
              restaurant.isBanned === true ||
              restaurant.status === "rejected" ||
              restaurant.rejectionReason === "Disabled by admin" ||
              (typeof restaurant.rejectionReason === "string" && /disabled by admin|banned/i.test(restaurant.rejectionReason))
            )
            const isActive = !isBanned && restaurant.status === "approved"

            return {
              id: restaurant._id || restaurant.id || index + 1,
              _id: restaurant._id,
              name: restaurant.name || restaurant.restaurantName || "N/A",
              ownerName: restaurant.ownerName || "N/A",
              ownerPhone: restaurant.ownerPhone || restaurant.phone || "N/A",
              zone: zoneLabelFromRestaurant(restaurant),
              approvalStatus: isBanned ? "banned" : normalizeApprovalStatus(restaurant),
              isActive: isActive,
              isBanned: isBanned,
              rating: restaurant.ratings?.average || restaurant.rating || 0,
              logo: getPrimaryRestaurantImage(restaurant, PLACEHOLDER_40),
              restaurantType: restaurant.restaurantType || "independent",
              originalData: restaurant,
            }
          })
          if (!cancelled) setRestaurants(mappedRestaurants)
        } else {
          if (!cancelled) setRestaurants([])
        }
      } catch (err) {
        if (cancelled) return
        debugError("Error fetching restaurants:", err)
        const status = err?.response?.status
        const serverMessage = err?.response?.data?.message || err?.response?.data?.error
        if (status === 401) {
          setError(serverMessage || "Session expired or not logged in. Please log in as admin.")
          setRestaurants([])
          try {
            clearModuleAuth("admin")
          } catch (_) {}
          navigate("/admin/login", { replace: true, state: { from: "/admin/food/restaurants" } })
          return
        }
        setError(serverMessage || err.message || "Failed to fetch restaurants")
        setRestaurants([])
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    fetchRestaurants()
    return () => { cancelled = true }
  }, [])

  const [searchParams] = useSearchParams()
  const restaurantIdFromUrl = searchParams.get("restaurantId")
  const typeFromUrl = searchParams.get("type")

  useEffect(() => {
    if (restaurantIdFromUrl && restaurants.length > 0) {
      const restaurant = restaurants.find(r => r.id === restaurantIdFromUrl || r._id === restaurantIdFromUrl)
      if (restaurant) {
        handleViewDetails(restaurant)
      }
    }
  }, [restaurantIdFromUrl, restaurants])

  const [filters, setFilters] = useState({
    all: "All",
    businessModel: "",
    zone: "",
    restaurantType: typeFromUrl === "franchise" ? "franchise" : "all",
  })

  useEffect(() => {
    if (typeFromUrl === "franchise") {
      setFilters(prev => ({ ...prev, restaurantType: "franchise" }))
    } else if (typeFromUrl === "independent") {
      setFilters(prev => ({ ...prev, restaurantType: "independent" }))
    }
  }, [typeFromUrl])

  const franchiseCount = useMemo(() => restaurants.filter(r => r.restaurantType === 'franchise').length, [restaurants])
  const independentCount = useMemo(() => restaurants.filter(r => (r.restaurantType || 'independent') === 'independent').length, [restaurants])

  const filteredRestaurants = useMemo(() => {
    let result = [...restaurants]

    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase().trim()
      result = result.filter(restaurant =>
        restaurant.name.toLowerCase().includes(query) ||
        restaurant.ownerName.toLowerCase().includes(query) ||
        restaurant.ownerPhone.includes(query)
      )
    }

    if (filters.all !== "All") {
      if (filters.all === "Active") {
        result = result.filter(restaurant => !restaurant.isBanned && restaurant.isActive === true)
      } else if (filters.all === "Banned" || filters.all === "Inactive") {
        result = result.filter(restaurant => restaurant.isBanned === true || restaurant.isActive !== true)
      }
    }

    if (filters.zone) {
      result = result.filter(restaurant => restaurant.zone === filters.zone)
    }

    if (filters.restaurantType && filters.restaurantType !== "all") {
      result = result.filter(restaurant => (restaurant.restaurantType || "independent") === filters.restaurantType)
    }

    // Apply Sorting
    if (sortConfig.key) {
      result.sort((a, b) => {
        let aValue, bValue;

        switch (sortConfig.key) {
          case 'sl':
            aValue = restaurants.indexOf(a);
            bValue = restaurants.indexOf(b);
            break;
          case 'name':
            aValue = a.name.toLowerCase();
            bValue = b.name.toLowerCase();
            break;
          case 'owner':
            aValue = a.ownerName.toLowerCase();
            bValue = b.ownerName.toLowerCase();
            break;
          case 'zone':
            aValue = a.zone.toLowerCase();
            bValue = b.zone.toLowerCase();
            break;
          case 'rating':
            aValue = Number(a.rating) || 0;
            bValue = Number(b.rating) || 0;
            break;
          case 'status':
            aValue = String(a.approvalStatus || "").toLowerCase();
            bValue = String(b.approvalStatus || "").toLowerCase();
            break;
          default:
            return 0;
        }

        if (aValue < bValue) return sortConfig.direction === "asc" ? -1 : 1;
        if (aValue > bValue) return sortConfig.direction === "asc" ? 1 : -1;
        return 0;
      });
    }

    return result
  }, [restaurants, searchQuery, filters, sortConfig])

  // Reset to first page when search or filters change
  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, filters, sortConfig])

  const totalPages = Math.ceil(filteredRestaurants.length / itemsPerPage)
  const paginatedRestaurants = filteredRestaurants.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  )

  const handleSort = (key) => {
    let direction = "asc"
    if (sortConfig.key === key && sortConfig.direction === "asc") {
      direction = "desc"
    }
    setSortConfig({ key, direction })
  }

  const totalRestaurants = restaurants.length
  const activeRestaurants = restaurants.filter(r => !r.isBanned && r.isActive === true).length
  const bannedRestaurants = restaurants.filter(r => r.isBanned === true || r.isActive !== true).length
  const inactiveRestaurants = bannedRestaurants

  // Show full phone number without masking
  const formatPhone = (phone) => {
    if (!phone) return ""
    return phone
  }

  const renderStars = (rating) => {
    const fullStars = Math.floor(rating || 0);
    return (
      <div className="flex items-center gap-0.5">
        {[...Array(5)].map((_, i) => (
          <Star 
            key={i} 
            className={`w-3.5 h-3.5 ${i < fullStars ? 'fill-yellow-400 text-yellow-400' : 'text-slate-300'}`} 
          />
        ))}
        <span className="ml-1 text-slate-600">({rating || 0})</span>
      </div>
    )
  }

  const getLocationFromRestaurant = (restaurant) => {
    return (
      restaurant?.onboarding?.step1?.location ||
      restaurant?.location ||
      restaurant?.originalData?.location ||
      {}
    )
  }

  const formatLocationAddress = (location = {}, fallback = "N/A") => {
    if (!location || typeof location !== "object") return fallback
    if (location.formattedAddress) return location.formattedAddress
    if (location.address) return location.address
    const parts = [
      location.addressLine1,
      location.addressLine2,
      location.area,
      location.city,
      location.state,
      location.pincode || location.zipCode || location.postalCode,
    ].filter(Boolean)
    return parts.length > 0 ? parts.join(", ") : fallback
  }

  const normalizeLocationFormFromRestaurant = (restaurant) => {
    const loc = getLocationFromRestaurant(restaurant)
    const rawLat = loc.latitude ?? (Array.isArray(loc.coordinates) ? loc.coordinates[1] : "")
    const rawLng = loc.longitude ?? (Array.isArray(loc.coordinates) ? loc.coordinates[0] : "")
    const latNum = typeof rawLat === "number" ? rawLat : parseFloat(String(rawLat))
    const lngNum = typeof rawLng === "number" ? rawLng : parseFloat(String(rawLng))
    const hasValidNumbers = Number.isFinite(latNum) && Number.isFinite(lngNum)
    // Guard against common "unset" coordinates (0,0 or near-zero) that render as blank ocean.
    const looksUnset = hasValidNumbers && Math.abs(latNum) < 1 && Math.abs(lngNum) < 1
    const latitude = (hasValidNumbers && !looksUnset) ? latNum : ""
    const longitude = (hasValidNumbers && !looksUnset) ? lngNum : ""

    return {
      zoneId: restaurant?.zoneId || restaurant?.location?.zoneId || "",
      latitude: latitude || "",
      longitude: longitude || "",
      formattedAddress: loc.formattedAddress || loc.address || "",
      addressLine1: loc.addressLine1 || "",
      addressLine2: loc.addressLine2 || "",
      area: loc.area || "",
      city: loc.city || "",
      state: loc.state || "",
      landmark: loc.landmark || "",
      pincode: loc.pincode || loc.zipCode || loc.postalCode || "",
    }
  }

  const loadGoogleMapsScript = async () => {
    if (window.google?.maps?.places?.Autocomplete) return true

    const apiKey = await getGoogleMapsApiKey()
    if (!apiKey) {
      setLocationEditError("Google Maps API key is missing in Admin Environment Variables.")
      return false
    }

    // Surface auth/key/billing/referrer issues instead of showing a blank map.
    // Google invokes this global when the JS API loads but auth fails.
    window.gm_authFailure = () => {
      setLocationEditError(
        "Google Maps authentication failed. Check: Maps JavaScript API enabled, billing enabled, and HTTP referrer restrictions allow this domain."
      )
    }

    const existingScript = document.getElementById("admin-google-maps-script")
    if (existingScript) {
      await new Promise((resolve, reject) => {
        if (window.google?.maps?.places?.Autocomplete) {
          resolve()
          return
        }
        existingScript.addEventListener("load", resolve, { once: true })
        existingScript.addEventListener("error", reject, { once: true })
      })
      return !!window.google?.maps?.places?.Autocomplete
    }

    await new Promise((resolve, reject) => {
      const script = document.createElement("script")
      script.id = "admin-google-maps-script"
      script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=places&v=weekly`
      script.async = true
      script.defer = true
      script.onload = resolve
      script.onerror = reject
      document.head.appendChild(script)
    })

    return !!window.google?.maps?.places?.Autocomplete
  }

  const initPlacesAutocomplete = async () => {
    if (!locationSearchInputRef.current) return
    if (placesAutocompleteRef.current) return
    setLocationEditError("")
    const loaded = await loadGoogleMapsScript()
    if (!loaded || !window.google?.maps?.places?.Autocomplete) {
      setLocationEditError("Unable to load Google Places Autocomplete.")
      return
    }

    placesAutocompleteRef.current = new window.google.maps.places.Autocomplete(
      locationSearchInputRef.current,
      {
        fields: ["formatted_address", "address_components", "geometry"],
        componentRestrictions: { country: "in" },
      }
    )

    const parsePlace = (place) => {
      const formattedAddress = place?.formatted_address || ""
      const comps = Array.isArray(place?.address_components) ? place.address_components : []
      const get = (types) => comps.find((c) => types.some((t) => c.types?.includes(t)))?.long_name || ""
      const area =
        get(["sublocality_level_1", "sublocality", "neighborhood"]) ||
        get(["locality"])
      const city =
        get(["locality"]) ||
        get(["administrative_area_level_2"])
      const state = get(["administrative_area_level_1"])
      const pincode = get(["postal_code"])
      const lat = place?.geometry?.location?.lat?.()
      const lng = place?.geometry?.location?.lng?.()
      return {
        formattedAddress,
        area,
        city,
        state,
        pincode,
        latitude: Number.isFinite(lat) ? Number(lat.toFixed(6)) : "",
        longitude: Number.isFinite(lng) ? Number(lng.toFixed(6)) : "",
      }
    }

    placesAutocompleteRef.current.addListener("place_changed", () => {
      const place = placesAutocompleteRef.current.getPlace()
      const parsed = parsePlace(place)
      setLocationForm((prev) => ({
        ...prev,
        formattedAddress: parsed.formattedAddress || prev.formattedAddress,
        addressLine1: parsed.formattedAddress || prev.addressLine1,
        area: parsed.area || prev.area,
        city: parsed.city || prev.city,
        state: parsed.state || prev.state,
        pincode: parsed.pincode || prev.pincode,
        latitude: parsed.latitude !== "" ? parsed.latitude : prev.latitude,
        longitude: parsed.longitude !== "" ? parsed.longitude : prev.longitude,
      }))
    })
  }

  // Handle view restaurant details
  const handleViewDetails = async (restaurant) => {
    setIsEditingDetails(false)
    setProfileImageFile(null)
    setProfileImagePreview("")
    setIsEditingLocation(false)
    setSelectedRestaurant(restaurant)
    setLoadingDetails(true)
    setRestaurantDetails(null)

    try {
      // Always fetch full details from Admin API so the modal matches the
      // original joining-request data instead of the compact list payload.
      const restaurantId = restaurant._id || restaurant.id || restaurant.restaurantId
      if (!restaurantId || !adminAPI.getRestaurantById) {
        setRestaurantDetails(restaurant.originalData || restaurant)
        return
      }

      const response = await adminAPI.getRestaurantById(restaurantId)
      if (!response?.data?.success) {
        setRestaurantDetails(restaurant.originalData || restaurant)
        return
      }

      const data = response?.data?.data
      if (data && (data.restaurantName || data._id)) {
        setRestaurantDetails(data)
        return
      }

      setRestaurantDetails(restaurant.originalData || restaurant)
    } catch (err) {
      debugError("Error fetching restaurant details:", err)
      // Use the restaurant data we already have
      setRestaurantDetails(restaurant.originalData || restaurant)
    } finally {
      setLoadingDetails(false)
    }
  }

  const handleEditLocation = async (restaurant) => {
    await handleViewDetails(restaurant)
    setIsEditingLocation(true)
  }

  const handleSaveLocation = async () => {
    if (!selectedRestaurant) return

    const restaurantId = selectedRestaurant._id || selectedRestaurant.id
    const latitude = Number(locationForm.latitude)
    const longitude = Number(locationForm.longitude)

    if (!locationForm.zoneId) {
      alert("Please select a zone")
      return
    }
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !locationForm.formattedAddress) {
      alert("Please select a location from dropdown")
      return
    }

    try {
      setSavingLocation(true)
      const locationPayload = {
        zoneId: locationForm.zoneId,
        latitude,
        longitude,
        coordinates: [longitude, latitude],
        formattedAddress: locationForm.formattedAddress || "",
        address: locationForm.formattedAddress || "",
        addressLine1: locationForm.addressLine1 || locationForm.formattedAddress || "",
        addressLine2: locationForm.addressLine2 || "",
        area: locationForm.area || "",
        city: locationForm.city || "",
        state: locationForm.state || "",
        landmark: locationForm.landmark || "",
        pincode: locationForm.pincode || "",
        zipCode: locationForm.pincode || "",
        postalCode: locationForm.pincode || "",
      }

      const response = await adminAPI.updateRestaurantLocation(restaurantId, locationPayload)
      const updatedRestaurant = response?.data?.data?.restaurant

      if (updatedRestaurant?.location) {
        setRestaurantDetails((prev) => ({
          ...(prev || {}),
          ...updatedRestaurant,
          location: updatedRestaurant.location,
          onboarding: {
            ...(prev?.onboarding || {}),
            step1: {
              ...(prev?.onboarding?.step1 || {}),
              location: updatedRestaurant.location,
            },
          },
        }))

        setRestaurants((prev) =>
          prev.map((item) =>
            (item._id === restaurantId || item.id === restaurantId)
              ? {
                ...item,
                zone:
                  updatedRestaurant.location.area ||
                  updatedRestaurant.location.city ||
                  item.zone,
                originalData: {
                  ...(item.originalData || {}),
                  location: updatedRestaurant.location,
                },
              }
              : item,
          ),
        )
      }

      setIsEditingLocation(false)
      alert("Restaurant location updated successfully")
    } catch (err) {
      debugError("Error saving restaurant location:", err)
      alert(err?.response?.data?.message || "Failed to update restaurant location")
    } finally {
      setSavingLocation(false)
    }
  }

  useEffect(() => {
    if (!isEditingLocation || !selectedRestaurant) return

    const sourceRestaurant = restaurantDetails || selectedRestaurant?.originalData || selectedRestaurant
    const initialForm = normalizeLocationFormFromRestaurant(sourceRestaurant)
    setLocationForm(initialForm)
    setLocationEditError("")

    setZonesLoading(true)
    adminAPI.getZones({ limit: 1000 })
      .then((res) => {
        const list = res?.data?.data?.zones || res?.data?.data?.data?.zones || res?.data?.data?.zones || res?.data?.data || []
        setZones(Array.isArray(list) ? list : [])
      })
      .catch(() => setZones([]))
      .finally(() => setZonesLoading(false))

    // Init dropdown autocomplete after mount.
    requestAnimationFrame(() => initPlacesAutocomplete())

    return () => {
      placesAutocompleteRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditingLocation, selectedRestaurant, restaurantDetails?._id])

  const getDetailsEditSource = () => {
    return restaurantDetails || selectedRestaurant?.originalData || selectedRestaurant || null
  }

  const buildDetailsFormFromRestaurant = (restaurant) => {
    if (!restaurant) {
      return {
        name: "",
        pureVegRestaurant: false,
        ownerName: "",
        ownerEmail: "",
        ownerPhone: "",
        primaryContactNumber: "",
        email: "",
        estimatedDeliveryTime: "",
        openingTime: "",
        closingTime: "",
        outletTimings: getDefaultDays(),
        isActive: true,
        isFranchise: false,
        franchiseOwnDelivery: false,
      }
    }

    const openingTimeValue =
      restaurant.openingTime ||
      restaurant.deliveryTimings?.openingTime ||
      restaurant.onboarding?.step2?.deliveryTimings?.openingTime ||
      ""
    const closingTimeValue =
      restaurant.closingTime ||
      restaurant.deliveryTimings?.closingTime ||
      restaurant.onboarding?.step2?.deliveryTimings?.closingTime ||
      ""
    const estimatedDeliveryTimeValue =
      restaurant.estimatedDeliveryTime ||
      restaurant.onboarding?.step4?.estimatedDeliveryTime ||
      ""

    return {
      name: restaurant.restaurantName || restaurant.name || "",
      pureVegRestaurant:
        typeof restaurant.pureVegRestaurant === "boolean"
          ? restaurant.pureVegRestaurant
          : false,
      ownerName: restaurant.ownerName || "",
      ownerEmail: restaurant.ownerEmail || "",
      ownerPhone: restaurant.ownerPhone || restaurant.phone || "",
      primaryContactNumber: restaurant.primaryContactNumber || restaurant.ownerPhone || "",
      email: restaurant.email || restaurant.ownerEmail || "",
      estimatedDeliveryTime: estimatedDeliveryTimeValue,
      openingTime: openingTimeValue,
      closingTime: closingTimeValue,
      outletTimings: getDefaultDays(),
      isActive: restaurant.isActive !== false,
      isFranchise: restaurant.restaurantType === "franchise",
      franchiseOwnDelivery: restaurant.deliverySettings?.franchiseOwnDelivery === true,
    }
  }

  const handleStartEditDetails = async () => {
    const source = getDetailsEditSource()
    setDetailsForm(buildDetailsFormFromRestaurant(source))
    setProfileImageFile(null)
    setProfileImagePreview(getPrimaryRestaurantImage(source))
    setIsEditingLocation(true)
    setIsEditingDetails(true)
    try {
      const restaurantId = source._id || source.id
      const res = await restaurantAPI.getOutletTimingsByRestaurantId(restaurantId)
      const outletTimings = res?.data?.data?.outletTimings || res?.data?.outletTimings
      if (outletTimings && typeof outletTimings === 'object') {
        setDetailsForm(prev => ({ ...prev, outletTimings: { ...getDefaultDays(), ...outletTimings } }))
      }
    } catch (err) {
      debugError("Failed to fetch outlet timings", err)
    }
  }

  const handleCancelEditDetails = () => {
    setIsEditingDetails(false)
    setProfileImageFile(null)
    setProfileImagePreview("")
  }

  const handleSaveDetails = async () => {
    if (!selectedRestaurant) return
    const restaurantId = selectedRestaurant._id || selectedRestaurant.id

    try {
      setSavingDetails(true)

      let profileImage = undefined
      if (profileImageFile) {
        const imageValidationError = getImageValidationError(profileImageFile)
        if (imageValidationError) {
          toast.error(imageValidationError)
          setSavingDetails(false)
          return
        }
        const uploadRes = await uploadAPI.uploadMedia(profileImageFile, {
          folder: "tuggo/restaurant/profile",
        })
        const media = uploadRes?.data?.data?.file || uploadRes?.data?.data || uploadRes?.data?.file
        if (media?.url) {
          profileImage = { url: media.url, publicId: media.publicId || media.public_id }
        }
      }

      const normalizedOpeningTime = normalizeTimeValue(detailsForm.openingTime.trim())
      const normalizedClosingTime = normalizeTimeValue(detailsForm.closingTime.trim())

      const payload = {
        name: detailsForm.name.trim(),
        pureVegRestaurant: detailsForm.pureVegRestaurant === true,
        ownerName: detailsForm.ownerName.trim(),
        ownerEmail: detailsForm.ownerEmail.trim(),
        ownerPhone: detailsForm.ownerPhone.trim(),
        primaryContactNumber: detailsForm.primaryContactNumber.trim(),
        email: detailsForm.email.trim(),
        estimatedDeliveryTime: detailsForm.estimatedDeliveryTime.trim(),
        openingTime: normalizedOpeningTime,
        closingTime: normalizedClosingTime,
        isActive: detailsForm.isActive,
        restaurantType: detailsForm.isFranchise ? "franchise" : "independent",
        franchiseOwnDelivery: detailsForm.isFranchise && detailsForm.franchiseOwnDelivery === true,
      }

      if (profileImage) {
        payload.profileImage = profileImage
      }

      const response = await adminAPI.updateRestaurant(restaurantId, payload)
      const updatedRestaurant = response?.data?.data?.restaurant

      // Update outlet timings
      if (detailsForm.outletTimings) {
        await adminAPI.updateRestaurantOutletTimings(restaurantId, detailsForm.outletTimings)
      }

      if (updatedRestaurant) {
        setRestaurantDetails(updatedRestaurant)
        setRestaurants((prev) =>
          prev.map((item) =>
            (item._id === restaurantId || item.id === restaurantId)
              ? {
                ...item,
                name: updatedRestaurant.name || item.name,
                ownerName: updatedRestaurant.ownerName || item.ownerName,
                ownerPhone: updatedRestaurant.ownerPhone || updatedRestaurant.phone || item.ownerPhone,
                zone: updatedRestaurant.location?.area || updatedRestaurant.location?.city || item.zone,
                isActive: updatedRestaurant.isActive !== false,
                approvalStatus: normalizeApprovalStatus(updatedRestaurant),
                logo: getPrimaryRestaurantImage(updatedRestaurant, item.logo),
                restaurantType: updatedRestaurant.restaurantType || "independent",
                originalData: {
                  ...(item.originalData || {}),
                  ...updatedRestaurant,
                },
              }
              : item,
          ),
        )
      }

      setIsEditingDetails(false)
      setProfileImageFile(null)
      alert("Restaurant details updated successfully")
    } catch (err) {
      debugError("Error updating restaurant details:", err)
      alert(err?.response?.data?.message || "Failed to update restaurant details")
    } finally {
      setSavingDetails(false)
    }
  }

  const closeDetailsModal = () => {
    setIsEditingDetails(false)
    setProfileImageFile(null)
    setProfileImagePreview("")
    setIsEditingLocation(false)
    setLocationEditError("")
    setSelectedRestaurant(null)
    setRestaurantDetails(null)
  }

  const handleDownloadMenuPdf = async (restaurant) => {
    const restaurantId = restaurant?._id || restaurant?.id
    if (!restaurantId) {
      alert("Restaurant ID not found")
      return
    }

    try {
      // Try method 1: Direct blob download via admin endpoint (auth via axios interceptor)
      try {
        const blobResponse = await adminAPI.downloadRestaurantMenuPdf(restaurantId)
        const blob = blobResponse?.data
        if (!(blob instanceof Blob)) {
          throw new Error('Invalid PDF response from server')
        }

        const blobUrl = window.URL.createObjectURL(blob)
        const link = document.createElement("a")
        link.href = blobUrl
        link.download = `${restaurant?.restaurantName || "menu"}.pdf`
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        window.URL.revokeObjectURL(blobUrl)
        return
      } catch (blobError) {
        console.warn('Direct download failed, trying fallback method:', blobError)
        
        // Fallback method 2: Try to get the signed URL from backend
        const response = await adminAPI.getRestaurantMenuPdfUrl(restaurantId)
        let url = response?.data?.data?.url || response?.data?.data?.menuPdfUrl
        
        if (!url) {
          url = restaurant?.originalData?.menuPdf || restaurant?.menuPdf
          if (!url) {
            alert("Menu PDF not available")
            return
          }
        }

        // Try to download from the URL
        const urlResponse = await fetch(url, {
          headers: {
            'Accept': 'application/pdf'
          }
        })
        
        if (!urlResponse.ok) {
          throw new Error(`Failed to fetch PDF from URL: ${urlResponse.status}`)
        }
        
        const urlBlob = await urlResponse.blob()
        const urlBlobUrl = window.URL.createObjectURL(urlBlob)
        const urlLink = document.createElement("a")
        urlLink.href = urlBlobUrl
        urlLink.download = `${restaurant?.restaurantName || "menu"}.pdf`
        document.body.appendChild(urlLink)
        urlLink.click()
        document.body.removeChild(urlLink)
        window.URL.revokeObjectURL(urlBlobUrl)
      }
    } catch (err) {
      console.error('Download error:', err)
      
      // Try to extract meaningful error message
      let errorMsg = 'Failed to download menu PDF. Please try again.'
      
      if (err?.response?.data?.message) {
        errorMsg = err.response.data.message
      } else if (err?.message) {
        errorMsg = err.message
      } else if (typeof err === 'string') {
        errorMsg = err
      }
      
      // Check if it's a 404 - menu PDF not available
      if (errorMsg.includes('404') || errorMsg.includes('not found') || errorMsg.includes('not uploaded')) {
        errorMsg += '\n\nPlease ensure a menu PDF has been uploaded for this restaurant.'
      }
      
      alert(errorMsg)
    }
  }

  // Handle ban/unban restaurant
  const handleBanRestaurant = (restaurant) => {
    if (!restaurant) return
    const isBanned = Boolean(restaurant.isBanned || !restaurant.isActive || restaurant.status === "rejected")
    setBanConfirmDialog({
      restaurant,
      action: isBanned ? 'unban' : 'ban'
    })
  }

  const confirmBanRestaurant = async () => {
    if (!banConfirmDialog) return

    const { restaurant, action } = banConfirmDialog
    const isBanning = action === 'ban'
    const newStatus = !isBanning // false for ban, true for unban

    try {
      setBanning(true)
      const restaurantId = restaurant._id || restaurant.id

      // Update restaurant status via API
      try {
        await adminAPI.updateRestaurantStatus(restaurantId, newStatus)

        // Update local state on success
        setRestaurants(prevRestaurants =>
          prevRestaurants.map(r =>
            r.id === restaurant.id || r._id === restaurant._id
              ? {
                  ...r,
                  isActive: newStatus,
                  isBanned: !newStatus,
                  approvalStatus: newStatus ? "approved" : "banned",
                  originalData: {
                    ...r.originalData,
                    status: newStatus ? "approved" : "rejected",
                    rejectionReason: newStatus ? "" : "Disabled by admin",
                    isBanned: !newStatus,
                    isActive: newStatus,
                  }
                }
              : r
          )
        )

        // If selectedRestaurant is currently open in modal, update it as well
        setSelectedRestaurant(prev => {
          if (!prev) return null
          if (prev.id === restaurant.id || prev._id === restaurant._id) {
            return {
              ...prev,
              isActive: newStatus,
              isBanned: !newStatus,
              approvalStatus: newStatus ? "approved" : "banned"
            }
          }
          return prev
        })
        setRestaurantDetails(prev => {
          if (!prev) return null
          if (prev.id === restaurant.id || prev._id === restaurant._id) {
            return {
              ...prev,
              status: newStatus ? "approved" : "rejected",
              rejectionReason: newStatus ? "" : "Disabled by admin",
              isBanned: !newStatus,
              isActive: newStatus
            }
          }
          return prev
        })

        // Close dialog
        setBanConfirmDialog(null)

        // Show success message
        debugLog(`Restaurant ${isBanning ? 'banned' : 'unbanned'} successfully`)
      } catch (apiErr) {
        debugError("API Error:", apiErr)
        alert(`Failed to ${action} restaurant: ${apiErr?.response?.data?.message || apiErr.message || 'Unknown error'}`)
      }

    } catch (err) {
      debugError("Error banning/unbanning restaurant:", err)
      alert(`Failed to ${action} restaurant. Please try again.`)
    } finally {
      setBanning(false)
    }
  }

  const cancelBanRestaurant = () => {
    setBanConfirmDialog(null)
  }

  // Handle delete restaurant
  const handleDeleteRestaurant = (restaurant) => {
    setDeleteConfirmDialog({ restaurant })
  }

  const confirmDeleteRestaurant = async () => {
    if (!deleteConfirmDialog) return

    const { restaurant } = deleteConfirmDialog

    try {
      setDeleting(true)
      const restaurantId = restaurant._id || restaurant.id

      // Delete restaurant via API
      try {
        await adminAPI.deleteRestaurant(restaurantId)

        // Remove from local state on success
        setRestaurants(prevRestaurants =>
          prevRestaurants.filter(r =>
            r.id !== restaurant.id && r._id !== restaurant._id
          )
        )

        // Close dialog
        setDeleteConfirmDialog(null)

        // Show success message
        alert(`Restaurant "${restaurant.name}" deleted successfully!`)
      } catch (apiErr) {
        debugError("API Error:", apiErr)
        alert(apiErr.response?.data?.message || "Failed to delete restaurant. Please try again.")
      }

    } catch (err) {
      debugError("Error deleting restaurant:", err)
      alert("Failed to delete restaurant. Please try again.")
    } finally {
      setDeleting(false)
    }
  }

  const cancelDeleteRestaurant = () => {
    setDeleteConfirmDialog(null)
  }

  // Handle export functionality
  const handleExport = () => {
    const dataToExport = filteredRestaurants.length > 0 ? filteredRestaurants : restaurants
    const filename = "restaurants_list"
    exportRestaurantsToPDF(dataToExport, filename)
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="max-w-7xl mx-auto">
        {/* Page Header */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold text-slate-900">Restaurants List</h1>
            </div>

          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 mb-6">
          {/* Total Restaurants */}
          <button
            type="button"
            onClick={() => setFilters(prev => ({ ...prev, all: "All", restaurantType: "all" }))}
            className={`text-left bg-white rounded-xl shadow-sm border p-4 transition-all duration-200 cursor-pointer hover:shadow-md ${
              (filters.all === "All" && filters.restaurantType === "all")
                ? "border-blue-500 ring-2 ring-blue-500/20 shadow-sm"
                : "border-slate-200 hover:border-slate-300"
            }`}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-slate-600 mb-1">Total Outlets</p>
                <p className="text-xl font-bold text-slate-900">{totalRestaurants}</p>
              </div>
              <div className="w-9 h-9 rounded-lg bg-blue-100 flex items-center justify-center">
                <MapPin className="w-5 h-5 text-blue-600" />
              </div>
            </div>
          </button>

          {/* Franchise Outlets */}
          <button
            type="button"
            onClick={() => setFilters(prev => ({ ...prev, all: "All", restaurantType: "franchise" }))}
            className={`text-left bg-white rounded-xl shadow-sm border p-4 transition-all duration-200 cursor-pointer hover:shadow-md ${
              filters.restaurantType === "franchise"
                ? "border-purple-600 ring-2 ring-purple-600/30 shadow-sm bg-purple-50/30"
                : "border-slate-200 hover:border-slate-300"
            }`}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-bold text-purple-700 mb-1">🏢 Franchise</p>
                <p className="text-xl font-bold text-purple-900">{franchiseCount}</p>
              </div>
              <div className="w-9 h-9 rounded-lg bg-purple-100 flex items-center justify-center">
                <Package className="w-5 h-5 text-purple-700" />
              </div>
            </div>
          </button>

          {/* Independent Outlets */}
          <button
            type="button"
            onClick={() => setFilters(prev => ({ ...prev, all: "All", restaurantType: "independent" }))}
            className={`text-left bg-white rounded-xl shadow-sm border p-4 transition-all duration-200 cursor-pointer hover:shadow-md ${
              filters.restaurantType === "independent"
                ? "border-indigo-600 ring-2 ring-indigo-600/20 shadow-sm"
                : "border-slate-200 hover:border-slate-300"
            }`}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-slate-600 mb-1">Independent</p>
                <p className="text-xl font-bold text-slate-900">{independentCount}</p>
              </div>
              <div className="w-9 h-9 rounded-lg bg-indigo-100 flex items-center justify-center">
                <Building2 className="w-5 h-5 text-indigo-600" />
              </div>
            </div>
          </button>

          {/* Active Restaurants */}
          <button
            type="button"
            onClick={() => setFilters(prev => ({ ...prev, all: "Active" }))}
            className={`text-left bg-white rounded-xl shadow-sm border p-4 transition-all duration-200 cursor-pointer hover:shadow-md ${
              filters.all === "Active"
                ? "border-emerald-500 ring-2 ring-emerald-500/20 shadow-sm"
                : "border-slate-200 hover:border-slate-300"
            }`}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-slate-600 mb-1">Active Outlets</p>
                <p className="text-xl font-bold text-slate-900">{activeRestaurants}</p>
              </div>
              <div className="w-9 h-9 rounded-lg bg-green-100 flex items-center justify-center">
                <Building2 className="w-5 h-5 text-green-600" />
              </div>
            </div>
          </button>

          {/* Banned Restaurants */}
          <button
            type="button"
            onClick={() => setFilters(prev => ({ ...prev, all: "Banned" }))}
            className={`text-left bg-white rounded-xl shadow-sm border p-4 transition-all duration-200 cursor-pointer hover:shadow-md ${
              filters.all === "Banned" || filters.all === "Inactive"
                ? "border-rose-500 ring-2 ring-rose-500/20 shadow-sm"
                : "border-slate-200 hover:border-slate-300"
            }`}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-slate-600 mb-1">Banned</p>
                <p className="text-xl font-bold text-slate-900">{bannedRestaurants}</p>
              </div>
              <div className="w-9 h-9 rounded-lg bg-red-100 flex items-center justify-center">
                <ShieldX className="w-5 h-5 text-red-600" />
              </div>
            </div>
          </button>
        </div>

        {/* Restaurants List Section */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-xl font-bold text-slate-900">Restaurants List</h2>
              {/* Restaurant Model Tabs */}
              <div className="flex items-center bg-purple-50/80 border border-purple-200/60 p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setFilters(prev => ({ ...prev, restaurantType: "all" }))}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                    filters.restaurantType === "all" || !filters.restaurantType
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  All Outlets ({totalRestaurants})
                </button>
                <button
                  type="button"
                  onClick={() => setFilters(prev => ({ ...prev, restaurantType: "independent" }))}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                    filters.restaurantType === "independent"
                      ? "bg-white text-blue-700 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Independent ({independentCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilters(prev => ({ ...prev, restaurantType: "franchise" }))}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                    filters.restaurantType === "franchise"
                      ? "bg-purple-700 text-white shadow-sm"
                      : "text-purple-700 hover:text-purple-900"
                  }`}
                >
                  🏢 Franchise List ({franchiseCount})
                </button>
              </div>

              {/* Status Filter */}
              <div className="flex items-center bg-slate-100 p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setFilters(prev => ({ ...prev, all: "All" }))}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                    filters.all === "All"
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  All Status
                </button>
                <button
                  type="button"
                  onClick={() => setFilters(prev => ({ ...prev, all: "Active" }))}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                    filters.all === "Active"
                      ? "bg-white text-emerald-700 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Active ({activeRestaurants})
                </button>
                <button
                  type="button"
                  onClick={() => setFilters(prev => ({ ...prev, all: "Banned" }))}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                    filters.all === "Banned" || filters.all === "Inactive"
                      ? "bg-white text-rose-700 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Banned ({bannedRestaurants})
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={() => navigate("/admin/food/restaurants/add")}
                className="px-4 py-2.5 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-2 transition-all"
              >
                <Plus className="w-4 h-4" />
                <span>Add Restaurant</span>
              </button>
              <div className="relative flex-1 sm:flex-initial min-w-[250px]">
                <input
                  type="text"
                  placeholder="Ex: search by Restaurant n"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10 pr-4 py-2.5 w-full text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              </div>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-2 transition-all">
                    <Download className="w-4 h-4" />
                    <span>Export</span>
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 bg-white border border-slate-200 rounded-lg shadow-lg z-50 animate-in fade-in-0 zoom-in-95 duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95">
                  <DropdownMenuLabel>Export Format</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleExport} className="cursor-pointer flex items-center gap-2">
                    <FileText className="w-4 h-4" />
                    PDF
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto">
            {loading ? (
              <div className="flex items-center justify-center py-20">
                <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
                <span className="ml-3 text-slate-600">Loading restaurants...</span>
              </div>
            ) : error ? (
              <div className="flex flex-col items-center justify-center py-20">
                <p className="text-lg font-semibold text-red-600 mb-1">Error Loading Data</p>
                <p className="text-sm text-slate-500 mb-4">{error}</p>
                <button
                  type="button"
                  onClick={() => navigate("/admin/login", { replace: true, state: { from: "/admin/food/restaurants" } })}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                >
                  Log in as admin
                </button>
              </div>
            ) : (
              <table className="w-full">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('sl')}
                    >
                      <div className="flex items-center gap-1">
                        <span>SL</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'sl' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('name')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Restaurant Info</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'name' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('owner')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Owner Info</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'owner' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('zone')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Zone</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'zone' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('rating')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Rating</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'rating' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('status')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Status</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'status' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th className="px-6 py-4 text-center text-[10px] font-bold text-slate-700 uppercase tracking-wider">Action</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-slate-100">
                  {filteredRestaurants.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-6 py-20 text-center">
                        <div className="flex flex-col items-center justify-center">
                          <p className="text-lg font-semibold text-slate-700 mb-1">No Data Found</p>
                          <p className="text-sm text-slate-500">No restaurants match your search</p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    paginatedRestaurants.map((restaurant, index) => {
                      const absoluteIndex = (currentPage - 1) * itemsPerPage + index + 1
                      const menuPdfUrl = normalizeFileUrl(
                        restaurant.originalData?.menuPdf || restaurant.menuPdf
                      )
                      return (
                      <tr
                        key={restaurant.id}
                        className="hover:bg-slate-50 transition-colors"
                      >
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span className="text-sm font-medium text-slate-700">{absoluteIndex}</span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-3">
                            <div 
                              className="w-10 h-10 rounded-full overflow-hidden bg-slate-100 flex items-center justify-center shrink-0 cursor-pointer hover:opacity-80 transition-all border border-slate-100"
                              onClick={() => handleViewDetails(restaurant)}
                            >
                              <img
                                src={restaurant.logo}
                                alt={restaurant.name}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  e.target.src = PLACEHOLDER_40
                                }}
                              />
                            </div>
                            <div className="flex flex-col">
                              <span 
                                className="text-sm font-medium text-slate-900 cursor-pointer hover:text-blue-600 transition-colors"
                                onClick={() => handleViewDetails(restaurant)}
                              >
                                {restaurant.name}
                              </span>
                              <span className="text-xs text-slate-500">ID #{formatRestaurantId(restaurant.originalData?.restaurantId || restaurant.originalData?._id || restaurant._id || restaurant.id)}</span>
                              <span className="text-xs text-slate-500">{renderStars(restaurant.rating)}</span>
                              {restaurant.restaurantType === 'franchise' ? (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200 w-fit mt-1">
                                  <Building2 className="w-2.5 h-2.5" />
                                  Franchise
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200 w-fit mt-1">
                                  Independent
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-col">
                            <span className="text-sm font-medium text-slate-900">{restaurant.ownerName}</span>
                            <span className="text-xs text-slate-500">{formatPhone(restaurant.ownerPhone)}</span>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span className="text-sm text-slate-700">{restaurant.zone}</span>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                            <span className="text-sm font-semibold text-slate-900">
                              {(Number(restaurant.rating) || 0).toFixed(1)}
                            </span>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex flex-col gap-1">
                            <span className={`inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${approvalStatusBadgeClass(restaurant.approvalStatus)}`}>
                              {restaurant.isBanned ? (
                                <ShieldX className="w-3 h-3 text-red-600" />
                              ) : (
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              )}
                              {approvalStatusLabel(restaurant.approvalStatus)}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              Outlet: {restaurant.isBanned ? "Banned" : (restaurant.isActive ? "Active" : "Inactive")}
                            </span>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-center">
                          <div className="flex items-center justify-center gap-2">
                            {menuPdfUrl && (
                              <button
                                type="button"
                                onClick={() => handleDownloadMenuPdf(restaurant)}
                                className="inline-flex items-center gap-1.5 px-2 py-1 rounded text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                                title="Download Menu PDF"
                              >
                                <FileText className="w-3.5 h-3.5" />
                                <span>Download Menu</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setFranchiseModalRestaurant(restaurant)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                                restaurant.restaurantType === 'franchise'
                                  ? 'bg-purple-100 text-purple-800 hover:bg-purple-200 border border-purple-300'
                                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200'
                              }`}
                              title="Franchise Stock & Daily Reports"
                            >
                              <Package className="w-3.5 h-3.5" />
                              <span>Stock & Reports</span>
                            </button>
                            <button
                              onClick={() => handleViewDetails(restaurant)}
                              className="p-1.5 rounded text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                              title="View Details"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {restaurant.isBanned || !restaurant.isActive ? (
                              <button
                                onClick={() => handleBanRestaurant(restaurant)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-colors cursor-pointer"
                                title="Unban Restaurant"
                              >
                                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Unban</span>
                              </button>
                            ) : (
                              <button
                                onClick={() => handleBanRestaurant(restaurant)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors cursor-pointer"
                                title="Ban Restaurant"
                              >
                                <ShieldX className="w-3.5 h-3.5" />
                                <span>Ban</span>
                              </button>
                            )}
                            <button
                              onClick={() => handleDeleteRestaurant(restaurant)}
                              className="p-1.5 rounded text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                              title="Delete Restaurant"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    )})
                  )}
                </tbody>
              </table>
            )}
          </div>
          
          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between mt-6 pt-4 border-t border-slate-200">
              <div className="text-sm text-slate-500">
                Showing {((currentPage - 1) * itemsPerPage) + 1} to {Math.min(currentPage * itemsPerPage, filteredRestaurants.length)} of {filteredRestaurants.length} restaurants
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="px-3 py-1 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-50 transition-colors"
                >
                  Previous
                </button>
                <div className="flex items-center gap-1">
                  {[...Array(Math.min(5, totalPages))].map((_, idx) => {
                    // Show pages around current page
                    let pageNum = currentPage;
                    if (totalPages <= 5) {
                      pageNum = idx + 1;
                    } else if (currentPage <= 3) {
                      pageNum = idx + 1;
                    } else if (currentPage >= totalPages - 2) {
                      pageNum = totalPages - 4 + idx;
                    } else {
                      pageNum = currentPage - 2 + idx;
                    }
                    
                    return (
                      <button
                        key={pageNum}
                        onClick={() => setCurrentPage(pageNum)}
                        className={`w-8 h-8 flex items-center justify-center rounded-lg text-sm font-medium transition-colors ${
                          currentPage === pageNum 
                            ? "bg-blue-600 text-white" 
                            : "bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {pageNum}
                      </button>
                    );
                  })}
                </div>
                <button
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="px-3 py-1 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-50 transition-colors"
                >
                  Next
                </button>
              </div>
            </div>
          )}

          {/* End of list indicator */}
          {!loading && filteredRestaurants.length > 0 && (!totalPages || currentPage === totalPages) && (
            <div className="flex items-center justify-center gap-3 pt-8 pb-2 text-slate-400 select-none">
              <div className="h-px w-20 bg-slate-200" />
              <span className="text-xs font-semibold tracking-widest uppercase text-slate-400">
                jharkhandrasoi
              </span>
              <div className="h-px w-20 bg-slate-200" />
            </div>
          )}
        </div>
      </div>

      {/* Restaurant Details Modal */}
      {selectedRestaurant && (
        <div
          className="fixed inset-0 bg-slate-900/10 backdrop-blur-md z-100 flex items-center justify-center p-4 lg:p-8 transition-all duration-300"
          onClick={closeDetailsModal}
        >
          <div
            className="bg-white rounded-3xl shadow-[0_32px_64px_-12px_rgba(0,0,0,0.14)] border border-slate-200/60 max-w-4xl w-full max-h-[92vh] overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-400"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-8 py-6 border-b border-slate-100 flex items-center justify-between bg-white/80 backdrop-blur-md sticky top-0 z-10">
              <div>
                <h2 className="text-2xl font-bold text-slate-900">Restaurant Details</h2>
                <p className="text-sm text-slate-500 mt-1">Detailed overview and information</p>
              </div>
              <div className="flex items-center gap-2">
                {!isEditingDetails ? (
                  <>
                    <button
                      type="button"
                      onClick={() => handleBanRestaurant(restaurantDetails || selectedRestaurant)}
                      className={`px-3 py-2 rounded-xl text-sm font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
                        (restaurantDetails?.isBanned || restaurantDetails?.status === "rejected" || selectedRestaurant?.isBanned || !selectedRestaurant?.isActive)
                          ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                          : "bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200"
                      }`}
                    >
                      {(restaurantDetails?.isBanned || restaurantDetails?.status === "rejected" || selectedRestaurant?.isBanned || !selectedRestaurant?.isActive) ? (
                        <>
                          <ShieldCheck className="w-4 h-4" />
                          <span>Unban Restaurant</span>
                        </>
                      ) : (
                        <>
                          <ShieldX className="w-4 h-4" />
                          <span>Ban Restaurant</span>
                        </>
                      )}
                    </button>
                    <button
                      onClick={handleStartEditDetails}
                      className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors cursor-pointer"
                    >
                      Edit Details
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={handleCancelEditDetails}
                      disabled={savingDetails}
                      className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium transition-colors disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleSaveDetails}
                      disabled={savingDetails}
                      className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors disabled:opacity-60 flex items-center gap-2"
                    >
                      {savingDetails && <Loader2 className="w-4 h-4 animate-spin" />}
                      {savingDetails ? "Saving..." : "Save Changes"}
                    </button>
                  </>
                )}
                <button
                  onClick={closeDetailsModal}
                  className="p-2.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-all duration-200 bg-slate-50"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Content - Scrollable area */}
            <div className="p-8 overflow-y-auto">
              {loadingDetails && (
                <div className="flex flex-col items-center justify-center py-24">
                  <div className="relative">
                    <div className="w-12 h-12 rounded-full border-4 border-slate-100"></div>
                    <div className="absolute inset-0 w-12 h-12 rounded-full border-4 border-blue-600 border-t-transparent animate-spin"></div>
                  </div>
                  <span className="mt-4 text-slate-500 font-medium tracking-wide">Fetching restaurant data...</span>
                </div>
              )}
              {!loadingDetails && isEditingDetails && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="md:col-span-2">
                      <p className="text-xs text-slate-500 mb-2">Profile Image</p>
                      <div className="flex items-center gap-4">
                        <div className="w-24 h-24 rounded-xl overflow-hidden bg-slate-100 border border-slate-200">
                          {profileImagePreview ? (
                            <img src={profileImagePreview} alt="Profile preview" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-slate-400">
                              <ImageIcon className="w-6 h-6" />
                            </div>
                          )}
                        </div>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            setProfileImageFile(file || null)
                            if (file) {
                              const localUrl = URL.createObjectURL(file)
                              setProfileImagePreview(localUrl)
                            }
                          }}
                          className="block w-full text-sm text-slate-700 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-slate-100 file:text-slate-700 hover:file:bg-slate-200"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Restaurant Name</label>
                      <input type="text" value={detailsForm.name} onChange={(e) => setDetailsForm((prev) => ({ ...prev, name: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Pure Veg</label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setDetailsForm((prev) => ({ ...prev, pureVegRestaurant: true }))}
                          className={`px-3 py-1.5 text-xs rounded-full border ${
                            detailsForm.pureVegRestaurant === true
                              ? "bg-green-600 text-white border-green-600"
                              : "bg-white text-slate-700 border-slate-300"
                          }`}
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailsForm((prev) => ({ ...prev, pureVegRestaurant: false }))}
                          className={`px-3 py-1.5 text-xs rounded-full border ${
                            detailsForm.pureVegRestaurant === false
                              ? "bg-slate-900 text-white border-slate-900"
                              : "bg-white text-slate-700 border-slate-300"
                          }`}
                        >
                          No
                        </button>
                      </div>
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-xs text-slate-500 mb-1">Outlet Type</label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setDetailsForm((prev) => ({ ...prev, isFranchise: false }))}
                          className={`px-3 py-1.5 text-xs rounded-full border ${
                            !detailsForm.isFranchise
                              ? "bg-blue-600 text-white border-blue-600"
                              : "bg-white text-slate-700 border-slate-300"
                          }`}
                        >
                          Independent Restaurant
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailsForm((prev) => ({ ...prev, isFranchise: true }))}
                          className={`px-3 py-1.5 text-xs rounded-full border ${
                            detailsForm.isFranchise
                              ? "bg-purple-700 text-white border-purple-700"
                              : "bg-white text-slate-700 border-slate-300"
                          }`}
                        >
                          🏢 Franchise Outlet
                        </button>
                      </div>
                    </div>
                    {detailsForm.isFranchise && (
                      <div className="md:col-span-2">
                        <label className="block text-xs text-slate-500 mb-1">Franchise Delivery (who delivers new orders)</label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDetailsForm((prev) => ({ ...prev, franchiseOwnDelivery: false }))}
                            className={`px-3 py-1.5 text-xs rounded-full border ${
                              detailsForm.franchiseOwnDelivery !== true
                                ? "bg-blue-600 text-white border-blue-600"
                                : "bg-white text-slate-700 border-slate-300"
                            }`}
                          >
                            Platform delivery
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailsForm((prev) => ({ ...prev, franchiseOwnDelivery: true }))}
                            className={`px-3 py-1.5 text-xs rounded-full border ${
                              detailsForm.franchiseOwnDelivery === true
                                ? "bg-purple-700 text-white border-purple-700"
                                : "bg-white text-slate-700 border-slate-300"
                            }`}
                          >
                            Own delivery boys
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1">
                          {detailsForm.franchiseOwnDelivery === true
                            ? "The franchise assigns its own approved riders. Delivery fee stays with admin; COD cash goes to the franchise. Falls back to platform riders if it has no approved rider."
                            : "Platform delivery partners deliver this outlet's orders, like any restaurant."}{" "}
                          Applies to new orders only.
                        </p>
                      </div>
                    )}
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Restaurant Email</label>
                      <input type="email" value={detailsForm.email} onChange={(e) => setDetailsForm((prev) => ({ ...prev, email: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Owner Name</label>
                      <input type="text" value={detailsForm.ownerName} onChange={(e) => setDetailsForm((prev) => ({ ...prev, ownerName: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Owner Email</label>
                      <input type="email" value={detailsForm.ownerEmail} onChange={(e) => setDetailsForm((prev) => ({ ...prev, ownerEmail: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Owner Phone</label>
                      <input type="text" value={detailsForm.ownerPhone} onChange={(e) => setDetailsForm((prev) => ({ ...prev, ownerPhone: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Primary Contact</label>
                      <input type="text" value={detailsForm.primaryContactNumber} onChange={(e) => setDetailsForm((prev) => ({ ...prev, primaryContactNumber: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div className="md:col-span-2 pt-4 border-t border-slate-100">
                      <h4 className="text-sm font-medium text-slate-900 mb-3 flex items-center gap-2">
                        <Clock className="w-4 h-4 text-slate-500" />
                        Day-wise Outlet Timings
                      </h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map(day => (
                          <div key={day} className="flex items-center gap-3 p-3 rounded-lg border border-slate-200 bg-slate-50/50">
                            <div className="flex items-center gap-2 w-28">
                              <input
                                type="checkbox"
                                checked={detailsForm.outletTimings?.[day]?.isOpen !== false}
                                onChange={(e) => setDetailsForm(prev => ({
                                  ...prev,
                                  outletTimings: {
                                    ...prev.outletTimings,
                                    [day]: { ...prev.outletTimings?.[day], isOpen: e.target.checked }
                                  }
                                }))}
                                className="h-4 w-4 rounded border-slate-300 text-blue-600"
                              />
                              <span className="text-sm font-medium text-slate-700">{day}</span>
                            </div>
                            {detailsForm.outletTimings?.[day]?.isOpen !== false ? (
                              <div className="flex flex-1 items-center gap-2">
                                <input
                                  type="time"
                                  value={detailsForm.outletTimings?.[day]?.openingTime || "09:00"}
                                  onChange={(e) => setDetailsForm(prev => ({
                                    ...prev,
                                    outletTimings: {
                                      ...prev.outletTimings,
                                      [day]: { ...prev.outletTimings?.[day], openingTime: e.target.value }
                                    }
                                  }))}
                                  className="px-2 py-1.5 rounded-md border border-slate-300 text-xs w-24"
                                />
                                <span className="text-slate-400 text-xs">to</span>
                                <input
                                  type="time"
                                  value={detailsForm.outletTimings?.[day]?.closingTime || "22:00"}
                                  onChange={(e) => setDetailsForm(prev => ({
                                    ...prev,
                                    outletTimings: {
                                      ...prev.outletTimings,
                                      [day]: { ...prev.outletTimings?.[day], closingTime: e.target.value }
                                    }
                                  }))}
                                  className="px-2 py-1.5 rounded-md border border-slate-300 text-xs w-24"
                                />
                              </div>
                            ) : (
                              <div className="flex-1 text-sm text-red-500 font-medium px-2 py-1.5">Closed</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Estimated Delivery Time</label>
                      <input type="text" value={detailsForm.estimatedDeliveryTime} onChange={(e) => setDetailsForm((prev) => ({ ...prev, estimatedDeliveryTime: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div className="md:col-span-2 flex items-center gap-3">
                      <input
                        id="restaurant-status-active"
                        type="checkbox"
                        checked={detailsForm.isActive}
                        onChange={(e) => setDetailsForm((prev) => ({ ...prev, isActive: e.target.checked }))}
                        className="h-4 w-4 rounded border-slate-300 text-blue-600"
                      />
                      <label htmlFor="restaurant-status-active" className="text-sm text-slate-700">
                        Restaurant is active
                      </label>
                    </div>
                  </div>
                </div>
              )}
              {!loadingDetails && !isEditingDetails && (restaurantDetails || selectedRestaurant) && (() => {
                const r = restaurantDetails || selectedRestaurant?.originalData || selectedRestaurant
                const detailsApprovalStatus = normalizeApprovalStatus(r)
                const profileImgUrl = getPrimaryRestaurantImage(r)
                const coverImages = Array.isArray(r?.coverImages) ? r.coverImages.map(normalizeImageUrl).filter(Boolean) : []
                const hasFlatAddress = r?.addressLine1 || r?.area || r?.city || r?.state || r?.pincode
                const flatAddress = [r?.addressLine1, r?.addressLine2, r?.area, r?.city, r?.state, r?.pincode, r?.landmark].filter(Boolean).join(", ")
                const menuImages = Array.isArray(r?.menuImages) ? r.menuImages.map(normalizeImageUrl).filter(Boolean) : []
                const menuPdfUrl = normalizeFileUrl(r?.menuPdf || r?.onboarding?.step2?.menuPdf)
                const cuisinesList =
                  (Array.isArray(r?.cuisines) && r.cuisines.length ? r.cuisines : null) ||
                  (Array.isArray(r?.onboarding?.step2?.cuisines) && r.onboarding.step2.cuisines.length ? r.onboarding.step2.cuisines : null) ||
                  null
                const openingTimeVal = r?.openingTime || r?.deliveryTimings?.openingTime || r?.onboarding?.step2?.deliveryTimings?.openingTime || ""
                const closingTimeVal = r?.closingTime || r?.deliveryTimings?.closingTime || r?.onboarding?.step2?.deliveryTimings?.closingTime || ""
                const openDaysVal =
                  (Array.isArray(r?.openDays) && r.openDays.length ? r.openDays : null) ||
                  (Array.isArray(r?.onboarding?.step2?.openDays) && r.onboarding.step2.openDays.length ? r.onboarding.step2.openDays : null) ||
                  null
                const offerVal = r?.offer || r?.onboarding?.step4?.offer || ""
                const estimatedDeliveryTimeVal = r?.estimatedDeliveryTime || r?.onboarding?.step4?.estimatedDeliveryTime || ""
                const featuredDishVal = r?.featuredDish || r?.onboarding?.step4?.featuredDish || ""
                const featuredPriceVal = r?.featuredPrice ?? r?.onboarding?.step4?.featuredPrice
                const diningSettingsVal = r?.diningSettings || r?.onboarding?.step4?.diningSettings || null
                const panDocumentUrl = typeof r?.panImage === "string" ? r.panImage : (r?.panImage?.url || r?.onboarding?.step3?.pan?.image?.url || "")
                const gstDocumentUrl = typeof r?.gstImage === "string" ? r.gstImage : (r?.gstImage?.url || r?.onboarding?.step3?.gst?.image?.url || "")
                const fssaiDocumentUrl = typeof r?.fssaiImage === "string" ? r.fssaiImage : (r?.fssaiImage?.url || r?.onboarding?.step3?.fssai?.image?.url || "")
                const hasPanSection = Boolean(r?.panNumber || r?.nameOnPan || panDocumentUrl || r?.onboarding?.step3?.pan?.panNumber || r?.onboarding?.step3?.pan?.nameOnPan)
                const hasGstSection = Boolean(
                  r?.gstNumber ||
                  r?.gstLegalName ||
                  r?.gstAddress ||
                  gstDocumentUrl ||
                  r?.onboarding?.step3?.gst?.gstNumber ||
                  r?.onboarding?.step3?.gst?.legalName ||
                  r?.onboarding?.step3?.gst?.address
                )
                const hasFssaiSection = Boolean(
                  r?.fssaiNumber ||
                  r?.fssaiExpiry ||
                  fssaiDocumentUrl ||
                  r?.onboarding?.step3?.fssai?.registrationNumber ||
                  r?.onboarding?.step3?.fssai?.expiryDate
                )
                const hasBankSection = Boolean(
                  r?.accountNumber ||
                  r?.ifscCode ||
                  r?.accountHolderName ||
                  r?.accountType ||
                  r?.onboarding?.step3?.bank?.accountNumber ||
                  r?.onboarding?.step3?.bank?.ifscCode ||
                  r?.onboarding?.step3?.bank?.accountHolderName ||
                  r?.onboarding?.step3?.bank?.accountType
                )
                const hasRegistrationDocuments = hasPanSection || hasGstSection || hasFssaiSection || hasBankSection
                return (
                <div className="space-y-10">
                  {/* Restaurant Basic Info */}
                  <div className="flex flex-col md:flex-row items-center md:items-start gap-8">
                    <div className="w-32 h-32 rounded-3xl overflow-hidden bg-slate-50 shrink-0 shadow-inner group">
                      <img
                        src={profileImgUrl || PLACEHOLDER_128}
                        alt={r?.restaurantName || r?.name || "Restaurant"}
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110"
                        onError={(e) => {
                          e.target.src = PLACEHOLDER_128
                        }}
                      />
                    </div>
                    <div className="flex-1 text-center md:text-left pt-2">
                      <div className="flex flex-col md:flex-row md:items-center gap-3 mb-4">
                        <h3 className="text-3xl font-extrabold text-slate-900 tracking-tight">
                          {r?.restaurantName || r?.name || "N/A"}
                        </h3>
                        <div className="flex items-center justify-center md:justify-start gap-2">
                          <span className={`px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider ${
                            (r?.isBanned || r?.status === 'rejected' || r?.isActive === false)
                              ? 'bg-red-100 text-red-700 border border-red-200'
                              : 'bg-emerald-100 text-emerald-700 border border-emerald-200'
                          }`}>
                            {(r?.isBanned || r?.status === 'rejected' || r?.isActive === false) ? 'Banned' : 'Active'}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-center md:justify-start gap-6 flex-wrap">
                        {(r?.ratings?.average != null) && (
                          <div className="flex items-center gap-1.5 px-3 py-1.5 bg-yellow-50 rounded-xl">
                            <Star className="w-4 h-4 fill-yellow-400 text-yellow-500" />
                            <span className="text-sm font-bold text-yellow-700">
                              {(r.ratings?.average ?? 0).toFixed(1)}
                            </span>
                            <span className="text-xs text-yellow-600/70 ml-1 font-medium">
                              ({(r.ratings?.count ?? 0)} reviews)
                            </span>
                          </div>
                        )}
                        <div className="flex items-center gap-2 text-slate-500 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-100">
                          <Building2 className="w-4 h-4" />
                          <span className="text-xs font-bold tracking-wider">{formatRestaurantId(r?.restaurantId || r?._id)}</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-10">
                    {/* Owner Information */}
                    <div className="space-y-6">
                      <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                        <User className="w-4 h-4 text-blue-600" />
                        <h4 className="text-sm font-bold text-slate-900 uppercase tracking-widest">Owner Information</h4>
                      </div>
                      <div className="space-y-4">
                        <div className="flex items-start gap-4 p-4 rounded-2xl bg-blue-50/30 border border-blue-100/30">
                          <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center shrink-0">
                            <User className="w-5 h-5 text-blue-600" />
                          </div>
                          <div>
                            <p className="text-[10px] text-blue-600 font-bold uppercase tracking-wider mb-0.5">Full Name</p>
                            <p className="text-base font-bold text-slate-800">
                              {r?.ownerName || "N/A"}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-start gap-4 p-4 rounded-2xl bg-emerald-50/30 border border-emerald-100/30">
                          <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center shrink-0">
                            <Phone className="w-5 h-5 text-emerald-600" />
                          </div>
                          <div>
                            <p className="text-[10px] text-emerald-600 font-bold uppercase tracking-wider mb-0.5">Contact Number</p>
                            <p className="text-base font-bold text-slate-800">
                              {r?.ownerPhone || r?.phone || "N/A"}
                            </p>
                          </div>
                        </div>
                        {(r?.ownerEmail || r?.email) && (
                          <div className="flex items-start gap-4 p-4 rounded-2xl bg-indigo-50/30 border border-indigo-100/30">
                            <div className="w-10 h-10 rounded-xl bg-indigo-100 flex items-center justify-center shrink-0">
                              <Mail className="w-5 h-5 text-indigo-600" />
                            </div>
                            <div>
                              <p className="text-[10px] text-indigo-600 font-bold uppercase tracking-wider mb-0.5">Email Address</p>
                              <p className="text-base font-bold text-slate-800">{r.ownerEmail || r.email}</p>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Location & Contact */}
                    <div>
                      <div className="flex items-center justify-between mb-4">
                        <h4 className="text-lg font-semibold text-slate-900">Location & Contact</h4>
                        {isEditingLocation ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 text-xs font-semibold">
                            <Settings className="w-3.5 h-3.5" />
                            Editable Below
                          </span>
                        ) : null}
                      </div>
                      <div className="space-y-3">
                        {!isEditingLocation && (r?.location || hasFlatAddress) && (
                          <div className="flex items-start gap-3">
                            <MapPin className="w-5 h-5 text-slate-400 mt-0.5" />
                            <div>
                              <p className="text-xs text-slate-500">Address</p>
                              <p className="text-sm font-medium text-slate-900">
                                {r?.location ? formatLocationAddress(r.location, selectedRestaurant?.zone) : flatAddress}
                              </p>
                            </div>
                          </div>
                        )}
                        {r?.zoneId && (
                          <div className="flex items-start gap-3 mt-3">
                            <Map className="w-5 h-5 text-slate-400 mt-0.5" />
                            <div>
                              <p className="text-xs text-slate-500">Service Zone</p>
                              <p className="text-sm font-medium text-slate-900">
                                {r.zoneId?.name || r.zoneId?.zoneName || selectedRestaurant?.zone?.name || "Assigned"}
                              </p>
                            </div>
                          </div>
                        )}
                        {isEditingLocation && (
                          <p className="text-xs text-indigo-700 font-medium bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2">
                            Location editor is shown at the bottom of this details modal.
                          </p>
                        )}
                        {(r?.primaryContactNumber || r?.phone) && (
                          <div className="flex items-center gap-3">
                            <Phone className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500">Primary Contact</p>
                              <p className="text-sm font-medium text-slate-900">{r.primaryContactNumber || r.phone}</p>
                            </div>
                          </div>
                        )}
                        {(r?.email && !r?.ownerEmail) && (
                          <div className="flex items-center gap-3">
                            <Mail className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500">Restaurant Email</p>
                              <p className="text-sm font-medium text-slate-900">{r.email}</p>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Timings */}
                  <div className="grid grid-cols-1 gap-6">

                    <div>
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Timings & Status</h4>
                      <div className="space-y-3">
                        {(openingTimeVal || closingTimeVal) && (
                          <div className="flex items-center gap-3">
                            <Clock className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500">Opening / Closing</p>
                              <p className="text-sm font-medium text-slate-900">
                                {formatTime12Hour(openingTimeVal)} – {formatTime12Hour(closingTimeVal)}
                              </p>
                            </div>
                          </div>
                        )}
                        {estimatedDeliveryTimeVal && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Estimated Delivery Time</p>
                            <p className="text-sm font-medium text-slate-900">{estimatedDeliveryTimeVal}</p>
                          </div>
                        )}
                        {openDaysVal && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Open Days</p>
                            <div className="flex flex-wrap gap-2">
                              {openDaysVal.map((day, idx) => (
                                <span key={idx} className="px-2 py-1 bg-slate-100 text-slate-700 rounded text-xs font-medium capitalize">{day}</span>
                              ))}
                            </div>
                          </div>
                        )}
                        <div>
                          <p className="text-xs text-slate-500 mb-1">Status</p>
                          <span className={`inline-flex items-center px-3 py-1 rounded-full text-sm font-medium ${approvalStatusBadgeClass(detailsApprovalStatus)}`}>
                            {approvalStatusLabel(detailsApprovalStatus)}
                          </span>
                          <p className="mt-2 text-xs text-slate-500">
                            Outlet: {(r?.isActive !== false) ? "Active" : "Inactive"}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Media */}
                  {(profileImgUrl || coverImages.length > 0 || menuImages.length > 0 || menuPdfUrl) && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Media</h4>
                      <div className="space-y-4">
                        {profileImgUrl && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Profile Image</p>
                            <a
                              href={profileImgUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700"
                            >
                              <ImageIcon className="w-4 h-4" />
                              <span>View Profile Image</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        )}
                        {coverImages.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Restaurant Photos</p>
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                              {coverImages.map((url, idx) => (
                                <a
                                  key={`${url}-${idx}`}
                                  href={url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="relative aspect-4/5 rounded-lg overflow-hidden border border-slate-200 bg-slate-50 hover:border-slate-300"
                                  title="Open restaurant photo"
                                >
                                  <img
                                    src={url}
                                    alt={`Restaurant ${idx + 1}`}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                    onError={(e) => {
                                      e.target.style.display = "none"
                                    }}
                                  />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                        {menuImages.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Menu Images</p>
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                              {menuImages.map((url, idx) => (
                                <a
                                  key={`${url}-${idx}`}
                                  href={url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="relative aspect-4/5 rounded-lg overflow-hidden border border-slate-200 bg-slate-50 hover:border-slate-300"
                                  title="Open menu image"
                                >
                                  <img
                                    src={url}
                                    alt={`Menu ${idx + 1}`}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                    onError={(e) => {
                                      e.target.style.display = "none"
                                    }}
                                  />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                        {menuPdfUrl && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Menu PDF</p>
                            <button
                              type="button"
                              onClick={() => handleDownloadMenuPdf(r)}
                              className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700"
                            >
                              <FileText className="w-4 h-4" />
                              <span>Download menu</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Registration Information */}
                  {(r?.createdAt || r?.updatedAt) && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Information</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        {r.createdAt && (
                          <div className="flex items-center gap-3">
                            <Calendar className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500 mb-1">Registration Date & Time</p>
                              <p className="font-medium text-slate-900">
                                {new Date(r.createdAt).toLocaleString('en-IN', {
                                  year: 'numeric',
                                  month: 'long',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </p>
                            </div>
                          </div>
                        )}
                        {r.updatedAt && (
                          <div className="flex items-center gap-3">
                            <Calendar className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500 mb-1">Last Updated</p>
                              <p className="font-medium text-slate-900">
                                {new Date(r.updatedAt).toLocaleString('en-IN', {
                                  year: 'numeric',
                                  month: 'long',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </p>
                            </div>
                          </div>
                        )}
                        {r.restaurantId && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Restaurant ID</p>
                            <p className="font-medium text-slate-900">{formatRestaurantId(r.restaurantId)}</p>
                          </div>
                        )}
                        {r.slug && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Slug</p>
                            <p className="font-medium text-slate-900">{r.slug}</p>
                          </div>
                        )}
                        {r.phoneVerified !== undefined && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Phone Verified</p>
                            <p className="font-medium text-slate-900">{r.phoneVerified ? "Yes" : "No"}</p>
                          </div>
                        )}
                        {r.signupMethod && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Signup Method</p>
                            <p className="font-medium text-slate-900 capitalize">{r.signupMethod}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Registration Documents - flat (PAN, GST, FSSAI, Bank) or onboarding.step3 */}
                  {hasRegistrationDocuments && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Documents</h4>
                      <div className="space-y-6">
                        {/* PAN – flat or onboarding.step3 */}
                        {hasPanSection && (
                          <div className="bg-slate-50 rounded-lg p-4">
                            <h5 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
                              <FileText className="w-4 h-4" />
                              PAN Details
                            </h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                              {(r.panNumber || r?.onboarding?.step3?.pan?.panNumber) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">PAN Number</p>
                                  <p className="font-medium text-slate-900">{r.panNumber || r.onboarding?.step3?.pan?.panNumber}</p>
                                </div>
                              )}
                              {(r.nameOnPan || r?.onboarding?.step3?.pan?.nameOnPan) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Name on PAN</p>
                                  <p className="font-medium text-slate-900">{r.nameOnPan || r.onboarding?.step3?.pan?.nameOnPan}</p>
                                </div>
                              )}
                              {panDocumentUrl && (
                                <div className="md:col-span-2">
                                  <p className="text-xs text-slate-500 mb-2">PAN Document</p>
                                  <a href={panDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700">
                                    <ImageIcon className="w-4 h-4" />
                                    <span>View PAN Document</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* GST – flat or onboarding.step3 */}
                        {hasGstSection && (
                          <div className="bg-slate-50 rounded-lg p-4">
                            <h5 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
                              <FileText className="w-4 h-4" />
                              GST Details
                            </h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                              {(r.gstRegistered != null || r?.onboarding?.step3?.gst?.isRegistered != null) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">GST Registered</p>
                                  <p className="font-medium text-slate-900">
                                    {r.gstRegistered != null ? (r.gstRegistered ? "Yes" : "No") : (r?.onboarding?.step3?.gst?.isRegistered ? "Yes" : "No")}
                                  </p>
                                </div>
                              )}
                              {(r.gstNumber || r?.onboarding?.step3?.gst?.gstNumber) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">GST Number</p>
                                  <p className="font-medium text-slate-900">{r.gstNumber || r.onboarding?.step3?.gst?.gstNumber}</p>
                                </div>
                              )}
                              {(r.gstLegalName || r?.onboarding?.step3?.gst?.legalName) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Legal Name</p>
                                  <p className="font-medium text-slate-900">{r.gstLegalName || r.onboarding?.step3?.gst?.legalName}</p>
                                </div>
                              )}
                              {(r.gstAddress || r?.onboarding?.step3?.gst?.address) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">GST Address</p>
                                  <p className="font-medium text-slate-900">{r.gstAddress || r.onboarding?.step3?.gst?.address}</p>
                                </div>
                              )}
                              {gstDocumentUrl && (
                                <div className="md:col-span-2">
                                  <p className="text-xs text-slate-500 mb-2">GST Document</p>
                                  <a href={gstDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700">
                                    <ImageIcon className="w-4 h-4" />
                                    <span>View GST Document</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* FSSAI – flat or onboarding.step3 */}
                        {hasFssaiSection && (
                          <div className="bg-slate-50 rounded-lg p-4">
                            <h5 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
                              <FileText className="w-4 h-4" />
                              FSSAI Details
                            </h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                              {(r.fssaiNumber || r?.onboarding?.step3?.fssai?.registrationNumber) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">FSSAI Registration Number</p>
                                  <p className="font-medium text-slate-900">{r.fssaiNumber || r.onboarding?.step3?.fssai?.registrationNumber}</p>
                                </div>
                              )}
                              {(r.fssaiExpiry || r?.onboarding?.step3?.fssai?.expiryDate) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">FSSAI Expiry Date</p>
                                  <p className="font-medium text-slate-900">
                                    {new Date(r.fssaiExpiry || r.onboarding?.step3?.fssai?.expiryDate).toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' })}
                                  </p>
                                </div>
                              )}
                              {fssaiDocumentUrl && (
                                <div className="md:col-span-2">
                                  <p className="text-xs text-slate-500 mb-2">FSSAI Document</p>
                                  <a href={fssaiDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700">
                                    <ImageIcon className="w-4 h-4" />
                                    <span>View FSSAI Document</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Bank – flat or onboarding.step3 */}
                        {hasBankSection && (
                          <div className="bg-slate-50 rounded-lg p-4">
                            <h5 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
                              <CreditCard className="w-4 h-4" />
                              Bank Details
                            </h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                              {(r.accountNumber || r?.onboarding?.step3?.bank?.accountNumber) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Account Number</p>
                                  <p className="font-medium text-slate-900">{r.accountNumber || r.onboarding?.step3?.bank?.accountNumber}</p>
                                </div>
                              )}
                              {(r.ifscCode || r?.onboarding?.step3?.bank?.ifscCode) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">IFSC Code</p>
                                  <p className="font-medium text-slate-900">{r.ifscCode || r.onboarding?.step3?.bank?.ifscCode}</p>
                                </div>
                              )}
                              {(r.accountHolderName || r?.onboarding?.step3?.bank?.accountHolderName) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Account Holder Name</p>
                                  <p className="font-medium text-slate-900">{r.accountHolderName || r.onboarding?.step3?.bank?.accountHolderName}</p>
                                </div>
                              )}
                              {(r.accountType || r?.onboarding?.step3?.bank?.accountType) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Account Type</p>
                                  <p className="font-medium text-slate-900 capitalize">{r.accountType || r.onboarding?.step3?.bank?.accountType}</p>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Address at registration (flat) */}
                  {hasFlatAddress && !r?.onboarding?.step1?.location && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Address (at registration)</h4>
                      <p className="text-sm font-medium text-slate-900">{flatAddress}</p>
                    </div>
                  )}

                  {/* Onboarding Step 1 Details */}
                  {r?.onboarding?.step1 && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Step 1 Details</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        {r.onboarding.step1.restaurantName && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Restaurant Name (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.restaurantName}</p>
                          </div>
                        )}
                        {r.onboarding.step1.ownerName && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Owner Name (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.ownerName}</p>
                          </div>
                        )}
                        {r.onboarding.step1.ownerEmail && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Owner Email (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.ownerEmail}</p>
                          </div>
                        )}
                        {r.onboarding.step1.ownerPhone && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Owner Phone (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.ownerPhone}</p>
                          </div>
                        )}
                        {r.onboarding.step1.primaryContactNumber && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Primary Contact (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.primaryContactNumber}</p>
                          </div>
                        )}
                        {r.onboarding.step1.location && (
                          <div className="md:col-span-2">
                            <p className="text-xs text-slate-500 mb-1">Location (at registration)</p>
                            <p className="font-medium text-slate-900">
                              {r.onboarding.step1.location.addressLine1 || ""}
                              {r.onboarding.step1.location.addressLine2 && `, ${r.onboarding.step1.location.addressLine2}`}
                              {r.onboarding.step1.location.area && `, ${r.onboarding.step1.location.area}`}
                              {r.onboarding.step1.location.city && `, ${r.onboarding.step1.location.city}`}
                              {r.onboarding.step1.location.landmark && `, ${r.onboarding.step1.location.landmark}`}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Onboarding Step 2 Details */}
                  {r?.onboarding?.step2 && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Step 2 Details</h4>
                      <div className="space-y-4">
                        {r.onboarding.step2.cuisines && Array.isArray(r.onboarding.step2.cuisines) && r.onboarding.step2.cuisines.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Cuisines (at registration)</p>
                            <div className="flex flex-wrap gap-2">
                              {r.onboarding.step2.cuisines.map((cuisine, idx) => (
                                <span key={idx} className="px-3 py-1 bg-purple-100 text-purple-700 rounded-full text-sm font-medium">
                                  {cuisine}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {r.onboarding.step2.deliveryTimings && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                            <div>
                              <p className="text-xs text-slate-500 mb-1">Opening Time (at registration)</p>
                              <p className="font-medium text-slate-900">{formatTime12Hour(r.onboarding.step2.deliveryTimings.openingTime)}</p>
                            </div>
                            <div>
                              <p className="text-xs text-slate-500 mb-1">Closing Time (at registration)</p>
                              <p className="font-medium text-slate-900">{formatTime12Hour(r.onboarding.step2.deliveryTimings.closingTime)}</p>
                            </div>
                          </div>
                        )}
                        {r.onboarding.step2.openDays && Array.isArray(r.onboarding.step2.openDays) && r.onboarding.step2.openDays.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Open Days (at registration)</p>
                            <div className="flex flex-wrap gap-2">
                              {r.onboarding.step2.openDays.map((day, idx) => (
                                <span key={idx} className="px-3 py-1 bg-indigo-100 text-indigo-700 rounded-full text-sm font-medium capitalize">
                                  {day}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {r.onboarding.step2.profileImageUrl?.url && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Profile Image (at registration)</p>
                            <a
                              href={normalizeImageUrl(r.onboarding.step2.profileImageUrl.url)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-block"
                            >
                              <img
                                src={normalizeImageUrl(r.onboarding.step2.profileImageUrl.url)}
                                alt="Profile"
                                className="w-32 h-32 rounded-lg object-cover border border-slate-200 hover:border-blue-500 transition-colors"
                                onError={(e) => {
                                  e.target.src = PLACEHOLDER_128
                                }}
                              />
                            </a>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Onboarding Step 4 Details */}
                  {r?.onboarding?.step4 && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Step 4 Details</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        {r.onboarding.step4.estimatedDeliveryTime && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Estimated Delivery Time (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step4.estimatedDeliveryTime}</p>
                          </div>
                        )}
                        {r.onboarding.step4.distance && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Distance (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step4.distance}</p>
                          </div>
                        )}
                        {r.onboarding.step4.featuredDish && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Featured Dish (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step4.featuredDish}</p>
                          </div>
                        )}
                        {r.onboarding.step4.offer && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Offer (at registration)</p>
                            <p className="font-medium text-green-600">{r.onboarding.step4.offer}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Additional Information */}
                  {(r?.slug || r?.restaurantId || r?.phoneVerified !== undefined || r?.signupMethod) && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Additional Information</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        {r?.slug && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Slug</p>
                            <p className="font-medium text-slate-900">{r.slug}</p>
                          </div>
                        )}
                        {r?.restaurantId && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Restaurant ID</p>
                            <p className="font-medium text-slate-900">{formatRestaurantId(r.restaurantId)}</p>
                          </div>
                        )}
                        {r?.phoneVerified !== undefined && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Phone Verified</p>
                            <p className="font-medium text-slate-900">{r.phoneVerified ? "Yes" : "No"}</p>
                          </div>
                        )}
                        {r?.signupMethod && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Signup Method</p>
                            <p className="font-medium text-slate-900 capitalize">{r.signupMethod}</p>
                          </div>
                        )}
                        {r?.onboarding?.completedSteps !== undefined && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Onboarding Steps Completed</p>
                            <p className="font-medium text-slate-900">{r.onboarding.completedSteps} / 4</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {isEditingLocation && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Location Editor</h4>
                      <div className="space-y-3 border border-indigo-100 bg-indigo-50/40 rounded-xl p-4">
                        <p className="text-xs text-indigo-700 font-semibold">
                          Update restaurant location using dropdown (accurate) + select service zone.
                        </p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="md:col-span-2">
                            <label className="block text-xs text-slate-600 mb-1 font-semibold">Service Zone*</label>
                            <select
                              value={locationForm.zoneId || ""}
                              onChange={(e) => setLocationForm((prev) => ({ ...prev, zoneId: e.target.value }))}
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                            >
                              <option value="">{zonesLoading ? "Loading zones..." : "Select a zone"}</option>
                              {zones.map((z) => (
                                <option key={z._id || z.id} value={z._id || z.id}>
                                  {z.name || z.zoneName || z.serviceLocation || "Zone"}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="md:col-span-2">
                            <label className="block text-xs text-slate-600 mb-1 font-semibold">Search location*</label>
                            <input
                              ref={locationSearchInputRef}
                              type="text"
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                              placeholder="Start typing and choose from dropdown..."
                            />
                            <p className="text-[11px] text-slate-500 mt-1">
                              Select from dropdown to auto-fill address and coordinates.
                            </p>
                          </div>

                          <div className="md:col-span-2">
                            <label className="block text-xs text-slate-500 mb-1">Formatted Address</label>
                            <input
                              type="text"
                              value={locationForm.formattedAddress}
                              readOnly
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-slate-500 mb-1">Area</label>
                            <input
                              type="text"
                              value={locationForm.area}
                              readOnly
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-slate-500 mb-1">City</label>
                            <input
                              type="text"
                              value={locationForm.city}
                              readOnly
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-slate-500 mb-1">State</label>
                            <input
                              type="text"
                              value={locationForm.state}
                              readOnly
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-slate-500 mb-1">Pincode</label>
                            <input
                              type="text"
                              value={locationForm.pincode}
                              readOnly
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                            />
                          </div>
                          <div className="md:col-span-2">
                            <label className="block text-xs text-slate-500 mb-1">Landmark (optional)</label>
                            <input
                              type="text"
                              value={locationForm.landmark}
                              onChange={(e) => setLocationForm((prev) => ({ ...prev, landmark: e.target.value }))}
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                            />
                          </div>
                        </div>

                        {locationEditError && <p className="text-xs text-red-600">{locationEditError}</p>}
                        <button
                          onClick={handleSaveLocation}
                          disabled={savingLocation}
                          className={`inline-flex items-center justify-center px-4 py-2 rounded-lg text-sm font-semibold text-white ${savingLocation ? "bg-indigo-300 cursor-not-allowed" : "bg-indigo-600 hover:bg-indigo-700"}`}
                        >
                          {savingLocation ? "Saving..." : "Save Location"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                )
              })()}
              {!loadingDetails && !restaurantDetails && !selectedRestaurant && (
                <div className="flex flex-col items-center justify-center py-20">
                  <p className="text-lg font-semibold text-slate-700 mb-2">No Details Available</p>
                  <p className="text-sm text-slate-500">Unable to load restaurant details</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Ban/Unban Confirmation Dialog */}
      {banConfirmDialog && (
        <div className="fixed inset-0 bg-slate-900/20 backdrop-blur-md z-100 flex items-center justify-center p-4 transition-all duration-300" onClick={cancelBanRestaurant}>
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full border border-slate-200/80 animate-in fade-in zoom-in-95 duration-200" onClick={(e) => e.stopPropagation()}>
            <div className="p-6">
              <div className="flex items-center gap-4 mb-4">
                <div className={`w-12 h-12 rounded-full flex items-center justify-center ${banConfirmDialog.action === 'ban' ? 'bg-red-100' : 'bg-green-100'
                  }`}>
                  <AlertTriangle className={`w-6 h-6 ${banConfirmDialog.action === 'ban' ? 'text-red-600' : 'text-green-600'
                    }`} />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">
                    {banConfirmDialog.action === 'ban' ? 'Ban Restaurant' : 'Unban Restaurant'}
                  </h3>
                  <p className="text-sm text-slate-600">
                    {banConfirmDialog.restaurant.name}
                  </p>
                </div>
              </div>

              <p className="text-sm text-slate-700 mb-6">
                {banConfirmDialog.action === 'ban'
                  ? 'Are you sure you want to ban this restaurant? They will not be able to receive orders or access their account.'
                  : 'Are you sure you want to unban this restaurant? They will be able to receive orders and access their account again.'
                }
              </p>

              <div className="flex items-center gap-3">
                <button
                  onClick={cancelBanRestaurant}
                  disabled={banning}
                  className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmBanRestaurant}
                  disabled={banning}
                  className={`flex-1 px-4 py-2.5 text-sm font-medium rounded-lg text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${banConfirmDialog.action === 'ban'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-green-600 hover:bg-green-700'
                    }`}
                >
                  {banning ? (
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {banConfirmDialog.action === 'ban' ? 'Banning...' : 'Unbanning...'}
                    </span>
                  ) : (
                    banConfirmDialog.action === 'ban' ? 'Ban Restaurant' : 'Unban Restaurant'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Franchise Stock & Reports Modal */}
      <FranchiseManagementModal
        isOpen={Boolean(franchiseModalRestaurant)}
        onClose={() => setFranchiseModalRestaurant(null)}
        restaurant={franchiseModalRestaurant}
      />

      {/* Delete Confirmation Dialog */}
      {deleteConfirmDialog && (
        <div className="fixed inset-0 bg-slate-900/20 backdrop-blur-md z-100 flex items-center justify-center p-4 transition-all duration-300" onClick={cancelDeleteRestaurant}>
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full border border-slate-200/80 animate-in fade-in zoom-in-95 duration-200" onClick={(e) => e.stopPropagation()}>
            <div className="p-6">
              <div className="flex items-center gap-4 mb-4">
                <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center">
                  <Trash2 className="w-6 h-6 text-red-600" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Delete Restaurant</h3>
                  <p className="text-sm text-slate-600">
                    {deleteConfirmDialog.restaurant.name}
                  </p>
                </div>
              </div>

              <p className="text-sm text-slate-700 mb-6">
                Are you sure you want to delete this restaurant? This action cannot be undone and will permanently remove all restaurant data, including orders, menu items, and settings.
              </p>

              <div className="flex items-center gap-3">
                <button
                  onClick={cancelDeleteRestaurant}
                  disabled={deleting}
                  className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmDeleteRestaurant}
                  disabled={deleting}
                  className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {deleting ? (
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Deleting...
                    </span>
                  ) : (
                    "Delete Restaurant"
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}





