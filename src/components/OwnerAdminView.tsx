import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  XCircle,
  Users,
  Clock,
  SlidersHorizontal,
  Search,
  Save,
  ShieldCheck,
  AlertCircle,
  Copy,
  Check,
  Plus,
  Ban,
  Smartphone,
  Pencil,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  DEFAULT_PLAY_STORE_URL,
  VALIDATION,
  VOICE_LANGUAGES,
  formatDateAndTime,
  formatValidityDate,
  getRemainingValidityDays,
  getSellerAccountState,
  hasActiveValidity,
  isOwnerEmail,
  type AppVersionConfig,
  type MerchantProfile,
  type RechargeRequest,
  type SimSlotFilter,
  type SubscriptionConfig,
  type SubscriptionStatus,
  type VoiceLanguageCode,
} from '../types';
import {
  approveRechargeRequest,
  ownerCreateSeller,
  ownerDeleteSeller,
  ownerGrantSellerValidity,
  ownerRevokeSellerValidity,
  ownerUpdateSeller,
  rejectRechargeRequest,
  saveAppVersionConfig,
  saveSubscriptionConfig,
  subscribeToAllMerchants,
  subscribeToAllRechargeRequests,
} from '../lib/subscriptionService';

interface OwnerAdminViewProps {
  ownerEmail: string;
  config: SubscriptionConfig;
  versionConfig: AppVersionConfig;
  installedVersionCode: number;
  installedVersionName: string;
}

type OwnerTab = 'sellers' | 'requests' | 'config' | 'version';

export function OwnerAdminView({
  ownerEmail,
  config,
  versionConfig,
  installedVersionCode,
  installedVersionName,
}: OwnerAdminViewProps) {
  const [activeTab, setActiveTab] = useState<OwnerTab>('sellers');
  const [merchants, setMerchants] = useState<MerchantProfile[]>([]);
  const [requests, setRequests] = useState<RechargeRequest[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedUtrId, setCopiedUtrId] = useState<string | null>(null);
  const [customDaysBySeller, setCustomDaysBySeller] = useState<Record<string, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Add / Edit Seller modal state
  const [sellerModalOpen, setSellerModalOpen] = useState(false);
  const [editingSeller, setEditingSeller] = useState<MerchantProfile | null>(null);
  const [formCustomId, setFormCustomId] = useState('');
  const [formShopName, setFormShopName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formMobile, setFormMobile] = useState('');
  const [formUpiId, setFormUpiId] = useState('');
  const [formLanguage, setFormLanguage] = useState<VoiceLanguageCode>('en-IN');
  const [formSimSlot, setFormSimSlot] = useState<SimSlotFilter>('sim1');
  const [formAccountLast4, setFormAccountLast4] = useState('');
  const [formAccountDeleted, setFormAccountDeleted] = useState(false);
  const [formRegComplete, setFormRegComplete] = useState(true);
  const [formSubStatus, setFormSubStatus] = useState<SubscriptionStatus>('active');
  const [formValidityDays, setFormValidityDays] = useState('30');
  const [formPlanLabel, setFormPlanLabel] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [savingSeller, setSavingSeller] = useState(false);

  // Config form state
  const [prepaidEnabled, setPrepaidEnabled] = useState(config.prepaidEnabled);
  const [upiPaymentEnabled, setUpiPaymentEnabled] = useState(config.upiPaymentEnabled);
  const [autoApproveUtrEnabled, setAutoApproveUtrEnabled] = useState(config.autoApproveUtrEnabled);
  const [billingUpiId, setBillingUpiId] = useState((config.billingUpiId || '').toLowerCase());
  const [billingPayeeName, setBillingPayeeName] = useState(config.billingPayeeName);
  const [billingNote, setBillingNote] = useState(config.billingNote);
  const [plan30Days, setPlan30Days] = useState(String(config.plan30Days));
  const [plan30Price, setPlan30Price] = useState(String(config.plan30Price));
  const [plan90Days, setPlan90Days] = useState(String(config.plan90Days));
  const [plan90Price, setPlan90Price] = useState(String(config.plan90Price));
  const [savingConfig, setSavingConfig] = useState(false);
  const [previewQrUrl, setPreviewQrUrl] = useState('');

  // App Version control form state
  const [enforceMinVersion, setEnforceMinVersion] = useState(versionConfig.enforceMinVersion);
  const [minVersionCode, setMinVersionCode] = useState(String(versionConfig.minVersionCode));
  const [latestVersionName, setLatestVersionName] = useState(versionConfig.latestVersionName);
  const [updateUrl, setUpdateUrl] = useState(versionConfig.updateUrl);
  const [updateMessage, setUpdateMessage] = useState(versionConfig.updateMessage);
  const [savingVersion, setSavingVersion] = useState(false);

  useEffect(() => {
    setPrepaidEnabled(config.prepaidEnabled);
    setUpiPaymentEnabled(config.upiPaymentEnabled);
    setAutoApproveUtrEnabled(config.autoApproveUtrEnabled);
    setBillingUpiId((config.billingUpiId || '').toLowerCase());
    setBillingPayeeName(config.billingPayeeName);
    setBillingNote(config.billingNote);
    setPlan30Days(String(config.plan30Days));
    setPlan30Price(String(config.plan30Price));
    setPlan90Days(String(config.plan90Days));
    setPlan90Price(String(config.plan90Price));
  }, [config]);

  useEffect(() => {
    setEnforceMinVersion(versionConfig.enforceMinVersion);
    setMinVersionCode(String(versionConfig.minVersionCode));
    setLatestVersionName(versionConfig.latestVersionName);
    setUpdateUrl(versionConfig.updateUrl);
    setUpdateMessage(versionConfig.updateMessage);
  }, [versionConfig]);

  useEffect(() => {
    let loadedMerchants = false;
    let loadedRequests = false;
    const markReady = () => {
      if (loadedMerchants && loadedRequests) setLoadingData(false);
    };

    const unsubMerchants = subscribeToAllMerchants(
      (list) => {
        setMerchants(list);
        loadedMerchants = true;
        markReady();
      },
      (err) => {
        setActionError(err.message);
        setLoadingData(false);
      }
    );

    const unsubRequests = subscribeToAllRechargeRequests(
      (list) => {
        setRequests(list);
        loadedRequests = true;
        markReady();
      },
      (err) => {
        setActionError(err.message);
        setLoadingData(false);
      }
    );

    return () => {
      unsubMerchants();
      unsubRequests();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const cleanUpi = billingUpiId.trim();
    if (!cleanUpi || !VALIDATION.UPI_ID_REGEX.test(cleanUpi)) {
      setPreviewQrUrl('');
      return;
    }
    const price = Math.max(1, Math.round(Number(plan30Price) || 99));
    const params = new URLSearchParams({
      pa: cleanUpi,
      pn: billingPayeeName.trim() || 'BiAp Sound Prepaid',
      am: price.toFixed(2),
      cu: 'INR',
      tn: 'BiApSound-Prepaid',
    });
    QRCode.toDataURL(`upi://pay?${params.toString()}`, {
      width: 180,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (!cancelled) setPreviewQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setPreviewQrUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [billingUpiId, billingPayeeName, plan30Price]);

  const pendingRequests = useMemo(
    () => requests.filter((r) => r.status === 'pending'),
    [requests]
  );

  const metrics = useMemo(() => {
    const now = Date.now();
    let activeCount = 0;
    let expiredCount = 0;
    let activeUpiCount = 0;
    let activeNoUpiCount = 0;
    let inactiveCount = 0;
    for (const m of merchants) {
      if (hasActiveValidity(m, now)) activeCount += 1;
      else expiredCount += 1;
      const state = getSellerAccountState(m);
      if (state === 'active-upi') activeUpiCount += 1;
      else if (state === 'active-no-upi') activeNoUpiCount += 1;
      else inactiveCount += 1;
    }
    return {
      total: merchants.length,
      activeCount,
      expiredCount,
      activeUpiCount,
      activeNoUpiCount,
      inactiveCount,
      pendingCount: pendingRequests.length,
    };
  }, [merchants, pendingRequests.length]);

  const filteredMerchants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return merchants;
    return merchants.filter(
      (m) =>
        m.shopName.toLowerCase().includes(q) ||
        m.sellerEmail.toLowerCase().includes(q) ||
        m.mobileNumber.toLowerCase().includes(q) ||
        m.upiId.toLowerCase().includes(q) ||
        getSellerAccountState(m).includes(q)
    );
  }, [merchants, searchQuery]);

  const flashNotice = (msg: string) => {
    setActionError(null);
    setActionNotice(msg);
    window.setTimeout(() => setActionNotice(null), 3500);
  };

  const handleGrantDays = async (seller: MerchantProfile, days: number, label: string) => {
    setBusyId(seller.ownerId);
    setActionError(null);
    try {
      const nextMs = await ownerGrantSellerValidity(seller.ownerId, days, label);
      flashNotice(`Activated ${seller.shopName} (+${days} days, valid till ${formatValidityDate(nextMs)}).`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update seller validity.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (seller: MerchantProfile) => {
    setBusyId(seller.ownerId);
    setActionError(null);
    try {
      await ownerRevokeSellerValidity(seller.ownerId, 'inactive');
      flashNotice(`Expired validity for ${seller.shopName}. They will now see the Recharge prompt.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to revoke seller validity.');
    } finally {
      setBusyId(null);
    }
  };

  const openAddSellerModal = () => {
    setEditingSeller(null);
    setFormCustomId('');
    setFormShopName('');
    setFormEmail('');
    setFormMobile('');
    setFormUpiId('');
    setFormLanguage('en-IN');
    setFormSimSlot('sim1');
    setFormAccountLast4('');
    setFormAccountDeleted(false);
    setFormRegComplete(true);
    setFormSubStatus('active');
    setFormValidityDays(String(config.plan30Days || 30));
    setFormPlanLabel(`${config.plan30Days || 30} Days Owner Added`);
    setFormError(null);
    setSellerModalOpen(true);
  };

  const openEditSellerModal = (seller: MerchantProfile) => {
    setEditingSeller(seller);
    setFormCustomId(seller.ownerId);
    setFormShopName(seller.shopName);
    setFormEmail(seller.sellerEmail || '');
    setFormMobile(seller.mobileNumber || '');
    setFormUpiId((seller.upiId || '').toLowerCase());
    setFormLanguage(seller.language || 'en-IN');
    setFormSimSlot(seller.simSlotFilter === 'sim2' ? 'sim2' : 'sim1');
    setFormAccountLast4(seller.accountLast4 || '');
    setFormAccountDeleted(Boolean(seller.accountDeleted));
    setFormRegComplete(Boolean(seller.registrationComplete));
    const isCurrentlyActive = hasActiveValidity(seller);
    setFormSubStatus(
      isCurrentlyActive
        ? 'active'
        : seller.subscriptionStatus === 'suspended'
          ? 'suspended'
          : 'inactive'
    );
    setFormValidityDays(isCurrentlyActive ? '' : String(config.plan30Days || 30));
    setFormPlanLabel(seller.subscriptionPlanLabel || '');
    setFormError(null);
    setSellerModalOpen(true);
  };

  const closeSellerModal = () => {
    if (savingSeller) return;
    setSellerModalOpen(false);
    setEditingSeller(null);
    setFormError(null);
  };

  const handleSaveSeller = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSavingSeller(true);
    try {
      const trimmedDays = formValidityDays.trim();
      const parsedDays: number | null =
        formSubStatus !== 'active' || formAccountDeleted
          ? 0
          : trimmedDays === ''
            ? editingSeller
              ? null
              : 30
            : Math.round(Number(trimmedDays));

      const payload = {
        customId: editingSeller ? undefined : formCustomId.trim() || undefined,
        shopName: formShopName,
        sellerEmail: formEmail,
        mobileNumber: formMobile,
        upiId: formUpiId,
        language: formLanguage,
        simSlotFilter: formSimSlot,
        accountLast4: formAccountLast4,
        accountDeleted: editingSeller ? formAccountDeleted : false,
        registrationComplete: formRegComplete,
        subscriptionStatus: formSubStatus,
        validityDays: parsedDays,
        subscriptionPlanLabel: formPlanLabel,
      };

      if (editingSeller) {
        await ownerUpdateSeller(editingSeller.ownerId, payload);
        flashNotice(`Updated seller "${formShopName.trim()}".`);
      } else {
        const created = await ownerCreateSeller(payload);
        flashNotice(`Added seller "${created.shopName}".`);
      }
      setSellerModalOpen(false);
      setEditingSeller(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save seller.');
    } finally {
      setSavingSeller(false);
    }
  };

  const handleDeleteSeller = async (seller: MerchantProfile) => {
    setBusyId(seller.ownerId);
    setActionError(null);
    try {
      await ownerDeleteSeller(seller.ownerId, seller.upiId);
      setConfirmDeleteId(null);
      flashNotice(`Removed seller "${seller.shopName}" and released their UPI ID.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to remove seller.');
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveRequest = async (req: RechargeRequest) => {
    setBusyId(req.id);
    setActionError(null);
    try {
      const nextMs = await approveRechargeRequest(req, ownerEmail, 'Approved by owner');
      flashNotice(
        `Approved ${req.shopName} (+${req.planDays} days · valid till ${formatValidityDate(nextMs)}).`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to approve recharge request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectRequest = async (req: RechargeRequest) => {
    setBusyId(req.id);
    setActionError(null);
    try {
      await rejectRechargeRequest(req.id, ownerEmail, 'Payment could not be verified.');
      flashNotice(`Rejected recharge request for ${req.shopName}.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to reject recharge request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);

    if (!billingPayeeName.trim()) {
      setActionError('Enter a Payee Display Name for the recharge QR.');
      return;
    }

    const p30d = Math.round(Number(plan30Days));
    const p30p = Math.round(Number(plan30Price));
    const p90d = Math.round(Number(plan90Days));
    const p90p = Math.round(Number(plan90Price));
    if (!Number.isFinite(p30d) || p30d < 1 || p30d > 365 || !Number.isFinite(p90d) || p90d < 1 || p90d > 730) {
      setActionError('Plan validity days must be between 1 and 365 (Plan 1) / 730 (Plan 2).');
      return;
    }
    if (
      !Number.isFinite(p30p) ||
      p30p < 1 ||
      p30p > VALIDATION.PLAN_PRICE_MAX ||
      !Number.isFinite(p90p) ||
      p90p < 1 ||
      p90p > VALIDATION.PLAN_PRICE_MAX
    ) {
      setActionError(`Plan prices must be between ₹1 and ₹${VALIDATION.PLAN_PRICE_MAX}.`);
      return;
    }

    setSavingConfig(true);
    try {
      await saveSubscriptionConfig({
        prepaidEnabled,
        upiPaymentEnabled,
        autoApproveUtrEnabled,
        billingUpiId: billingUpiId.trim().toLowerCase(),
        billingPayeeName: billingPayeeName.trim(),
        billingNote,
        plan30Days: p30d,
        plan30Price: p30p,
        plan90Days: p90d,
        plan90Price: p90p,
      });
      flashNotice('Prepaid service plans and UPI billing configuration saved.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save service settings.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveVersionConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingVersion(true);
    setActionError(null);
    try {
      const parsedMin = Math.floor(Number(minVersionCode) || 1);
      await saveAppVersionConfig({
        enforceMinVersion,
        minVersionCode: parsedMin,
        latestVersionName,
        updateUrl,
        updateMessage,
      });
      flashNotice(
        enforceMinVersion
          ? `Version policy saved. Builds older than ${parsedMin} will now be blocked until updated.`
          : 'Version policy saved (force update enforcement is currently OFF).'
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save app version policy.');
    } finally {
      setSavingVersion(false);
    }
  };

  const handleCopyUtr = async (reqId: string, utr: string) => {
    try {
      await navigator.clipboard.writeText(utr);
      setCopiedUtrId(reqId);
      window.setTimeout(() => setCopiedUtrId(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="max-w-5xl space-y-6">
      {/* Header & KPI Strip */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-emerald-700">Owner Service Console</p>
            <h2 className="text-xl font-bold tracking-tight text-slate-900 mt-0.5">
              BiAp Sound Prepaid Management
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Manage seller validity, approve UPI recharges, and configure plans &amp; collection UPI ID.
            </p>
          </div>
          <div className="text-xs font-medium text-slate-600 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              Prepaid Gate: <strong className="text-slate-900">{config.prepaidEnabled ? 'ON' : 'OFF'}</strong>
              {' · '}
              UPI Pay:{' '}
              <strong className={config.upiPaymentEnabled ? 'text-emerald-700' : 'text-amber-700'}>
                {config.upiPaymentEnabled ? 'Enabled' : 'Disabled'}
              </strong>
              {' · '}
              Auto-UTR:{' '}
              <strong className={config.autoApproveUtrEnabled ? 'text-emerald-700' : 'text-slate-600'}>
                {config.autoApproveUtrEnabled ? 'ON' : 'OFF'}
              </strong>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
            <p className="text-xs text-slate-500">Total Sellers</p>
            <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-0.5">
              {metrics.total}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-100">
            <p className="text-xs text-emerald-800">Active Validity</p>
            <p className="text-2xl font-bold text-emerald-900 font-mono tabular-nums mt-0.5">
              {metrics.activeCount}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
            <p className="text-xs text-slate-500">Expired / Inactive</p>
            <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-0.5">
              {metrics.expiredCount}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-amber-50/80 border border-amber-100">
            <p className="text-xs text-amber-800">Pending Recharges</p>
            <p className="text-2xl font-bold text-amber-900 font-mono tabular-nums mt-0.5">
              {metrics.pendingCount}
            </p>
          </div>
        </div>
      </section>

      {/* Owner Section Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab('sellers')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'sellers'
              ? 'border-emerald-600 text-slate-900'
              : 'border-transparent text-slate-500 hover:text-slate-900'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Sellers ({metrics.total})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('requests')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'requests'
              ? 'border-emerald-600 text-slate-900'
              : 'border-transparent text-slate-500 hover:text-slate-900'
          }`}
        >
          <Clock className="w-4 h-4" />
          <span>
            Recharge Requests{metrics.pendingCount > 0 ? ` (${metrics.pendingCount} pending)` : ''}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('config')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'config'
              ? 'border-emerald-600 text-slate-900'
              : 'border-transparent text-slate-500 hover:text-slate-900'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4" />
          <span>Plans &amp; UPI Config</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('version')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'version'
              ? 'border-emerald-600 text-slate-900'
              : 'border-transparent text-slate-500 hover:text-slate-900'
          }`}
        >
          <Smartphone className="w-4 h-4" />
          <span>App Version</span>
        </button>
      </div>

      {actionNotice && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-900 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>{actionNotice}</span>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-900 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* TAB 1: SELLERS & VALIDITY */}
      {activeTab === 'sellers' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search seller by shop name, email, mobile, or UPI ID..."
                className="w-full pl-10 pr-4 py-2.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-emerald-600"
              />
            </div>
            <button
              type="button"
              onClick={openAddSellerModal}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 transition-colors cursor-pointer shrink-0 min-h-[42px]"
            >
              <UserPlus className="w-4 h-4 shrink-0" />
              <span>Add Seller</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-slate-600">
            <span>
              active-upi: <strong className="text-emerald-700">{metrics.activeUpiCount}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              active-no-upi: <strong className="text-amber-700">{metrics.activeNoUpiCount}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              inactive: <strong className="text-red-700">{metrics.inactiveCount}</strong>
            </span>
          </div>

          {loadingData ? (
            <p className="text-sm text-slate-500 py-6 text-center">Loading registered sellers...</p>
          ) : filteredMerchants.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">No matching sellers found.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredMerchants.map((seller) => {
                const active = hasActiveValidity(seller);
                const accountState = getSellerAccountState(seller);
                const daysLeft = getRemainingValidityDays(seller.subscriptionValidUntilMs);
                const isBusy = busyId === seller.ownerId;
                const customDays = customDaysBySeller[seller.ownerId] ?? '';
                const isSelfOwner = isOwnerEmail(seller.sellerEmail);
                const confirmingDelete = confirmDeleteId === seller.ownerId;

                return (
                  <div
                    key={seller.ownerId}
                    className="py-4 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            {seller.shopName}
                          </p>
                          {isSelfOwner && (
                            <span className="text-[11px] font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md">
                              Owner
                            </span>
                          )}
                          <span
                            className={`text-[11px] font-mono font-semibold px-2 py-0.5 rounded-md ${
                              accountState === 'active-upi'
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                : accountState === 'active-no-upi'
                                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                  : 'bg-red-50 text-red-800 border border-red-200'
                            }`}
                          >
                            {accountState}
                          </span>
                          <span
                            className={`text-xs font-semibold ${
                              active ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {accountState === 'inactive'
                              ? 'Removed by user'
                              : active
                                ? `${daysLeft}d left (till ${formatValidityDate(
                                    seller.subscriptionValidUntilMs
                                  )})${seller.subscriptionPlanLabel ? ` · ${seller.subscriptionPlanLabel}` : ''}`
                                : seller.subscriptionStatus === 'suspended'
                                  ? 'Suspended'
                                  : 'Expired'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 break-all">
                          {seller.sellerEmail || 'No email recorded'}
                          {seller.mobileNumber ? ` · ${seller.mobileNumber}` : ''}
                          {seller.upiId ? ` · ${seller.upiId}` : ' · No UPI set'}
                          {` · ${seller.simSlotFilter === 'sim2' ? 'SIM 2' : 'SIM 1'}`}
                          {seller.accountLast4 ? ` · A/c **${seller.accountLast4}` : ''}
                          {!seller.registrationComplete && accountState !== 'inactive' ? ' · Unregistered' : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleGrantDays(
                              seller,
                              config.plan30Days,
                              `${config.plan30Days} Days Prepaid (₹${config.plan30Price})`
                            )
                          }
                          className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50 cursor-pointer min-h-[38px]"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{config.plan30Days}d</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleGrantDays(
                              seller,
                              config.plan90Days,
                              `${config.plan90Days} Days Prepaid (₹${config.plan90Price})`
                            )
                          }
                          className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer min-h-[38px]"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{config.plan90Days}d</span>
                        </button>

                        <div className="inline-flex items-center gap-1">
                          <input
                            type="number"
                            min={1}
                            max={365}
                            value={customDays}
                            onChange={(e) =>
                              setCustomDaysBySeller((prev) => ({
                                ...prev,
                                [seller.ownerId]: e.target.value,
                              }))
                            }
                            placeholder="Days"
                            aria-label={`Custom days for ${seller.shopName}`}
                            className="w-16 px-2 py-1.5 text-xs font-mono text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 min-h-[38px]"
                          />
                          <button
                            type="button"
                            disabled={isBusy || !customDays || Math.round(Number(customDays)) < 1}
                            onClick={() => {
                              const rawDays = Math.round(Number(customDays));
                              if (Number.isFinite(rawDays) && rawDays >= 1) {
                                const safeDays = Math.min(730, rawDays);
                                void handleGrantDays(seller, safeDays, `${safeDays} Days Owner Grant`);
                                setCustomDaysBySeller((prev) => ({ ...prev, [seller.ownerId]: '' }));
                              }
                            }}
                            className="px-2.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 rounded-lg hover:bg-slate-200 disabled:opacity-40 cursor-pointer min-h-[38px]"
                          >
                            Add
                          </button>
                        </div>

                        {active && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRevoke(seller)}
                            className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 disabled:opacity-50 cursor-pointer min-h-[38px]"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>Expire</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openEditSellerModal(seller)}
                          aria-label={`Edit ${seller.shopName}`}
                          className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 cursor-pointer min-h-[38px]"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>

                        {!isSelfOwner && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(confirmingDelete ? null : seller.ownerId)}
                            aria-label={`Remove ${seller.shopName}`}
                            className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50 cursor-pointer min-h-[38px]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {confirmingDelete && !isSelfOwner && (
                      <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="text-xs text-red-900">
                          <p className="font-semibold">Remove {seller.shopName}?</p>
                          <p className="text-red-700 mt-0.5">
                            This deletes their shop profile, linked counter devices, and releases their UPI ID lock. Their Google login itself is unaffected.
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteSeller(seller)}
                            className="px-3 py-2 text-xs font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50 cursor-pointer min-h-[36px]"
                          >
                            {isBusy ? 'Removing...' : 'Confirm Remove'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer min-h-[36px]"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: RECHARGE REQUESTS */}
      {activeTab === 'requests' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
          {loadingData ? (
            <p className="text-sm text-slate-500 py-6 text-center">Loading recharge requests...</p>
          ) : requests.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              No seller recharge requests yet. When sellers submit a UPI recharge or activation request, it will appear here in real time.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {requests.map((req) => {
                const isBusy = busyId === req.id;
                return (
                  <div
                    key={req.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-slate-900">{req.shopName}</p>
                        <span className="font-mono text-xs font-semibold text-slate-800">
                          {req.planDays} Days · ₹{req.amount}
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            req.status === 'approved'
                              ? 'text-emerald-700'
                              : req.status === 'rejected'
                                ? 'text-red-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {req.status === 'approved'
                            ? 'Approved'
                            : req.status === 'rejected'
                              ? 'Rejected'
                              : 'Pending'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 break-all">
                        {req.sellerEmail}
                        {req.mobileNumber ? ` · ${req.mobileNumber}` : ''} ·{' '}
                        {formatDateAndTime(req.createdAt)}
                      </p>
                      {req.utrReference ? (
                        <div className="flex items-center gap-2 pt-0.5">
                          <span className="font-mono text-xs text-slate-800">
                            UPI UTR: {req.utrReference}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyUtr(req.id, req.utrReference)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer"
                          >
                            {copiedUtrId === req.id ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedUtrId === req.id ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      ) : (
                        <p className="text-xs text-slate-400">
                          Direct activation request (no UTR entered)
                        </p>
                      )}
                    </div>

                    {req.status === 'pending' && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleApproveRequest(req)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50 cursor-pointer min-h-[40px]"
                        >
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          <span>Approve (+{req.planDays}d)</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRejectRequest(req)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50 cursor-pointer min-h-[40px]"
                        >
                          <XCircle className="w-4 h-4 shrink-0" />
                          <span>Reject</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: PLANS & CONFIGURABLE UPI */}
      {activeTab === 'config' && (
        <form onSubmit={handleSaveConfig} className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Service Access &amp; UPI Payment Controls
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Keep UPI payment disabled until you are ready to collect directly from sellers, or enable it anytime with your UPI ID.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="flex items-start gap-3 p-4 rounded-xl border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prepaidEnabled}
                  onChange={(e) => setPrepaidEnabled(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer"
                />
                <span>
                  <span className="block text-sm font-semibold text-slate-900">
                    Require Prepaid Validity
                  </span>
                  <span className="block text-xs text-slate-500 mt-0.5">
                    Sellers without active validity are prompted to recharge and cannot use voice alerts.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-3 p-4 rounded-xl border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={upiPaymentEnabled}
                  onChange={(e) => setUpiPaymentEnabled(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer"
                />
                <span>
                  <span className="block text-sm font-semibold text-slate-900">
                    Enable UPI Recharge for Users
                  </span>
                  <span className="block text-xs text-slate-500 mt-0.5">
                    Shows your live UPI QR &amp; Pay via UPI button on the seller recharge screen.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-3 p-4 rounded-xl border border-emerald-200 bg-emerald-50/40 sm:col-span-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoApproveUtrEnabled}
                  onChange={(e) => setAutoApproveUtrEnabled(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer"
                />
                <span>
                  <span className="block text-sm font-semibold text-slate-900">
                    Auto-Approve Matching UTR from Owner Phone (Instant Activation)
                  </span>
                  <span className="block text-xs text-slate-600 mt-0.5 leading-relaxed">
                    When signed in on your Owner phone with Bank SMS enabled, BiAp Sound automatically verifies each seller&apos;s submitted 12-digit UTR against your received credits from the last 24 hours (exact UTR, full plan amount, one-time use) and approves immediately—whether your bank SMS arrives before or after the seller submits the UTR.
                  </span>
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-5 pt-2">
              <div className="md:col-span-8 space-y-4">
                <div>
                  <label
                    htmlFor="owner-billing-upi"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Owner Collection UPI ID (Payment Method: UPI)
                  </label>
                  <input
                    id="owner-billing-upi"
                    type="text"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={VALIDATION.UPI_ID_MAX}
                    value={billingUpiId}
                    onChange={(e) => setBillingUpiId(e.target.value.toLowerCase())}
                    placeholder="e.g. biapsound@okaxis or 9876543210@ybl"
                    className="w-full px-3.5 py-2.5 font-mono text-sm lowercase text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="owner-payee-name"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Payee Display Name on Recharge QR
                  </label>
                  <input
                    id="owner-payee-name"
                    type="text"
                    required
                    maxLength={VALIDATION.SHOP_NAME_MAX}
                    value={billingPayeeName}
                    onChange={(e) => setBillingPayeeName(e.target.value)}
                    placeholder="BiAp Sound Prepaid"
                    className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="owner-billing-note"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Recharge Instructions / Support Contact
                  </label>
                  <textarea
                    id="owner-billing-note"
                    rows={2}
                    maxLength={VALIDATION.BILLING_NOTE_MAX}
                    value={billingNote}
                    onChange={(e) => setBillingNote(e.target.value)}
                    placeholder="e.g. Pay via UPI and enter your 12-digit UTR, or WhatsApp 9876543210 for instant activation."
                    className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="md:col-span-4 bg-slate-900 text-white rounded-2xl p-4 flex flex-col items-center justify-center text-center">
                <p className="text-xs font-medium text-emerald-400 mb-2">Recharge QR Preview</p>
                {previewQrUrl ? (
                  <div className="bg-white p-2.5 rounded-xl">
                    <img
                      src={previewQrUrl}
                      alt="Owner recharge UPI QR preview"
                      referrerPolicy="no-referrer"
                      className="w-36 h-36 block"
                    />
                  </div>
                ) : (
                  <div className="w-36 h-36 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center p-3 text-xs text-slate-400">
                    Enter a valid UPI ID to preview QR
                  </div>
                )}
                <p className="font-mono text-[11px] text-slate-300 mt-2.5 break-all">
                  {billingUpiId.trim() || 'Not configured yet'}
                </p>
              </div>
            </div>
          </section>

          {/* Prepaid Plan Pricing */}
          <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">Prepaid Plan Pricing</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure validity duration and rupee pricing for both prepaid plans.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <p className="text-xs font-semibold text-slate-800">Plan 1 (Monthly Default)</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="p30-days" className="block text-xs text-slate-600 mb-1">
                      Validity (Days)
                    </label>
                    <input
                      id="p30-days"
                      type="number"
                      min={1}
                      max={365}
                      required
                      value={plan30Days}
                      onChange={(e) => setPlan30Days(e.target.value)}
                      className="w-full px-3 py-2 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="p30-price" className="block text-xs text-slate-600 mb-1">
                      Price (₹)
                    </label>
                    <input
                      id="p30-price"
                      type="number"
                      min={1}
                      max={VALIDATION.PLAN_PRICE_MAX}
                      required
                      value={plan30Price}
                      onChange={(e) => setPlan30Price(e.target.value)}
                      className="w-full px-3 py-2 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <p className="text-xs font-semibold text-slate-800">Plan 2 (Quarterly Default)</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="p90-days" className="block text-xs text-slate-600 mb-1">
                      Validity (Days)
                    </label>
                    <input
                      id="p90-days"
                      type="number"
                      min={1}
                      max={730}
                      required
                      value={plan90Days}
                      onChange={(e) => setPlan90Days(e.target.value)}
                      className="w-full px-3 py-2 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="p90-price" className="block text-xs text-slate-600 mb-1">
                      Price (₹)
                    </label>
                    <input
                      id="p90-price"
                      type="number"
                      min={1}
                      max={VALIDATION.PLAN_PRICE_MAX}
                      required
                      value={plan90Price}
                      onChange={(e) => setPlan90Price(e.target.value)}
                      className="w-full px-3 py-2 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={savingConfig}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer min-h-[44px]"
              >
                <Save className="w-4 h-4 shrink-0" />
                <span>{savingConfig ? 'Saving...' : 'Save Service & UPI Settings'}</span>
              </button>
            </div>
          </section>
        </form>
      )}

      {/* TAB 4: APP VERSION CONTROL & FORCE UPDATE */}
      {activeTab === 'version' && (
        <form onSubmit={handleSaveVersionConfig} className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  App Version Control &amp; Force Update
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Block older installed app versions automatically whenever you publish a new release.
                </p>
              </div>
              <div className="text-xs font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5">
                This device: <strong className="text-slate-900">v{installedVersionName}</strong> (Build {installedVersionCode})
              </div>
            </div>

            {enforceMinVersion && Number(minVersionCode) > installedVersionCode && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Minimum required build (<strong>{minVersionCode}</strong>) is higher than this device&apos;s build ({installedVersionCode}). Sellers on older builds are blocked and prompted to update; your Owner account remains unlocked so you can always manage settings.
                </span>
              </div>
            )}

            <label className="flex items-start gap-3 p-4 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={enforceMinVersion}
                onChange={(e) => setEnforceMinVersion(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer"
              />
              <span>
                <span className="block text-sm font-semibold text-slate-900">
                  Block Older App Versions (Force Update)
                </span>
                <span className="block text-xs text-slate-500 mt-0.5">
                  When enabled, any seller running a build number lower than the minimum required build is locked on the Update Required screen and background voice alerts are paused until they update.
                </span>
              </span>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="min-version-code"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Minimum Required Build Number (versionCode)
                </label>
                <input
                  id="min-version-code"
                  type="number"
                  min={VALIDATION.VERSION_CODE_MIN}
                  max={VALIDATION.VERSION_CODE_MAX}
                  required
                  value={minVersionCode}
                  onChange={(e) => setMinVersionCode(e.target.value)}
                  className="w-full px-3.5 py-2.5 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Example: set to <span className="font-mono">2</span> after releasing Build 2 so Build 1 stops working.
                </p>
              </div>

              <div>
                <label
                  htmlFor="latest-version-name"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Latest Version Label (versionName)
                </label>
                <input
                  id="latest-version-name"
                  type="text"
                  required
                  maxLength={VALIDATION.VERSION_NAME_MAX}
                  value={latestVersionName}
                  onChange={(e) => setLatestVersionName(e.target.value)}
                  placeholder="e.g. 1.0.1 or 1.1.0"
                  className="w-full px-3.5 py-2.5 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Shown to sellers on the Update Required screen.
                </p>
              </div>
            </div>

            <div>
              <label
                htmlFor="update-store-url"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Update Download Link (Google Play Store or HTTPS APK URL)
              </label>
              <input
                id="update-store-url"
                type="url"
                maxLength={VALIDATION.UPDATE_URL_MAX}
                value={updateUrl}
                onChange={(e) => setUpdateUrl(e.target.value)}
                placeholder={DEFAULT_PLAY_STORE_URL}
                className="w-full px-3.5 py-2.5 font-mono text-xs text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
              />
            </div>

            <div>
              <label
                htmlFor="update-prompt-msg"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Message Shown on Update Required Screen
              </label>
              <textarea
                id="update-prompt-msg"
                rows={2}
                maxLength={VALIDATION.UPDATE_MESSAGE_MAX}
                value={updateMessage}
                onChange={(e) => setUpdateMessage(e.target.value)}
                placeholder="A newer version of BiAp Sound is available. Please update to continue receiving UPI voice alerts."
                className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
              />
            </div>

            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs text-slate-600">
              <p className="font-semibold text-slate-900">How to release a mandatory update:</p>
              <ol className="list-decimal pl-4 space-y-1">
                <li>
                  Increment <span className="font-mono text-slate-800">versionCode</span> (e.g. <span className="font-mono">1 → 2</span>) and <span className="font-mono text-slate-800">versionName</span> in <span className="font-mono text-slate-800">app-version.json</span> before running your Android build.
                </li>
                <li>
                  Publish the new AAB/APK on Google Play Store (or your download link).
                </li>
                <li>
                  Update <strong>Minimum Required Build Number</strong> above to <span className="font-mono">2</span> and save—older apps lock immediately.
                </li>
              </ol>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={savingVersion}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer min-h-[44px]"
              >
                <Save className="w-4 h-4 shrink-0" />
                <span>{savingVersion ? 'Saving...' : 'Save Version Policy'}</span>
              </button>
            </div>
          </section>
        </form>
      )}

      {/* ADD / EDIT SELLER MODAL */}
      {sellerModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="seller-modal-title"
        >
          <form
            onSubmit={handleSaveSeller}
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto bg-white border border-slate-200 rounded-2xl shadow-xl p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="seller-modal-title" className="text-base font-bold text-slate-900">
                  {editingSeller ? 'Edit Seller' : 'Add Seller'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editingSeller
                    ? 'Update shop details, UPI ID, SIM/account filters, and subscription status.'
                    : 'Create a seller profile and reserve their UPI ID in BiAp Sound.'}
                </p>
              </div>
              <button
                type="button"
                onClick={closeSellerModal}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!editingSeller && (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
                Manually added sellers appear immediately in your console and reserve their UPI ID. Leave User ID blank to auto-generate one, or paste the seller&apos;s Firebase Auth UID to link directly to their Google login.
              </div>
            )}

            {formError && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-900 flex items-center gap-2"
              >
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {!editingSeller && (
                <div className="sm:col-span-2">
                  <label htmlFor="seller-custom-id" className="block text-xs font-semibold text-slate-700 mb-1">
                    User ID / UID (optional)
                  </label>
                  <input
                    id="seller-custom-id"
                    type="text"
                    maxLength={128}
                    value={formCustomId}
                    onChange={(e) => setFormCustomId(e.target.value)}
                    placeholder="Auto-generated if left blank"
                    className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                  />
                </div>
              )}

              <div className="sm:col-span-2">
                <label htmlFor="seller-shop-name" className="block text-xs font-semibold text-slate-700 mb-1">
                  Shop Name <span className="text-red-600">*</span>
                </label>
                <input
                  id="seller-shop-name"
                  type="text"
                  required
                  maxLength={VALIDATION.SHOP_NAME_MAX}
                  value={formShopName}
                  onChange={(e) => setFormShopName(e.target.value)}
                  placeholder="e.g. Sri Lakshmi Stores"
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label htmlFor="seller-email" className="block text-xs font-semibold text-slate-700 mb-1">
                  Seller Email
                </label>
                <input
                  id="seller-email"
                  type="email"
                  maxLength={VALIDATION.SELLER_EMAIL_MAX}
                  value={formEmail}
                  onChange={(e) => setFormEmail(e.target.value)}
                  placeholder="seller@gmail.com"
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label htmlFor="seller-mobile" className="block text-xs font-semibold text-slate-700 mb-1">
                  Mobile Number
                </label>
                <input
                  id="seller-mobile"
                  type="tel"
                  maxLength={VALIDATION.MOBILE_MAX}
                  value={formMobile}
                  onChange={(e) => setFormMobile(e.target.value)}
                  placeholder="e.g. 9876543210"
                  className="w-full px-3 py-2 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="seller-upi" className="block text-xs font-semibold text-slate-700 mb-1">
                  UPI ID
                </label>
                <input
                  id="seller-upi"
                  type="text"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={VALIDATION.UPI_ID_MAX}
                  value={formUpiId}
                  onChange={(e) => setFormUpiId(e.target.value.toLowerCase())}
                  placeholder="e.g. shopname@okaxis"
                  className="w-full px-3 py-2 font-mono text-sm lowercase text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label htmlFor="seller-language" className="block text-xs font-semibold text-slate-700 mb-1">
                  Announcement Language
                </label>
                <select
                  id="seller-language"
                  value={formLanguage}
                  onChange={(e) => setFormLanguage(e.target.value as VoiceLanguageCode)}
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                >
                  {VOICE_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label} ({lang.nativeLabel})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="seller-sim-slot" className="block text-xs font-semibold text-slate-700 mb-1">
                  SIM Slot Filter
                </label>
                <select
                  id="seller-sim-slot"
                  value={formSimSlot}
                  onChange={(e) => setFormSimSlot(e.target.value as SimSlotFilter)}
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                >
                  <option value="sim1">SIM 1</option>
                  <option value="sim2">SIM 2</option>
                </select>
              </div>

              <div>
                <label htmlFor="seller-account-last4" className="block text-xs font-semibold text-slate-700 mb-1">
                  Bank A/c Last 4 Digits (optional)
                </label>
                <input
                  id="seller-account-last4"
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={formAccountLast4}
                  onChange={(e) => setFormAccountLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="e.g. 4321"
                  className="w-full px-3 py-2 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label htmlFor="seller-sub-status" className="block text-xs font-semibold text-slate-700 mb-1">
                  Subscription Status
                </label>
                <select
                  id="seller-sub-status"
                  value={formSubStatus}
                  onChange={(e) => setFormSubStatus(e.target.value as SubscriptionStatus)}
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive / Expired</option>
                  <option value="suspended">Suspended</option>
                </select>
              </div>

              {formSubStatus === 'active' && (
                <div>
                  <label htmlFor="seller-validity-days" className="block text-xs font-semibold text-slate-700 mb-1">
                    Validity Days (from today)
                  </label>
                  <input
                    id="seller-validity-days"
                    type="number"
                    min={1}
                    max={730}
                    value={formValidityDays}
                    onChange={(e) => setFormValidityDays(e.target.value)}
                    placeholder={
                      editingSeller && hasActiveValidity(editingSeller)
                        ? `Keep (${getRemainingValidityDays(editingSeller.subscriptionValidUntilMs)}d left)`
                        : '30'
                    }
                    className="w-full px-3 py-2 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                  />
                </div>
              )}

              <div className={formSubStatus === 'active' ? '' : 'sm:col-span-2'}>
                <label htmlFor="seller-plan-label" className="block text-xs font-semibold text-slate-700 mb-1">
                  Plan Label (optional)
                </label>
                <input
                  id="seller-plan-label"
                  type="text"
                  maxLength={VALIDATION.PLAN_LABEL_MAX}
                  value={formPlanLabel}
                  onChange={(e) => setFormPlanLabel(e.target.value)}
                  placeholder="e.g. 30 Days Prepaid"
                  className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
              </div>

              <label className="sm:col-span-2 flex items-center gap-2.5 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formRegComplete}
                  onChange={(e) => setFormRegComplete(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600 cursor-pointer"
                />
                <span className="text-xs font-medium text-slate-700">
                  Mark registration as complete (requires valid mobile number)
                </span>
              </label>

              {editingSeller && !isOwnerEmail(editingSeller.sellerEmail) && (
                <label className="sm:col-span-2 flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formAccountDeleted}
                    onChange={(e) => setFormAccountDeleted(e.target.checked)}
                    className="w-4 h-4 accent-red-600 cursor-pointer"
                  />
                  <span className="text-xs font-medium text-red-800">
                    Soft-delete / mark account as <strong>inactive</strong> (uncheck to reactivate)
                  </span>
                </label>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
              <button
                type="button"
                disabled={savingSeller}
                onClick={closeSellerModal}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 cursor-pointer min-h-[40px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSeller}
                className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 cursor-pointer min-h-[40px]"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingSeller ? 'Saving...' : editingSeller ? 'Save Changes' : 'Add Seller'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
