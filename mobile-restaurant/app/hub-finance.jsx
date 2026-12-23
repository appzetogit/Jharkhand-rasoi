/**
 * Port of pages/restaurant/HubFinance.jsx — Payouts tab (current cycle + withdraw, withdrawal requests, past cycles by
 * date range) and Invoices & Taxes tab (summary + per-order rows). `?tab=invoices` opens the second tab like web.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Wallet, Calendar, ChevronDown, X, Check, Download } from "lucide-react-native";
import Screen from "../src/components/ui/Screen";
import PageHeader from "../src/components/ui/PageHeader";
import Txt from "../src/components/ui/Txt";
import Spinner from "../src/components/ui/Spinner";
import { restaurantAPI } from "../src/api";
import { toast } from "../src/utils/toast";
import { exportFinanceReport } from "../src/utils/financeReport";
import { fonts, palette } from "../src/theme";

const inr = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDateTime = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }) : "N/A";
};
const fmtShort = (d) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const statusColors = (s) => {
  const v = String(s || "").toLowerCase();
  if (v === "approved") return { bg: "#dcfce7", fg: "#15803d" };
  if (v === "rejected") return { bg: "#fee2e2", fg: "#b91c1c" };
  return { bg: "#fef3c7", fg: "#b45309" };
};
const formatRestaurantId = (id) => {
  if (!id) return "";
  const m = String(id).match(/(\d+)$/);
  return m ? `REST${m[1].slice(-6).padStart(6, "0")}` : String(id);
};

function getRanges() {
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  const start = (days) => {
    const d = new Date(today);
    d.setDate(today.getDate() - days);
    d.setHours(0, 0, 0, 0);
    return d;
  };
  const dow = today.getDay();
  const weekStart = new Date(today);
  weekStart.setDate(today.getDate() - (dow === 0 ? 6 : dow - 1));
  weekStart.setHours(0, 0, 0, 0);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekStart.getDate() + 6);
  const lastWeekStart = new Date(weekStart);
  lastWeekStart.setDate(weekStart.getDate() - 7);
  const lastWeekEnd = new Date(weekEnd);
  lastWeekEnd.setDate(weekEnd.getDate() - 7);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const lastMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const lastMonthEnd = new Date(today.getFullYear(), today.getMonth(), 0);
  return [
    { label: "Last 7 days", startDate: start(7), endDate: today },
    { label: "Last 30 days", startDate: start(30), endDate: today },
    { label: "This week", startDate: weekStart, endDate: weekEnd },
    { label: "Last week", startDate: lastWeekStart, endDate: lastWeekEnd },
    { label: "This month", startDate: monthStart, endDate: today },
    { label: "Last month", startDate: lastMonthStart, endDate: lastMonthEnd },
  ];
}

function OrderRow({ order }) {
  return (
    <View style={styles.orderRow}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Txt weight={600} numberOfLines={1} style={{ fontSize: 13, color: palette.gray900 }}>Order ID: {order.orderId || "N/A"}</Txt>
        <Txt numberOfLines={2} style={{ fontSize: 12, color: palette.gray500, marginTop: 2 }}>{order.foodNames || (order.items || []).map((i) => i.name).join(", ") || "N/A"}</Txt>
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <Txt weight={700} style={{ fontSize: 14, color: palette.gray900 }}>{inr(order.payout)}</Txt>
        <Txt style={{ fontSize: 11, color: palette.gray500 }}>Earning</Txt>
        <DeliveryFeeNote order={order} />
      </View>
    </View>
  );
}

/** Own-rider orders: the earning includes the delivery fee (after admin's delivery commission). */
function DeliveryFeeNote({ order }) {
  if (!(Number(order?.deliveryFeeShare) > 0)) return null;
  const cut = Number(order.deliveryFeeCommission) > 0 ? ` (after ${inr(order.deliveryFeeCommission)} commission)` : "";
  return <Txt style={{ fontSize: 11, color: palette.green600, marginTop: 2, textAlign: "right" }}>incl. {inr(order.deliveryFeeShare)} delivery fee{cut}</Txt>;
}

export default function HubFinanceScreen() {
  const params = useLocalSearchParams();
  const [tab, setTab] = useState(params?.tab === "invoices" ? "invoices" : "payouts");
  const [finance, setFinance] = useState(null);
  const [loading, setLoading] = useState(true);
  const [withdrawals, setWithdrawals] = useState([]);
  const [loadingW, setLoadingW] = useState(true);
  const ranges = useMemo(getRanges, []);
  const [range, setRange] = useState(ranges[1]);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [past, setPast] = useState(null);
  const [loadingPast, setLoadingPast] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);

  const loadFinance = useCallback(async () => {
    try {
      const res = await restaurantAPI.getFinance();
      if (res?.data?.success && res.data.data) setFinance(res.data.data);
    } catch {
    } finally {
      setLoading(false);
    }
  }, []);
  const loadWithdrawals = useCallback(async () => {
    try {
      const res = await restaurantAPI.getWithdrawalHistory();
      const p = res?.data?.data;
      setWithdrawals(Array.isArray(p) ? p : Array.isArray(p?.withdrawals) ? p.withdrawals : []);
    } catch {
      setWithdrawals([]);
    } finally {
      setLoadingW(false);
    }
  }, []);
  useEffect(() => {
    loadFinance();
    loadWithdrawals();
  }, [loadFinance, loadWithdrawals]);

  useEffect(() => {
    let cancelled = false;
    setLoadingPast(true);
    restaurantAPI
      .getFinance({ startDate: iso(range.startDate), endDate: iso(range.endDate) })
      .then((res) => !cancelled && setPast(res?.data?.success && res.data.data?.pastCycles ? res.data.data.pastCycles : null))
      .catch(() => !cancelled && setPast(null))
      .finally(() => !cancelled && setLoadingPast(false));
    return () => {
      cancelled = true;
    };
  }, [range]);

  const cycle = finance?.currentCycle;
  const payout = Number(cycle?.estimatedPayout || 0);
  const restaurant = finance?.restaurant || {};
  const headerSub = [restaurant.restaurantId ? `ID: ${formatRestaurantId(restaurant.restaurantId)}` : "", restaurant.address ? (restaurant.address.length > 40 ? `${restaurant.address.slice(0, 40)}...` : restaurant.address) : ""].filter(Boolean).join(" • ");

  const invoiceOrders = useMemo(() => {
    const map = new Map();
    [...(cycle?.orders || []), ...(past?.orders || [])].forEach((o) => {
      const id = o.orderId || o._id || o.id;
      if (id && !map.has(id)) map.set(id, o);
    });
    return [...map.values()];
  }, [cycle, past]);
  const summary = useMemo(
    () => ({
      count: invoiceOrders.length,
      earnings: invoiceOrders.reduce((s, o) => s + (o.payout || o.restaurantEarning || 0), 0),
      commission: invoiceOrders.reduce((s, o) => s + (o.commission || 0), 0),
      gross: invoiceOrders.reduce((s, o) => s + (o.totalAmount || o.orderTotal || 0), 0),
      deliveryFeeEarned: invoiceOrders.reduce((s, o) => s + (Number(o.deliveryFeeShare) || 0), 0),
    }),
    [invoiceOrders],
  );

  const submitWithdraw = async () => {
    const a = parseFloat(amount);
    if (!a || a <= 0) return toast.error("Please enter a valid amount");
    if (a > payout) return toast.error("Amount exceeds available balance");
    try {
      setSubmitting(true);
      const res = await restaurantAPI.createWithdrawalRequest(a);
      if (res?.data?.success === false) throw new Error(res.data.message);
      toast.success("Withdrawal request submitted successfully!");
      setWithdrawOpen(false);
      setAmount("");
      await Promise.all([loadFinance(), loadWithdrawals()]);
    } catch (e) {
      toast.error(e?.response?.data?.message || e?.message || "Failed to submit withdrawal request");
    } finally {
      setSubmitting(false);
    }
    return undefined;
  };

  // web "Get report → Download PDF": current cycle + selected past-cycle range as a PDF (share / save)
  const downloadReport = async () => {
    if (exporting) return;
    try {
      setExporting(true);
      await exportFinanceReport({ financeData: finance, pastCycles: past, rangeLabel: `${range.label} (${fmtShort(range.startDate)} - ${fmtShort(range.endDate)})` });
    } catch (e) {
      toast.error(e?.message ? `Failed to generate PDF: ${e.message}` : "Failed to generate PDF");
    } finally {
      setExporting(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadFinance(), loadWithdrawals()]);
    setRefreshing(false);
  };
  const pastOrders = past?.orders;
  const amountNum = parseFloat(amount);
  const canSubmit = !submitting && amount && amountNum > 0 && amountNum <= payout;

  return (
    <Screen bg={palette.gray50} edges={["top", "bottom"]}>
      <PageHeader title="Hub Finance" subtitle={headerSub || (loading ? "Loading..." : "")} />
      <View style={styles.tabs}>
        {[
          ["payouts", "Payouts"],
          ["invoices", "Invoices & Taxes"],
        ].map(([k, l]) => (
          <Pressable key={k} onPress={() => setTab(k)} style={[styles.tab, tab === k ? { backgroundColor: palette.black, borderColor: palette.black } : null]}>
            <Txt weight={500} style={{ fontSize: 13, color: tab === k ? palette.white : palette.gray600 }}>{l}</Txt>
          </Pressable>
        ))}
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 18, paddingBottom: 48 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {tab === "payouts" ? (
          <>
            <View>
              <Txt weight={700} style={styles.h2}>Current cycle</Txt>
              <View style={styles.card}>
                {loading ? (
                  <Spinner />
                ) : (
                  <>
                    {cycle?.start ? <Txt style={{ fontSize: 12, color: palette.gray500 }}>{`${cycle.start.day} ${cycle.start.month} – ${cycle.end?.day} ${cycle.end?.month} ${cycle.start.year || ""}`}</Txt> : null}
                    <Txt weight={800} style={{ fontSize: 28, color: palette.gray900, marginTop: 4 }}>{inr(payout)}</Txt>
                    <Txt style={{ fontSize: 13, color: palette.gray500, marginTop: 2 }}>{cycle?.totalOrders || 0} {cycle?.totalOrders === 1 ? "order" : "orders"}</Txt>
                    {Number(cycle?.deliveryFeeEarned) > 0 ? (
                      <View style={styles.feeBox}>
                        <Txt style={{ fontSize: 13, color: palette.green600 }}>Delivery fee earned (own riders)</Txt>
                        <Txt weight={700} style={{ fontSize: 13, color: palette.green600 }}>{inr(cycle.deliveryFeeEarned)}</Txt>
                      </View>
                    ) : null}
                    <Pressable disabled={!(payout > 0)} onPress={() => setWithdrawOpen(true)} style={[styles.withdraw, { backgroundColor: payout > 0 ? palette.black : palette.gray200 }]}>
                      <Wallet size={18} color={payout > 0 ? palette.white : palette.gray500} />
                      <Txt weight={600} style={{ color: payout > 0 ? palette.white : palette.gray500 }}>Withdraw</Txt>
                    </Pressable>
                  </>
                )}
              </View>
            </View>

            <View>
              <Txt weight={700} style={styles.h2}>Withdrawal requests</Txt>
              <View style={[styles.card, { padding: 0 }]}>
                {loadingW ? (
                  <Txt style={styles.empty}>Loading withdrawal requests...</Txt>
                ) : withdrawals.length === 0 ? (
                  <Txt style={styles.empty}>No withdrawal requests found.</Txt>
                ) : (
                  withdrawals.slice(0, 20).map((r, i) => {
                    const c = statusColors(r?.status);
                    const s = String(r?.status || "pending");
                    return (
                      <View key={r?._id || r?.id || i} style={[styles.wRow, i > 0 && { borderTopWidth: 1, borderTopColor: palette.gray100 }]}>
                        <View style={{ flex: 1 }}>
                          <Txt weight={700} style={{ fontSize: 15, color: palette.gray900 }}>{inr(r?.amount)}</Txt>
                          <Txt style={{ fontSize: 11, color: palette.gray500, marginTop: 1 }}>Requested: {fmtDateTime(r?.createdAt || r?.requestedAt)}</Txt>
                          {r?.processedAt ? <Txt style={{ fontSize: 11, color: palette.gray500 }}>Processed: {fmtDateTime(r.processedAt)}</Txt> : null}
                        </View>
                        <View style={[styles.badge, { backgroundColor: c.bg }]}>
                          <Txt weight={600} style={{ fontSize: 11, color: c.fg }}>{s.charAt(0).toUpperCase() + s.slice(1)}</Txt>
                        </View>
                      </View>
                    );
                  })
                )}
              </View>
            </View>

            <View>
              <Txt weight={700} style={styles.h2}>Past cycles</Txt>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable onPress={() => setRangeOpen(true)} style={[styles.rangeBtn, { flex: 1 }]}>
                  <Calendar size={16} color={palette.gray600} />
                  <View style={{ flex: 1 }}>
                    <Txt weight={600} numberOfLines={1} style={{ fontSize: 13, color: palette.gray900 }}>{range.label}</Txt>
                    <Txt numberOfLines={1} style={{ fontSize: 11, color: palette.gray500 }}>{`${fmtShort(range.startDate)} - ${fmtShort(range.endDate)}`}</Txt>
                  </View>
                  <ChevronDown size={16} color={palette.gray600} />
                </Pressable>
                <Pressable disabled={exporting || loading || loadingPast} onPress={downloadReport} style={[styles.reportBtn, (exporting || loading || loadingPast) && { opacity: 0.5 }]}>
                  {exporting ? <Spinner color={palette.gray800} /> : <Download size={16} color={palette.gray800} />}
                  <Txt weight={600} style={{ fontSize: 12, color: palette.gray800 }}>{exporting ? "Preparing..." : "Get report"}</Txt>
                </Pressable>
              </View>
              <View style={{ gap: 8, marginTop: 10 }}>
                {loadingPast ? (
                  <View style={styles.card}>
                    <Spinner />
                    <Txt style={[styles.empty, { paddingVertical: 6 }]}>Loading past cycles...</Txt>
                  </View>
                ) : pastOrders && pastOrders.length > 0 ? (
                  pastOrders.map((o, i) => <OrderRow key={o.orderId || i} order={o} />)
                ) : pastOrders && pastOrders.length === 0 ? (
                  <View style={styles.card}>
                    <Txt style={styles.empty}>No orders found for this selected range.</Txt>
                  </View>
                ) : cycle?.orders?.length ? (
                  cycle.orders.map((o, i) => <OrderRow key={o.orderId || i} order={o} />)
                ) : (
                  <View style={styles.card}>
                    <Txt weight={600} style={[styles.empty, { color: palette.gray700, paddingBottom: 0 }]}>No transaction history available</Txt>
                    <Txt style={[styles.empty, { paddingTop: 2 }]}>Your earnings and order payouts will appear here.</Txt>
                  </View>
                )}
              </View>
            </View>
          </>
        ) : (
          <>
            <View style={styles.card}>
              <Txt weight={700} style={{ fontSize: 15, color: palette.gray900, marginBottom: 12 }}>Invoices & Taxes Summary</Txt>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {[
                  ["Orders", String(summary.count)],
                  ["Earnings", inr(summary.earnings)],
                  ["Commission", inr(summary.commission)],
                  ["Gross amount", inr(summary.gross)],
                  ...(summary.deliveryFeeEarned > 0 ? [["Delivery fee earned", inr(summary.deliveryFeeEarned)]] : []),
                ].map(([l, v]) => (
                  <View key={l} style={styles.sumCell}>
                    <Txt style={{ fontSize: 11, color: palette.gray500 }}>{l}</Txt>
                    <Txt weight={700} style={{ fontSize: 15, color: palette.gray900, marginTop: 2 }}>{v}</Txt>
                  </View>
                ))}
              </View>
            </View>
            <View style={styles.card}>
              <Txt weight={700} style={{ fontSize: 15, color: palette.gray900, marginBottom: 10 }}>Order invoice details</Txt>
              {loading ? (
                <Txt style={styles.empty}>Loading invoice data...</Txt>
              ) : invoiceOrders.length === 0 ? (
                <Txt style={styles.empty}>No invoice data available for selected range.</Txt>
              ) : (
                invoiceOrders.map((o, i) => (
                  <View key={`${o.orderId || i}-inv`} style={[styles.invRow, i > 0 && { borderTopWidth: 1, borderTopColor: palette.gray100 }]}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                      <Txt weight={600} numberOfLines={1} style={{ flex: 1, fontSize: 13, color: palette.gray900 }}>#{o.orderId || "N/A"}</Txt>
                      <Txt style={{ fontSize: 11, color: palette.gray500 }}>{o.createdAt || o.date ? fmtShort(new Date(o.createdAt || o.date)) : ""}</Txt>
                    </View>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
                      <Txt style={styles.invMeta}>Gross: {inr(o.totalAmount || o.orderTotal)}</Txt>
                      <Txt style={styles.invMeta}>Commission: {inr(o.commission)}</Txt>
                      <Txt weight={600} style={[styles.invMeta, { color: palette.green600 }]}>Earning: {inr(o.payout || o.restaurantEarning)}</Txt>
                    </View>
                    <DeliveryFeeNote order={o} />
                  </View>
                ))
              )}
            </View>
          </>
        )}
      </ScrollView>

      <Modal visible={rangeOpen} transparent animationType="fade" onRequestClose={() => setRangeOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setRangeOpen(false)}>
          <Pressable style={styles.sheet}>
            <Txt weight={700} style={{ fontSize: 15, color: palette.gray900, marginBottom: 8 }}>Select Date Range</Txt>
            {ranges.map((r) => (
              <Pressable key={r.label} onPress={() => { setRange(r); setRangeOpen(false); }} style={[styles.rangeOpt, range.label === r.label && { backgroundColor: palette.gray100 }]}>
                <View style={{ flex: 1 }}>
                  <Txt weight={600} style={{ fontSize: 13, color: palette.gray900 }}>{r.label}</Txt>
                  <Txt style={{ fontSize: 11, color: palette.gray500 }}>{`${fmtShort(r.startDate)} - ${fmtShort(r.endDate)}`}</Txt>
                </View>
                {range.label === r.label ? <Check size={16} color={palette.gray900} /> : null}
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={withdrawOpen} transparent animationType="slide" onRequestClose={() => setWithdrawOpen(false)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
          <Pressable style={[styles.backdrop, { justifyContent: "flex-end", padding: 0 }]} onPress={() => setWithdrawOpen(false)}>
            <Pressable style={styles.wSheet}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Txt weight={700} style={{ fontSize: 18, color: palette.gray900 }}>Withdraw Amount</Txt>
                <Pressable onPress={() => { setWithdrawOpen(false); setAmount(""); }} hitSlop={8}>
                  <X size={20} color={palette.gray500} />
                </Pressable>
              </View>
              <Txt style={{ fontSize: 12, color: palette.gray500, marginTop: 4 }}>Available: {inr(payout)}</Txt>
              <Txt weight={600} style={{ fontSize: 13, color: palette.gray700, marginTop: 16, marginBottom: 6 }}>Enter Amount to Withdraw</Txt>
              <TextInput value={amount} onChangeText={(t) => setAmount(t.replace(/[^\d.]/g, ""))} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={palette.gray400} style={styles.amount} autoFocus />
              <View style={{ flexDirection: "row", gap: 10, marginTop: 16 }}>
                <Pressable onPress={() => { setWithdrawOpen(false); setAmount(""); }} style={[styles.footBtn, { backgroundColor: palette.gray100 }]}>
                  <Txt weight={600} style={{ color: palette.gray700 }}>Cancel</Txt>
                </Pressable>
                <Pressable disabled={!canSubmit} onPress={submitWithdraw} style={[styles.footBtn, { backgroundColor: palette.black }, !canSubmit && { opacity: 0.4 }]}>
                  <Txt weight={600} style={{ color: palette.white }}>{submitting ? "Submitting..." : "Submit Request"}</Txt>
                </Pressable>
              </View>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: palette.white, borderBottomWidth: 1, borderBottomColor: palette.gray100 },
  tab: { flex: 1, height: 44, borderRadius: 999, borderWidth: 1, borderColor: palette.gray300, alignItems: "center", justifyContent: "center", backgroundColor: palette.white },
  h2: { fontSize: 16, color: palette.gray900, marginBottom: 10 },
  card: { backgroundColor: palette.white, borderRadius: 14, borderWidth: 1, borderColor: palette.gray200, padding: 16 },
  feeBox: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: palette.green50, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, marginTop: 10 },
  withdraw: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 48, borderRadius: 10, marginTop: 16 },
  empty: { fontSize: 13, color: palette.gray500, textAlign: "center", padding: 16 },
  wRow: { flexDirection: "row", alignItems: "center", gap: 10, padding: 14 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  rangeBtn: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: palette.white, borderRadius: 12, borderWidth: 1, borderColor: palette.gray200, paddingHorizontal: 12, paddingVertical: 10 },
  reportBtn: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: palette.gray200, backgroundColor: palette.white },
  orderRow: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: palette.white, borderRadius: 12, borderWidth: 1, borderColor: palette.gray200, padding: 14 },
  sumCell: { width: "47%", flexGrow: 1, backgroundColor: palette.gray50, borderRadius: 10, padding: 10 },
  invRow: { paddingVertical: 10 },
  invMeta: { fontSize: 11, color: palette.gray600 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", padding: 20 },
  sheet: { backgroundColor: palette.white, borderRadius: 16, padding: 14 },
  rangeOpt: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 10, borderRadius: 10 },
  wSheet: { backgroundColor: palette.white, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 32 },
  amount: { height: 56, borderRadius: 12, borderWidth: 1, borderColor: palette.gray300, paddingHorizontal: 16, paddingVertical: 0, fontFamily: fonts.bold, fontSize: 22, color: palette.gray900, includeFontPadding: false },
  footBtn: { flex: 1, height: 48, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
