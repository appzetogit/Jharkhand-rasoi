import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl } from "react-native";
import { clearPublicCaches } from "../api";

const SPINNER = "#d97706"; // amber — brand yellow is too faint on the white spinner disc

// progressViewOffset: push the Android spinner below the status bar on edge-to-edge screens
const makeControl = (refreshing, onRefresh, progressViewOffset) =>
  createElement(RefreshControl, { refreshing, onRefresh, colors: [SPINNER], tintColor: SPINNER, progressViewOffset });

/**
 * Pull-to-refresh for a screen with a single async reload.
 * Use `refreshControl={refreshControl}` on the vertical ScrollView / FlatList.
 * Clears the public GET caches first so data is fresh. The spinner stays until the reload settles
 * (errors are swallowed — screens show their own).
 */
export const usePullRefresh = (reload, { progressViewOffset } = {}) => {
  const [refreshing, setRefreshing] = useState(false);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    clearPublicCaches();
    try {
      await reloadRef.current?.();
    } catch {
      // screen-level error UI handles failures
    } finally {
      setRefreshing(false);
    }
  }, []);

  return { refreshing, onRefresh, refreshControl: makeControl(refreshing, onRefresh, progressViewOffset) };
};

/**
 * Pull-to-refresh for screens whose data loads in effects. Add `refreshTick` to those effects' deps;
 * the spinner stays until `isBusy` has gone true and back to false (or a short fallback if it never
 * goes busy, e.g. everything came from cache), capped at 15s.
 */
export const usePullRefreshTick = (isBusy, { progressViewOffset } = {}) => {
  const [refreshTick, setRefreshTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const sawBusyRef = useRef(false);

  const onRefresh = useCallback(() => {
    sawBusyRef.current = false;
    clearPublicCaches();
    setRefreshing(true);
    setRefreshTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!refreshing) return;
    if (isBusy) sawBusyRef.current = true;
    else if (sawBusyRef.current) setRefreshing(false);
  }, [refreshing, isBusy]);

  useEffect(() => {
    if (!refreshing) return undefined;
    const quiet = setTimeout(() => !sawBusyRef.current && setRefreshing(false), 1500);
    const cap = setTimeout(() => setRefreshing(false), 15000);
    return () => {
      clearTimeout(quiet);
      clearTimeout(cap);
    };
  }, [refreshing]);

  return { refreshTick, refreshing, onRefresh, refreshControl: makeControl(refreshing, onRefresh, progressViewOffset) };
};
