import { useMemo, useState } from 'react';
import {
  Search,
  Download,
  Volume2,
  X,
  RotateCcw,
  Trash2,
  CheckCircle2,
  FileText,
  RefreshCw,
} from 'lucide-react';
import {
  DAY_MS,
  formatMoney,
  formatPaymentDateAndTime,
  getPaymentTimeMs,
  type MerchantProfile,
  type PaymentMethod,
  type PaymentRecord,
} from '../types';

export interface SmsSyncStatus {
  syncing: boolean;
  message: string | null;
  needsPermission?: boolean;
  error?: string | null;
}

interface TransactionsViewProps {
  profile: MerchantProfile;
  payments: PaymentRecord[];
  loadingPayments: boolean;
  readOnly?: boolean;
  isNativeAndroid?: boolean;
  smsSyncStatus?: SmsSyncStatus;
  onSyncTodaySms?: () => Promise<void>;
  onRequestSmsPermission?: () => Promise<void>;
  onReplayPayment: (payment: PaymentRecord) => void;
  onUpdateNote: (paymentId: string, note: string) => Promise<void>;
  onRefundPayment: (paymentId: string) => Promise<void>;
  onDeletePayment: (paymentId: string) => Promise<void>;
  onGoToSoundbox: () => void;
}

type MethodFilter = 'all' | PaymentMethod;
type DateFilter = 'all3' | 'today' | 'yesterday' | 'day2';

interface DayBucket {
  id: Exclude<DateFilter, 'all3'>;
  label: string;
  shortLabel: string;
  startMs: number;
  endMs: number;
  settled: number;
  refunded: number;
  count: number;
}

function formatShortDay(ms: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
  }).format(new Date(ms));
}

function formatCompactMoney(amount: number, currency: MerchantProfile['currency']): string {
  if (amount <= 0) return formatMoney(0, currency);
  if (amount >= 100000) {
    return `${currency === 'INR' ? '₹' : ''}${(amount / 100000).toFixed(1)}L`;
  }
  if (amount >= 10000) {
    return `${currency === 'INR' ? '₹' : ''}${(amount / 1000).toFixed(1)}k`;
  }
  return formatMoney(Math.round(amount * 100) / 100, currency);
}

export function TransactionsView({
  profile,
  payments,
  loadingPayments,
  readOnly = false,
  isNativeAndroid = false,
  smsSyncStatus,
  onSyncTodaySms,
  onRequestSmsPermission,
  onReplayPayment,
  onUpdateNote,
  onRefundPayment,
  onDeletePayment,
  onGoToSoundbox,
}: TransactionsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [methodFilter, setMethodFilter] = useState<MethodFilter>('all');
  const [dateFilter, setDateFilter] = useState<DateFilter>('all3');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [confirmRefund, setConfirmRefund] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [drawerMessage, setDrawerMessage] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const dayRanges = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const yesterdayStart = todayStart - DAY_MS;
    const day2Start = todayStart - 2 * DAY_MS;
    const tomorrowStart = todayStart + DAY_MS;
    return {
      todayStart,
      yesterdayStart,
      day2Start,
      tomorrowStart,
      todayShort: formatShortDay(todayStart),
      yesterdayShort: formatShortDay(yesterdayStart),
      day2Short: formatShortDay(day2Start),
    };
  }, [payments.length]);

  const dashboard = useMemo(() => {
    const buckets: DayBucket[] = [
      {
        id: 'day2',
        label: dayRanges.day2Short,
        shortLabel: dayRanges.day2Short,
        startMs: dayRanges.day2Start,
        endMs: dayRanges.yesterdayStart,
        settled: 0,
        refunded: 0,
        count: 0,
      },
      {
        id: 'yesterday',
        label: 'Yesterday',
        shortLabel: dayRanges.yesterdayShort,
        startMs: dayRanges.yesterdayStart,
        endMs: dayRanges.todayStart,
        settled: 0,
        refunded: 0,
        count: 0,
      },
      {
        id: 'today',
        label: 'Today',
        shortLabel: dayRanges.todayShort,
        startMs: dayRanges.todayStart,
        endMs: dayRanges.tomorrowStart,
        settled: 0,
        refunded: 0,
        count: 0,
      },
    ];

    let totalSettled = 0;
    let totalRefunded = 0;
    let receivedCount = 0;
    let refundedCount = 0;
    let todayRefundedCount = 0;
    let upiSettled = 0;
    let cardSettled = 0;
    const providerTotals = new Map<string, { amount: number; count: number }>();

    for (const p of payments) {
      const ms = getPaymentTimeMs(p);
      const bucket = buckets.find((b) => ms >= b.startMs && ms < b.endMs);
      if (bucket) {
        if (p.status === 'refunded') {
          bucket.refunded += p.amount;
          if (bucket.id === 'today') todayRefundedCount += 1;
        } else {
          bucket.settled += p.amount;
          bucket.count += 1;
        }
      }

      if (p.status === 'refunded') {
        totalRefunded += p.amount;
        refundedCount += 1;
      } else {
        totalSettled += p.amount;
        receivedCount += 1;
        if (p.method === 'card') {
          cardSettled += p.amount;
        } else {
          upiSettled += p.amount;
        }
        const key = (p.provider || (p.method === 'card' ? 'Card' : 'Bank UPI SMS')).trim();
        const prev = providerTotals.get(key) || { amount: 0, count: 0 };
        providerTotals.set(key, { amount: prev.amount + p.amount, count: prev.count + 1 });
      }
    }

    const sortedProviders = Array.from(providerTotals.entries())
      .map(([name, info]) => ({
        name,
        amount: info.amount,
        count: info.count,
        share: totalSettled > 0 ? Math.round((info.amount / totalSettled) * 100) : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

    let providerMix = sortedProviders.slice(0, 4);
    if (sortedProviders.length > 4) {
      const rest = sortedProviders.slice(4);
      const restAmount = rest.reduce((acc, r) => acc + r.amount, 0);
      const restCount = rest.reduce((acc, r) => acc + r.count, 0);
      providerMix = [
        ...providerMix,
        {
          name: 'Other Apps',
          amount: restAmount,
          count: restCount,
          share: totalSettled > 0 ? Math.round((restAmount / totalSettled) * 100) : 0,
        },
      ];
    }

    const maxDayAmount = Math.max(...buckets.map((b) => b.settled), 0);
    const todayBucket = buckets[2];
    const avgTicket = receivedCount > 0 ? totalSettled / receivedCount : 0;

    return {
      buckets,
      maxDayAmount,
      todayBucket,
      todayRefundedCount,
      totalSettled,
      totalRefunded,
      receivedCount,
      refundedCount,
      avgTicket,
      upiSettled,
      cardSettled,
      topProvider: sortedProviders[0] || null,
      providerMix,
    };
  }, [payments, dayRanges]);

  const selectedPayment = useMemo(
    () => payments.find((p) => p.id === selectedId) || null,
    [payments, selectedId]
  );

  const filteredPayments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return payments.filter((p) => {
      if (methodFilter !== 'all' && p.method !== methodFilter) return false;

      if (dateFilter !== 'all3') {
        const ms = getPaymentTimeMs(p);
        if (dateFilter === 'today' && ms < dayRanges.todayStart) return false;
        if (
          dateFilter === 'yesterday' &&
          (ms < dayRanges.yesterdayStart || ms >= dayRanges.todayStart)
        ) {
          return false;
        }
        if (
          dateFilter === 'day2' &&
          (ms < dayRanges.day2Start || ms >= dayRanges.yesterdayStart)
        ) {
          return false;
        }
      }

      if (q) {
        const haystack = [
          p.payerName,
          p.provider,
          p.referenceId,
          p.note,
          p.method,
          p.cardLast4,
          String(p.amount),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [payments, searchQuery, methodFilter, dateFilter, dayRanges]);

  const filteredSummary = useMemo(() => {
    let settled = 0;
    let refunded = 0;
    filteredPayments.forEach((p) => {
      if (p.status === 'refunded') {
        refunded += p.amount;
      } else {
        settled += p.amount;
      }
    });
    return { settled, refunded, count: filteredPayments.length };
  }, [filteredPayments]);

  const openDrawer = (payment: PaymentRecord) => {
    setSelectedId(payment.id);
    setEditingNote(payment.note || '');
    setConfirmRefund(false);
    setConfirmDelete(false);
    setDrawerMessage(null);
    setDrawerError(null);
  };

  const handleSaveNote = async () => {
    if (!selectedPayment) return;
    setSavingNote(true);
    setDrawerMessage(null);
    setDrawerError(null);
    try {
      await onUpdateNote(selectedPayment.id, editingNote);
      setDrawerMessage('Note updated.');
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Unable to update note.');
    } finally {
      setSavingNote(false);
    }
  };

  const handleConfirmRefund = async () => {
    if (!selectedPayment) return;
    setRefunding(true);
    setDrawerMessage(null);
    setDrawerError(null);
    try {
      await onRefundPayment(selectedPayment.id);
      setConfirmRefund(false);
      setDrawerMessage('Marked as refunded.');
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Unable to mark payment as refunded.');
    } finally {
      setRefunding(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!selectedPayment) return;
    setDeleting(true);
    setDrawerError(null);
    try {
      const idToRemove = selectedPayment.id;
      await onDeletePayment(idToRemove);
      setSelectedId(null);
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Unable to delete entry.');
    } finally {
      setDeleting(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Timestamp',
      'Reference ID',
      'Method',
      'Provider',
      'Card Last 4',
      'Customer Name',
      'Amount',
      'Currency',
      'Status',
      'Note',
    ];
    const escapeCell = (val: string | number) => {
      let str = String(val ?? '');
      if (typeof val === 'string' && /^[=+\-@\t\r]/.test(str)) {
        str = `'${str}`;
      }
      if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const rows = filteredPayments.map((p) => [
      new Date(getPaymentTimeMs(p)).toISOString(),
      p.referenceId,
      p.method.toUpperCase(),
      p.provider,
      p.cardLast4,
      p.payerName,
      p.amount,
      p.currency,
      p.status,
      p.note,
    ]);

    const csv = [headers.join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const safeSlug = profile.shopName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'biap-sound';
    link.download = `${safeSlug}-payments-3d.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const showSmsSyncAction = !readOnly && isNativeAndroid && Boolean(onSyncTodaySms);

  return (
    <div className="space-y-6">
      {/* Header Strip & SMS History Sync */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900">
            Payment History Dashboard
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            3-day database retention · Today ({dayRanges.todayShort}), Yesterday ({dayRanges.yesterdayShort}) &amp; {dayRanges.day2Short}
          </p>
        </div>

        {showSmsSyncAction && (
          <div className="flex flex-col sm:items-end gap-1">
            {smsSyncStatus?.needsPermission && onRequestSmsPermission ? (
              <button
                type="button"
                onClick={() => void onRequestSmsPermission().then(() => onSyncTodaySms?.())}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer min-h-[38px]"
              >
                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                <span>Allow SMS &amp; Sync Today</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={smsSyncStatus?.syncing}
                onClick={() => void onSyncTodaySms?.()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer min-h-[38px]"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 shrink-0 ${smsSyncStatus?.syncing ? 'animate-spin' : ''}`}
                />
                <span>{smsSyncStatus?.syncing ? 'Syncing SMS...' : "Sync Today's SMS"}</span>
              </button>
            )}
            {smsSyncStatus?.message && !smsSyncStatus.error && (
              <p className="text-[11px] text-emerald-700">{smsSyncStatus.message}</p>
            )}
            {smsSyncStatus?.error && (
              <p className="text-[11px] text-red-700">{smsSyncStatus.error}</p>
            )}
          </div>
        )}
      </div>

      {/* KPI Strip (Single Unified Flat Surface with Hairline Dividers) */}
      <section
        aria-label="3-day payment summary"
        className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 sm:divide-x divide-slate-100"
      >
        <div className="p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Today&apos;s Collection</p>
          <p className="font-mono tabular-nums text-2xl font-bold text-slate-900 mt-1.5">
            {loadingPayments ? '—' : formatMoney(dashboard.todayBucket.settled, profile.currency)}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {loadingPayments
              ? 'Loading...'
              : `${dashboard.todayBucket.count} ${dashboard.todayBucket.count === 1 ? 'payment' : 'payments'}${
                  dashboard.todayRefundedCount > 0 ? ` · ${dashboard.todayRefundedCount} refunded` : ''
                }`}
          </p>
        </div>

        <div className="p-4 sm:p-5 border-l border-slate-100 sm:border-l-0">
          <p className="text-xs font-medium text-slate-500">3-Day Total</p>
          <p className="font-mono tabular-nums text-2xl font-bold text-emerald-700 mt-1.5">
            {loadingPayments ? '—' : formatMoney(dashboard.totalSettled, profile.currency)}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {loadingPayments
              ? 'Loading...'
              : `${dashboard.receivedCount} received${
                  dashboard.refundedCount > 0 ? ` · ${dashboard.refundedCount} refunded` : ''
                }`}
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Average Payment</p>
          <p className="font-mono tabular-nums text-2xl font-bold text-slate-900 mt-1.5">
            {loadingPayments
              ? '—'
              : formatMoney(Math.round(dashboard.avgTicket * 100) / 100, profile.currency)}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {dashboard.totalRefunded > 0
              ? `Refunded ${formatMoney(dashboard.totalRefunded, profile.currency)}`
              : 'Across last 3 days'}
          </p>
        </div>

        <div className="p-4 sm:p-5 border-l border-slate-100 sm:border-l-0">
          <p className="text-xs font-medium text-slate-500">Top Payment App</p>
          <p className="text-xl font-bold text-slate-900 mt-1.5 truncate">
            {loadingPayments ? '—' : dashboard.topProvider ? dashboard.topProvider.name : 'No data'}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {loadingPayments
              ? 'Loading...'
              : dashboard.topProvider
                ? `${dashboard.topProvider.share}% · ${dashboard.topProvider.count} ${
                    dashboard.topProvider.count === 1 ? 'txn' : 'txns'
                  }`
                : 'Waiting for payments'}
          </p>
        </div>
      </section>

      {/* 3-Day Trend Chart + Provider Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 items-stretch">
        <section
          aria-label="Daily collection for last 3 days"
          className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Daily Collection</h3>
              <p className="text-xs text-slate-500">Tap a day to filter the ledger below</p>
            </div>
            {dateFilter !== 'all3' && (
              <button
                type="button"
                onClick={() => setDateFilter('all3')}
                className="text-xs font-medium text-emerald-700 hover:text-emerald-800 whitespace-nowrap cursor-pointer"
              >
                Show all 3 days
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-4 pt-2 flex-1 items-end">
            {dashboard.buckets.map((bucket) => {
              const active = dateFilter === bucket.id;
              const pct =
                dashboard.maxDayAmount > 0
                  ? Math.max(bucket.settled > 0 ? 10 : 3, Math.round((bucket.settled / dashboard.maxDayAmount) * 100))
                  : 3;

              return (
                <button
                  key={bucket.id}
                  type="button"
                  onClick={() => setDateFilter(active ? 'all3' : bucket.id)}
                  className="flex flex-col items-center gap-2 group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded-lg p-1.5"
                >
                  <span className="font-mono tabular-nums text-xs font-semibold text-slate-900 whitespace-nowrap">
                    {formatCompactMoney(bucket.settled, profile.currency)}
                  </span>
                  <div className="w-full max-w-[96px] h-28 bg-slate-100 rounded-lg flex items-end overflow-hidden p-1">
                    <div
                      style={{ height: `${pct}%` }}
                      className={`w-full rounded-md transition-all duration-200 ${
                        bucket.settled <= 0
                          ? 'bg-slate-200'
                          : active
                            ? 'bg-slate-900'
                            : 'bg-emerald-600 group-hover:bg-emerald-700'
                      }`}
                    />
                  </div>
                  <div className="text-center">
                    <p
                      className={`text-xs font-semibold ${
                        active ? 'text-slate-900' : 'text-slate-700'
                      }`}
                    >
                      {bucket.label}
                    </p>
                    <p className="text-[11px] text-slate-500 tabular-nums">
                      {bucket.count} {bucket.count === 1 ? 'txn' : 'txns'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section
          aria-label="Collection by payment app"
          className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 flex flex-col"
        >
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-slate-900">App &amp; Method Mix</h3>
            <p className="text-xs text-slate-500">Share of received value (3 days)</p>
          </div>

          {dashboard.providerMix.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-6 text-center">
              <p className="text-xs text-slate-400">
                App breakdown appears after your first received payment.
              </p>
            </div>
          ) : (
            <div className="space-y-3.5 flex-1">
              {dashboard.providerMix.map((entry) => (
                <div key={entry.name} className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-800 truncate">{entry.name}</span>
                    <span className="font-mono tabular-nums text-slate-600 whitespace-nowrap shrink-0">
                      {formatMoney(entry.amount, profile.currency)} · {entry.share}%
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      style={{ width: `${Math.max(4, entry.share)}%` }}
                      className="h-full bg-emerald-600 rounded-full transition-all duration-200"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {dashboard.cardSettled > 0 && (
            <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
              <span>UPI: {formatMoney(dashboard.upiSettled, profile.currency)}</span>
              <span>Card: {formatMoney(dashboard.cardSettled, profile.currency)}</span>
            </div>
          )}
        </section>
      </div>

      {/* Toolbar: Search + Method Filter + 3-Day Date Filter + CSV Export */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search customer, UTR/RRN, note, or amount..."
              className="w-full pl-9 pr-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-emerald-600"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['all', 'upi', 'card'] as MethodFilter[]).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setMethodFilter(tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    methodFilter === tab
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab === 'all' ? 'All Methods' : tab === 'upi' ? 'UPI' : 'Card'}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {(
                [
                  { id: 'all3', label: 'All 3 Days' },
                  { id: 'today', label: 'Today' },
                  { id: 'yesterday', label: 'Yesterday' },
                  { id: 'day2', label: dayRanges.day2Short },
                ] as { id: DateFilter; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDateFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    dateFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredPayments.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Download CSV</span>
            </button>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-4 text-xs text-slate-600">
          <span>
            Showing <strong className="font-mono tabular-nums text-slate-900">{filteredSummary.count}</strong>{' '}
            {filteredSummary.count === 1 ? 'record' : 'records'}
          </span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span>
            Net Settled:{' '}
            <strong className="font-mono tabular-nums text-emerald-700">
              {formatMoney(filteredSummary.settled, profile.currency)}
            </strong>
          </span>
          {filteredSummary.refunded > 0 && (
            <>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span>
                Refunded:{' '}
                <strong className="font-mono tabular-nums text-amber-700">
                  {formatMoney(filteredSummary.refunded, profile.currency)}
                </strong>
              </span>
            </>
          )}
        </div>
      </section>

      {/* Ledger Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loadingPayments ? (
          <div className="divide-y divide-slate-100">
            {[1, 2, 3, 4, 5].map((r) => (
              <div key={r} className="px-6 py-4 flex items-center justify-between gap-4 animate-pulse">
                <div className="h-4 bg-slate-100 rounded w-36" />
                <div className="h-4 bg-slate-100 rounded w-48" />
                <div className="h-4 bg-slate-100 rounded w-24" />
              </div>
            ))}
          </div>
        ) : filteredPayments.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-semibold text-slate-900 mb-1">
              {payments.length === 0 ? 'No transactions in the last 3 days' : 'No matching transactions'}
            </p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto mb-5">
              {payments.length === 0
                ? 'Incoming UPI and bank SMS credit alerts appear here automatically. Older records beyond 3 days are cleared automatically.'
                : 'Try clearing your search query or switching the date and method filters.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {payments.length === 0 ? (
                <>
                  <button
                    type="button"
                    onClick={onGoToSoundbox}
                    className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    Open Live Soundbox
                  </button>
                  {showSmsSyncAction && (
                    <button
                      type="button"
                      disabled={smsSyncStatus?.syncing}
                      onClick={() => void onSyncTodaySms?.()}
                      className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {smsSyncStatus?.syncing ? 'Syncing...' : "Sync Today's SMS"}
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setMethodFilter('all');
                    setDateFilter('all3');
                  }}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer"
                >
                  Reset Filters
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-6 pr-3">Date &amp; Time</th>
                  <th className="py-3 px-3">Method &amp; Provider</th>
                  <th className="py-3 px-3">Customer</th>
                  <th className="py-3 px-3">Reference</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Amount</th>
                  <th className="py-3 pl-3 pr-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredPayments.map((payment) => (
                  <tr
                    key={payment.id}
                    onClick={() => openDrawer(payment)}
                    className={`hover:bg-slate-50 transition-colors cursor-pointer ${
                      selectedId === payment.id ? 'bg-slate-50' : ''
                    }`}
                  >
                    <td className="py-3 pl-6 pr-3 font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
                      {formatPaymentDateAndTime(payment)}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className="font-medium text-slate-900">
                        {payment.method === 'upi' ? 'UPI' : 'Card'}
                      </span>
                      <span className="text-slate-400 mx-1.5" aria-hidden="true">·</span>
                      <span className="text-slate-600">{payment.provider}</span>
                      {payment.cardLast4 && (
                        <span className="text-xs font-mono tabular-nums text-slate-400 ml-1.5">
                          ••••{payment.cardLast4}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 max-w-[180px] truncate text-slate-800">
                      {payment.payerName || 'Walk-in Customer'}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-xs text-slate-500 whitespace-nowrap">
                      {payment.referenceId}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-xs">
                      {payment.status === 'refunded' ? (
                        <span className="text-amber-700 font-medium">Refunded</span>
                      ) : (
                        <span className="text-emerald-700 font-medium">Received</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap text-slate-900">
                      <span className={payment.status === 'refunded' ? 'line-through text-slate-400' : ''}>
                        {formatMoney(payment.amount, payment.currency)}
                      </span>
                    </td>
                    <td
                      className="py-3 pl-3 pr-6 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onReplayPayment(payment)}
                          title="Replay voice alert"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-emerald-700 hover:bg-emerald-50 rounded-md transition-colors cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Speak</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openDrawer(payment)}
                          title="View receipt details"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5 shrink-0" />
                          <span>Receipt</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Receipt & Action Slide-Over Drawer */}
      {selectedPayment && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/35 flex justify-end"
          onClick={() => setSelectedId(null)}
        >
          <aside
            aria-label="Payment receipt details"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col justify-between overflow-y-auto"
          >
            <div className="p-6 space-y-6">
              <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <p className="text-xs text-slate-500">Payment Receipt</p>
                  <p className="font-mono tabular-nums text-3xl font-bold text-slate-900 mt-1">
                    {formatMoney(selectedPayment.amount, selectedPayment.currency)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  aria-label="Close receipt"
                  className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <dl className="divide-y divide-slate-100 text-sm">
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Status</dt>
                  <dd className="font-medium text-slate-900">
                    {selectedPayment.status === 'refunded' ? (
                      <span className="text-amber-700">Refunded (Final)</span>
                    ) : (
                      <span className="text-emerald-700">Received</span>
                    )}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Method</dt>
                  <dd className="font-medium text-slate-900">
                    {selectedPayment.method === 'upi' ? 'UPI' : 'Card'} · {selectedPayment.provider}
                  </dd>
                </div>
                {selectedPayment.cardLast4 && (
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-500">Card Ending</dt>
                    <dd className="font-mono tabular-nums text-slate-900">•••• {selectedPayment.cardLast4}</dd>
                  </div>
                )}
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Customer</dt>
                  <dd className="text-slate-900">{selectedPayment.payerName || 'Walk-in Customer'}</dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Reference ID</dt>
                  <dd className="font-mono tabular-nums text-xs text-slate-900">{selectedPayment.referenceId}</dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Timestamp</dt>
                  <dd className="font-mono tabular-nums text-xs text-slate-900">
                    {formatPaymentDateAndTime(selectedPayment)}
                  </dd>
                </div>
              </dl>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onReplayPayment(selectedPayment)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer min-h-[44px]"
                >
                  <Volume2 className="w-4 h-4" />
                  <span>Replay Voice Announcement</span>
                </button>
              </div>

              <div className="pt-4 border-t border-slate-200 space-y-2.5">
                <label htmlFor="receipt-note" className="block text-xs font-medium text-slate-700">
                  Order / Bill Note
                </label>
                {readOnly ? (
                  <p className="px-3 py-2 text-sm text-slate-700 bg-slate-50 border border-slate-200 rounded-lg">
                    {selectedPayment.note || 'No note added.'}
                  </p>
                ) : (
                  <>
                    <textarea
                      id="receipt-note"
                      rows={2}
                      maxLength={140}
                      disabled={selectedPayment.status === 'refunded'}
                      value={editingNote}
                      onChange={(e) => setEditingNote(e.target.value)}
                      placeholder="Add invoice number or item details..."
                      className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 disabled:bg-slate-50 disabled:text-slate-500"
                    />
                    {selectedPayment.status === 'received' && (
                      <button
                        type="button"
                        disabled={savingNote || editingNote.trim() === (selectedPayment.note || '').trim()}
                        onClick={() => void handleSaveNote()}
                        className="px-3.5 py-2 text-xs font-semibold text-slate-900 bg-slate-100 rounded-lg hover:bg-slate-200 disabled:opacity-40 transition-colors cursor-pointer"
                      >
                        {savingNote ? 'Saving...' : 'Save Note'}
                      </button>
                    )}
                  </>
                )}
              </div>

              {drawerMessage && (
                <p className="text-xs text-emerald-700 flex items-center gap-1.5" role="status">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{drawerMessage}</span>
                </p>
              )}

              {drawerError && (
                <p className="text-xs text-red-700 leading-relaxed" role="alert">
                  {drawerError}
                </p>
              )}
            </div>

            {readOnly ? (
              <div className="p-5 border-t border-slate-200 bg-slate-50">
                <p className="text-xs text-slate-500 leading-relaxed">
                  Counter Phone (Read-Only) · Only the shop owner&apos;s phone can edit notes, refund, or delete transactions.
                </p>
              </div>
            ) : (
              <div className="p-6 border-t border-slate-200 bg-slate-50 space-y-3">
                {selectedPayment.status === 'received' && (
                  !confirmRefund ? (
                    <button
                      type="button"
                      onClick={() => setConfirmRefund(true)}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-amber-800 bg-white border border-amber-300 rounded-lg hover:bg-amber-50 transition-colors cursor-pointer min-h-[40px]"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Mark Payment as Refunded</span>
                    </button>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs text-amber-900">
                        Refunding locks this transaction permanently. Continue?
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={refunding}
                          onClick={() => void handleConfirmRefund()}
                          className="flex-1 px-3 py-2 text-xs font-semibold text-white bg-amber-700 rounded-lg hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
                        >
                          {refunding ? 'Updating...' : 'Confirm Refund'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRefund(false)}
                          className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )
                )}

                {!confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-slate-600 hover:text-red-700 rounded-lg transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Entry</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleConfirmDelete()}
                      className="flex-1 px-3 py-2 text-xs font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                    >
                      {deleting ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
