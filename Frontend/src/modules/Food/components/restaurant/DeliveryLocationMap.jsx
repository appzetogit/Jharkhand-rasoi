import { useEffect, useRef, useState } from "react"
import { AlertCircle, Loader2, Search } from "lucide-react"
import { toast } from "sonner"
import { loadGoogleMaps } from "@food/utils/googleMapsLoader"

const DEFAULT_CENTER = { lat: 23.3441, lng: 85.3096 } // Ranchi

const describe = (result) => {
  const part = (type) => result?.address_components?.find((c) => c.types.includes(type))?.long_name || ""
  return {
    address: result?.formatted_address || "",
    city: part("locality") || part("administrative_area_level_2"),
    state: part("administrative_area_level_1"),
    zipCode: part("postal_code"),
  }
}

/**
 * Pick a delivery spot: search, click the map or drag the pin.
 * `center` = where to open the map; `value` = the current pin ({ lat, lng }) or null.
 * onPick gets { lat, lng, address, city, state, zipCode }: first with the coordinates only, then
 * again once the address is known.
 */
export default function DeliveryLocationMap({ center, value, onPick }) {
  const containerRef = useRef(null)
  const inputRef = useRef(null)
  const mapRef = useRef(null)
  const markerRef = useRef(null)
  const pickIdRef = useRef(0) // drops address results of an older pin
  const latest = useRef({})
  latest.current = { center, value, onPick }
  const [status, setStatus] = useState("loading") // loading | ready | error

  useEffect(() => {
    let disposed = false
    const listeners = []

    const init = (google) => {
      if (disposed || !containerRef.current) return
      const { center: startCenter, value: pin } = latest.current
      const start = pin ? { lat: pin.lat, lng: pin.lng } : startCenter || DEFAULT_CENTER
      const map = new google.maps.Map(containerRef.current, {
        center: start,
        zoom: 15,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        clickableIcons: false,
        gestureHandling: "cooperative",
      })
      const marker = new google.maps.Marker({ position: start, map, draggable: true, visible: Boolean(pin) })
      const geocoder = new google.maps.Geocoder()
      mapRef.current = map
      markerRef.current = marker

      const pick = (latLng, known) => {
        const id = ++pickIdRef.current
        const spot = { lat: latLng.lat(), lng: latLng.lng() }
        marker.setPosition(spot)
        marker.setVisible(true)
        latest.current.onPick({ ...spot, ...describe(known) })
        if (known) return
        geocoder.geocode({ location: spot }, (results, state) => {
          if (disposed || id !== pickIdRef.current || state !== "OK" || !results?.[0]) return
          latest.current.onPick({ ...spot, ...describe(results[0]) })
        })
      }
      const show = (place) => {
        map.setCenter(place.geometry.location)
        map.setZoom(17)
        pick(place.geometry.location, place)
      }

      listeners.push(
        marker.addListener("dragend", (e) => pick(e.latLng)),
        map.addListener("click", (e) => pick(e.latLng)),
      )

      if (google.maps.places?.Autocomplete && inputRef.current) {
        const autocomplete = new google.maps.places.Autocomplete(inputRef.current, {
          componentRestrictions: { country: "in" },
          fields: ["geometry", "formatted_address", "address_components", "name"],
        })
        autocomplete.bindTo("bounds", map)
        listeners.push(
          autocomplete.addListener("place_changed", () => {
            const place = autocomplete.getPlace()
            if (place?.geometry?.location) {
              show({ ...place, formatted_address: place.formatted_address || place.name })
              return
            }
            // Enter pressed without choosing a suggestion
            if (!place?.name?.trim()) return
            geocoder.geocode(
              { address: place.name, bounds: map.getBounds(), componentRestrictions: { country: "IN" } },
              (results, state) => {
                if (disposed) return
                if (state === "OK" && results?.[0]) show(results[0])
                else toast.error("Location not found")
              },
            )
          }),
        )
      }
      setStatus("ready")
    }

    loadGoogleMaps()
      .then(init)
      .catch(() => {
        if (!disposed) setStatus("error")
      })
    return () => {
      disposed = true
      listeners.forEach((l) => l.remove())
    }
  }, [])

  // The restaurant's own location arrives after the map: open there unless a pin is already set
  useEffect(() => {
    if (status === "ready" && center && !latest.current.value) mapRef.current.setCenter(center)
  }, [status, center])

  // Pin set from outside the map, e.g. an earlier address of the customer
  const lat = value?.lat
  const lng = value?.lng
  useEffect(() => {
    if (status !== "ready" || lat == null || lng == null) return
    const marker = markerRef.current
    const shown = marker.getPosition()
    if (marker.getVisible() && shown?.lat() === lat && shown?.lng() === lng) return
    pickIdRef.current += 1
    marker.setPosition({ lat, lng })
    marker.setVisible(true)
    mapRef.current.setCenter({ lat, lng })
  }, [status, lat, lng])

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        <input
          ref={inputRef}
          type="text"
          aria-label="Search delivery location"
          placeholder="Search landmark, colony, road..."
          className="w-full rounded-lg border border-gray-300 bg-white py-2.5 pl-9 pr-3 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none"
        />
      </div>
      <div className="relative h-64 w-full overflow-hidden rounded-xl border border-gray-200 bg-gray-100">
        <div ref={containerRef} className="h-full w-full" />
        {status !== "ready" && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-gray-100 p-4 text-sm font-semibold text-gray-600">
            {status === "loading" ? (
              <><Loader2 className="h-5 w-5 animate-spin" /> Loading map...</>
            ) : (
              <><AlertCircle className="h-5 w-5 text-red-600" /> Unable to load map. Please refresh the page.</>
            )}
          </div>
        )}
      </div>
      <p className="text-xs text-gray-500">
        {value ? "Location set. Drag the pin or click the map to change it." : "Search or click the map to place the pin."}
      </p>
    </div>
  )
}
