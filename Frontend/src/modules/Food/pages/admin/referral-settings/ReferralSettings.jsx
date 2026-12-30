import { useEffect, useState } from "react"
import { Save, Loader2, Gift } from "lucide-react"
import { Button } from "@food/components/ui/button"
import { adminAPI } from "@food/api"
import { toast } from "sonner"

const debugError = (...args) => {}

export default function ReferralSettings() {
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [settings, setSettings] = useState({
    referralRewardUser: "",
    referralRewardDelivery: "",
    referralLimitUser: "",
    referralLimitDelivery: "",
    referralMaxUsagePercent: "",
  })

  const fetchSettings = async () => {
    try {
      setLoading(true)
      const res = await adminAPI.getReferralSettings()
      const s = res?.data?.data?.referralSettings
      if (res?.data?.success && s) {
        setSettings({
          referralRewardUser: s.referralRewardUser ?? "",
          referralRewardDelivery: s.referralRewardDelivery ?? "",
          referralLimitUser: s.referralLimitUser ?? "",
          referralLimitDelivery: s.referralLimitDelivery ?? "",
          referralMaxUsagePercent: s.referralMaxUsagePercent ?? "",
        })
      } else {
        setSettings({
          referralRewardUser: "",
          referralRewardDelivery: "",
          referralLimitUser: "",
          referralLimitDelivery: "",
          referralMaxUsagePercent: "",
        })
      }
    } catch (e) {
      debugError("Error fetching referral settings:", e)
      toast.error("Failed to load referral settings")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchSettings()
  }, [])

  const usagePercent = settings.referralMaxUsagePercent === "" ? 0 : Number(settings.referralMaxUsagePercent)
  const usageError =
    !Number.isFinite(usagePercent) || usagePercent < 0 || usagePercent > 100 ? "Enter a percentage from 0 to 100" : ""

  const handleSave = async () => {
    if (usageError) {
      toast.error(usageError)
      return
    }
    try {
      setSaving(true)
      const body = {
        referralRewardUser: settings.referralRewardUser === "" ? 0 : Number(settings.referralRewardUser),
        referralRewardDelivery: settings.referralRewardDelivery === "" ? 0 : Number(settings.referralRewardDelivery),
        referralLimitUser: settings.referralLimitUser === "" ? 0 : Number(settings.referralLimitUser),
        referralLimitDelivery: settings.referralLimitDelivery === "" ? 0 : Number(settings.referralLimitDelivery),
        referralMaxUsagePercent: settings.referralMaxUsagePercent === "" ? 0 : Number(settings.referralMaxUsagePercent),
        isActive: true,
      }
      const res = await adminAPI.createOrUpdateReferralSettings(body)
      if (res?.data?.success) {
        toast.success("Referral settings saved successfully")
        const saved = res?.data?.data?.referralSettings
        if (saved) {
          setSettings({
            referralRewardUser: saved.referralRewardUser ?? "",
            referralRewardDelivery: saved.referralRewardDelivery ?? "",
            referralLimitUser: saved.referralLimitUser ?? "",
            referralLimitDelivery: saved.referralLimitDelivery ?? "",
            referralMaxUsagePercent: saved.referralMaxUsagePercent ?? "",
          })
        }
      } else {
        toast.error(res?.data?.message || "Failed to save referral settings")
      }
    } catch (e) {
      debugError("Error saving referral settings:", e)
      toast.error(e?.response?.data?.message || "Failed to save referral settings")
    } finally {
      setSaving(false)
    }
  }

  const onChange = (key) => (e) => {
    const v = String(e.target.value ?? "")
      .replace(/[^\d.]/g, "")
      .replace(/^0+(\d)/, "$1")
    setSettings((prev) => ({ ...prev, [key]: v }))
  }

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-orange-400 to-orange-600 flex items-center justify-center">
            <Gift className="w-6 h-6 text-white" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900">Referral Settings</h1>
        </div>
        <p className="text-sm text-slate-600">
          Configure referral rewards, maximum credits per referrer, and how much referral money customers can use per order.
        </p>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="p-6">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-xl font-bold text-slate-900">Configuration</h2>
              <p className="text-sm text-slate-500 mt-1">
                Rewards apply to new referrals. The usage limit applies to new orders.
              </p>
            </div>
            <Button
              onClick={handleSave}
              disabled={saving || loading || Boolean(usageError)}
              className="bg-orange-600 hover:bg-orange-700 text-white flex items-center gap-2"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  Save Settings
                </>
              )}
            </Button>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 animate-spin text-orange-600" />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="border border-slate-200 rounded-xl p-4">
                <h3 className="font-semibold text-slate-900 mb-3">User Referral</h3>
                <label className="block text-sm text-slate-600 mb-1">Reward amount (₹)</label>
                <input
                  value={settings.referralRewardUser}
                  onChange={onChange("referralRewardUser")}
                  inputMode="numeric"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2"
                  placeholder="e.g. 50"
                />
                <label className="block text-sm text-slate-600 mb-1 mt-3">Max credits per referrer</label>
                <input
                  value={settings.referralLimitUser}
                  onChange={onChange("referralLimitUser")}
                  inputMode="numeric"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2"
                  placeholder="e.g. 10"
                />
                <label htmlFor="referral-usage" className="block text-sm text-slate-600 mb-1 mt-3">
                  Referral money usable per order (%)
                </label>
                <div className="relative">
                  <input
                    id="referral-usage"
                    value={settings.referralMaxUsagePercent}
                    onChange={onChange("referralMaxUsagePercent")}
                    inputMode="decimal"
                    aria-invalid={Boolean(usageError)}
                    aria-describedby="referral-usage-help"
                    className={`w-full border rounded-lg pl-3 pr-8 py-2 ${usageError ? "border-red-400" : "border-slate-200"}`}
                    placeholder="e.g. 10"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">%</span>
                </div>
                <p id="referral-usage-help" className={`text-xs mt-1.5 ${usageError ? "text-red-600" : "text-slate-500"}`}>
                  {usageError ||
                    (usagePercent > 0
                      ? `On a ₹500 order a customer can use up to ₹${Math.min(499, Math.floor(5 * usagePercent))} of their referral money. They pay the rest.`
                      : "0 = no limit: referral money works like normal wallet money and there is no separate option in the cart.")}
                </p>
              </div>

              <div className="border border-slate-200 rounded-xl p-4">
                <h3 className="font-semibold text-slate-900 mb-3">Delivery Partner Referral</h3>
                <label className="block text-sm text-slate-600 mb-1">Reward amount (₹)</label>
                <input
                  value={settings.referralRewardDelivery}
                  onChange={onChange("referralRewardDelivery")}
                  inputMode="numeric"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2"
                  placeholder="e.g. 2000"
                />
                <label className="block text-sm text-slate-600 mb-1 mt-3">Max credits per referrer</label>
                <input
                  value={settings.referralLimitDelivery}
                  onChange={onChange("referralLimitDelivery")}
                  inputMode="numeric"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2"
                  placeholder="e.g. 5"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

