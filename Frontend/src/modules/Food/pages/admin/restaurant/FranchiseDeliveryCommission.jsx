import React, { useEffect, useMemo, useState } from 'react';
import { Bike, RefreshCw, Search, Pencil, RotateCcw, Save, X } from 'lucide-react';
import { adminAPI } from '@food/api';
import { toast } from 'sonner';

const RUPEE = '₹';

const formatCommission = (c) =>
  !c ? '-' : c.type === 'amount' ? `${RUPEE}${Number(c.value || 0)} per order` : `${Number(c.value || 0)}% of fee`;

/** Example split for a sample fee, so admin sees what the franchise keeps. */
const exampleSplit = (c, fee = 40) => {
  const v = Number(c?.value || 0);
  const cut = Math.min(fee, Math.max(0, c?.type === 'amount' ? v : (fee * v) / 100));
  return { cut: Math.round(cut * 100) / 100, keeps: Math.round((fee - cut) * 100) / 100, fee };
};

function CommissionInput({ value, onChange }) {
  return (
    <div className="flex items-center gap-2">
      <select
        value={value.type}
        onChange={(e) => onChange({ ...value, type: e.target.value })}
        className="px-3 py-2 rounded-xl border border-neutral-200 text-sm bg-white"
      >
        <option value="percentage">Percentage (%)</option>
        <option value="amount">Fixed ({RUPEE})</option>
      </select>
      <input
        type="number"
        min="0"
        max={value.type === 'percentage' ? 100 : undefined}
        step="0.01"
        value={value.value}
        onChange={(e) => onChange({ ...value, value: e.target.value })}
        className="w-28 px-3 py-2 rounded-xl border border-neutral-200 text-sm"
      />
    </div>
  );
}

export default function FranchiseDeliveryCommission() {
  const [loading, setLoading] = useState(true);
  const [global, setGlobal] = useState({ type: 'percentage', value: 0 });
  const [globalDraft, setGlobalDraft] = useState({ type: 'percentage', value: 0 });
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [franchises, setFranchises] = useState([]);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null); // { restaurantId, type, value, notes }
  const [savingRow, setSavingRow] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await adminAPI.getFranchiseDeliveryCommissions();
      const data = res?.data?.data || {};
      const g = data.global || { type: 'percentage', value: 0 };
      setGlobal(g);
      setGlobalDraft({ type: g.type, value: String(g.value ?? 0) });
      setFranchises(Array.isArray(data.franchises) ? data.franchises : []);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to load delivery commissions');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return franchises;
    return franchises.filter((f) => `${f.name} ${f.ownerName}`.toLowerCase().includes(q));
  }, [franchises, search]);

  const saveGlobal = async () => {
    setSavingGlobal(true);
    try {
      const res = await adminAPI.updateGlobalFranchiseDeliveryCommission({
        type: globalDraft.type,
        value: Number(globalDraft.value),
      });
      setGlobal(res?.data?.data?.global || globalDraft);
      toast.success('Default delivery commission saved');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to save');
    } finally {
      setSavingGlobal(false);
    }
  };

  const saveRow = async () => {
    if (!editing) return;
    setSavingRow(true);
    try {
      await adminAPI.setFranchiseDeliveryCommission(editing.restaurantId, {
        type: editing.type,
        value: Number(editing.value),
        notes: editing.notes || '',
      });
      toast.success('Commission saved for this franchise');
      setEditing(null);
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to save');
    } finally {
      setSavingRow(false);
    }
  };

  const resetRow = async (restaurantId) => {
    try {
      await adminAPI.resetFranchiseDeliveryCommission(restaurantId);
      toast.success('Franchise now uses the default commission');
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to reset');
    }
  };

  const globalExample = exampleSplit({ type: globalDraft.type, value: Number(globalDraft.value) || 0 });

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-neutral-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-purple-100 text-purple-700">
              <Bike className="w-6 h-6" />
            </span>
            <h1 className="text-2xl font-bold text-neutral-900">Franchise Delivery Commission</h1>
          </div>
          <p className="text-sm text-neutral-500 mt-1 max-w-3xl">
            When a franchise delivers with its own riders, the franchise keeps the delivery fee (excluding GST)
            minus this commission. Free deliveries carry no commission. Changes apply to new orders only.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-neutral-200 text-sm font-medium text-neutral-700 hover:bg-neutral-50 transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-purple-600' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="bg-white p-6 rounded-2xl border border-neutral-200 shadow-xs space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">Default for all franchises</h2>
          <p className="text-sm text-neutral-500">Used by every franchise that has no custom commission below.</p>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <CommissionInput value={globalDraft} onChange={setGlobalDraft} />
          <button
            type="button"
            onClick={saveGlobal}
            disabled={savingGlobal}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-purple-600 text-white text-sm font-semibold hover:bg-purple-700 disabled:opacity-60 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {savingGlobal ? 'Saving...' : 'Save default'}
          </button>
          <span className="text-sm text-neutral-500">
            Example: on a {RUPEE}{globalExample.fee} fee, admin gets {RUPEE}{globalExample.cut}, franchise keeps {RUPEE}{globalExample.keeps}
          </span>
        </div>
        <p className="text-xs text-neutral-400">Current saved default: {formatCommission(global)}</p>
      </div>

      <div className="bg-white rounded-2xl border border-neutral-200 shadow-xs">
        <div className="p-4 border-b border-neutral-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-neutral-900">Per-franchise commission</h2>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search franchise or owner"
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-neutral-200 text-sm"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-neutral-50 text-neutral-500 text-xs uppercase tracking-wider">
              <tr>
                <th className="text-left px-4 py-3">Franchise</th>
                <th className="text-left px-4 py-3">Own delivery</th>
                <th className="text-left px-4 py-3">Commission on delivery fee</th>
                <th className="text-right px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {loading && (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-neutral-400">Loading...</td></tr>
              )}
              {!loading && filtered.length === 0 && (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-neutral-400">No franchise outlets found</td></tr>
              )}
              {!loading && filtered.map((f) => {
                const isEditing = editing?.restaurantId === f.restaurantId;
                return (
                  <tr key={f.restaurantId} className="align-top">
                    <td className="px-4 py-3">
                      <p className="font-medium text-neutral-900">{f.name || 'Unnamed outlet'}</p>
                      {f.ownerName && <p className="text-xs text-neutral-500">{f.ownerName}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${f.ownDeliveryOn ? 'bg-green-50 text-green-700' : 'bg-neutral-100 text-neutral-500'}`}>
                        {f.ownDeliveryOn ? 'ON' : 'OFF'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {isEditing ? (
                        <div className="space-y-2">
                          <CommissionInput
                            value={editing}
                            onChange={(v) => setEditing((prev) => ({ ...prev, ...v }))}
                          />
                          <input
                            value={editing.notes}
                            onChange={(e) => setEditing((prev) => ({ ...prev, notes: e.target.value }))}
                            placeholder="Note (optional)"
                            className="w-full max-w-sm px-3 py-2 rounded-xl border border-neutral-200 text-sm"
                          />
                        </div>
                      ) : f.custom ? (
                        <div>
                          <p className="font-medium text-neutral-900">{formatCommission(f.custom)}</p>
                          <p className="text-xs text-purple-600">Custom{f.notes ? ` - ${f.notes}` : ''}</p>
                        </div>
                      ) : (
                        <div>
                          <p className="text-neutral-700">{formatCommission(global)}</p>
                          <p className="text-xs text-neutral-400">Default</p>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2">
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              onClick={saveRow}
                              disabled={savingRow}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-purple-600 text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                            >
                              <Save className="w-3.5 h-3.5" /> {savingRow ? 'Saving...' : 'Save'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditing(null)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-neutral-200 text-xs cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" /> Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => setEditing({
                                restaurantId: f.restaurantId,
                                type: (f.custom || global).type,
                                value: String((f.custom || global).value ?? 0),
                                notes: f.notes || '',
                              })}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-neutral-200 text-xs hover:bg-neutral-50 cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" /> {f.custom ? 'Edit' : 'Set custom'}
                            </button>
                            {f.custom && (
                              <button
                                type="button"
                                onClick={() => resetRow(f.restaurantId)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-neutral-200 text-xs hover:bg-neutral-50 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" /> Use default
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
