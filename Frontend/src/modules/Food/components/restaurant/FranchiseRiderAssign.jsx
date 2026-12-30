import { useCallback, useEffect, useState } from "react";
import { Bike, Loader2, UserPlus, UserMinus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { restaurantAPI } from "@food/api";
import RestaurantModal from "@food/components/restaurant/RestaurantModal";

/** Window event the orders page listens to, so every list reloads after a rider change. */
export const ORDERS_REFRESH_EVENT = "restaurantOrdersRefreshRequest";

function requestOrdersRefresh() {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(ORDERS_REFRESH_EVENT));
}

// A franchise can hand an order to (or take it back from) its own rider only before pickup.
const ASSIGNABLE_STATUSES = new Set(["confirmed", "preparing", "ready", "ready_for_pickup"]);

export function canFranchiseAssign(status) {
  return ASSIGNABLE_STATUSES.has(String(status || "").toLowerCase());
}

/**
 * Assign / change / remove the franchise's own delivery boy on an order.
 * Only rendered for franchise own-delivery orders (order.isFranchiseDelivery).
 */
export default function FranchiseRiderAssign({ orderId, mongoId, status, deliveryPartner, dispatchStatus, onChanged }) {
  const [open, setOpen] = useState(false);
  const [riders, setRiders] = useState([]);
  const [loadingRiders, setLoadingRiders] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const id = mongoId || orderId;
  const assignedId = deliveryPartner?._id ? String(deliveryPartner._id) : null;
  // Offered to the rider, who has not accepted yet
  const waiting = Boolean(assignedId) && dispatchStatus === "assigned";

  const loadRiders = useCallback(async () => {
    try {
      setLoadingRiders(true);
      const res = await restaurantAPI.getDedicatedRiders();
      const list = res?.data?.data?.riders || [];
      setRiders(list.filter((r) => r.status === "approved"));
    } catch (error) {
      toast.error(error?.response?.data?.message || "Could not load your delivery partners");
    } finally {
      setLoadingRiders(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadRiders();
  }, [open, loadRiders]);

  if (!canFranchiseAssign(status)) return null;

  const stop = (e) => {
    if (e && typeof e.stopPropagation === "function") e.stopPropagation();
  };

  const assign = async (rider) => {
    if (busyId) return;
    try {
      setBusyId(rider._id);
      await restaurantAPI.assignOwnRider(id, rider._id);
      toast.success(`Sent to ${rider.name}. Waiting for them to accept.`);
      setOpen(false);
      requestOrdersRefresh();
      onChanged?.();
    } catch (error) {
      toast.error(error?.response?.data?.message || "Could not assign the rider");
    } finally {
      setBusyId(null);
    }
  };

  const unassign = async () => {
    if (busyId) return;
    try {
      setBusyId("unassign");
      await restaurantAPI.unassignOwnRider(id);
      toast.success("Rider removed from the order");
      setOpen(false);
      requestOrdersRefresh();
      onChanged?.();
    } catch (error) {
      toast.error(error?.response?.data?.message || "Could not remove the rider");
    } finally {
      setBusyId(null);
    }
  };

  // Portal clicks still bubble through the React tree: stop them here so the order card underneath does not open.
  return (
    <span className="contents" onClick={stop}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border transition-colors ${
          assignedId
            ? "bg-white text-purple-700 border-purple-300 hover:bg-purple-50"
            : "bg-purple-600 text-white border-purple-600 hover:bg-purple-700"
        }`}
        title={assignedId ? "Change or remove your delivery boy" : "Assign your delivery boy"}>
        {assignedId ? <RefreshCw className="w-3 h-3" /> : <UserPlus className="w-3 h-3" />}
        <span>{assignedId ? "Change rider" : "Assign rider"}</span>
      </button>

      <RestaurantModal
        open={open}
        onClose={() => setOpen(false)}
        size="md"
        zIndex={300}
        title={assignedId ? "Change delivery boy" : "Assign delivery boy"}
        description={`Order #${orderId}`}>
        <div>
          {loadingRiders ? (
            <div className="flex items-center justify-center py-8 text-gray-500 text-sm gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading your riders...
            </div>
          ) : riders.length === 0 ? (
            <p className="text-sm text-gray-600 py-6 text-center">
              No approved delivery partners. Add riders in Delivery settings first.
            </p>
          ) : (
            <ul className="space-y-2 max-h-[50vh] overflow-y-auto">
              {riders.map((rider) => {
                const isOnline = rider.availabilityStatus === "online";
                const isCurrent = String(rider._id) === assignedId;
                return (
                  <li key={rider._id}>
                    <button
                      type="button"
                      disabled={Boolean(busyId) || isCurrent || !isOnline}
                      title={isOnline ? undefined : "This rider must go online in the delivery app first"}
                      onClick={() => assign(rider)}
                      className={`w-full flex items-center justify-between gap-3 p-3 rounded-xl border text-left transition-colors disabled:cursor-not-allowed ${
                        isCurrent
                          ? "border-purple-400 bg-purple-50"
                          : isOnline
                            ? "border-gray-200 bg-white hover:border-purple-300 hover:bg-purple-50/40"
                            : "border-gray-200 bg-gray-50 opacity-60"
                      }`}>
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`p-2 rounded-lg shrink-0 ${isOnline ? "bg-emerald-50 text-emerald-600" : "bg-gray-100 text-gray-500"}`}>
                          <Bike className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-gray-900 truncate">{rider.name}</p>
                          <p className="text-[11px] text-gray-500">
                            {rider.phone}
                            {rider.vehicleNumber ? ` • ${rider.vehicleNumber}` : ""}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${isOnline ? "bg-emerald-100 text-emerald-800" : "bg-gray-100 text-gray-600"}`}>
                          {isOnline ? "Online" : "Offline"}
                        </span>
                        {isCurrent ? (
                          <span className="text-[10px] font-semibold text-purple-700">{waiting ? "Waiting to accept" : "Accepted"}</span>
                        ) : !isOnline ? (
                          <span className="text-[10px] text-gray-500">Must go online</span>
                        ) : busyId === rider._id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-600" />
                        ) : rider.activeOrders > 0 ? (
                          <span className="text-[10px] text-amber-700">{rider.activeOrders} active order{rider.activeOrders === 1 ? "" : "s"}</span>
                        ) : (
                          <span className="text-[10px] text-gray-500">Free</span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {assignedId && (
            <button
              type="button"
              onClick={unassign}
              disabled={Boolean(busyId)}
              className="mt-4 w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 disabled:opacity-50">
              {busyId === "unassign" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserMinus className="w-3.5 h-3.5" />}
              Remove {deliveryPartner?.name || "current rider"} from this order
            </button>
          )}
        </div>
      </RestaurantModal>
    </span>
  );
}
