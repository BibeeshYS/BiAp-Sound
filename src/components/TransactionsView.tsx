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
} from 'lucide-react';
import {
  formatDateAndTime,
  formatMoney,
  type MerchantProfile,
  type PaymentMethod,
  type PaymentRecord,
} from '../types';

interface TransactionsViewProps {
  profile: MerchantProfile;
  payments: PaymentRecord[];
  loadingPayments: boolean;
  readOnly?: boolean;
  onReplayPayment: (payment: PaymentRecord) => void;
  onUpdateNote: (paymentId: string, note: string) => Promise<void>;
  onRefundPayment: (paymentId: string) => Promise<void>;
  onDeletePayment: (paymentId: string) => Promise<void>;
  onGoToSoundbox: () => void;
}

type MethodFilter = 'all' | PaymentMethod;
type DateFilter = 'today' | '7d' | 'all';

export function TransactionsView({
  profile,
  payments,
  loadingPayments,
  readOnly = false,
  onReplayPayment,
  onUpdateNote,
  onRefundPayment,
  onDeletePayment,
  onGoToSoundbox,
}: TransactionsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [methodFilter, setMethodFilter] = useState<MethodFilter>('all');
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [confirmRefund, setConfirmRefund] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [drawerMessage, setDrawerMessage] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const selectedPayment = useMemo(
    () => payments.find((p) => p.id === selectedId) || null,
    [payments, selectedId]
  );

  const filteredPayments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const sevenDaysAgo = todayStart - 6 * 24 * 60 * 60 * 1000;

    return payments.filter((p) => {
      if (methodFilter !== 'all' && p.method !== methodFilter) return false;

      if (dateFilter !== 'all') {
        const ms = p.createdAt ? p.createdAt.toMillis() : Date.now();
        if (dateFilter === 'today' && ms < todayStart) return false;
        if (dateFilter === '7d' && ms < sevenDaysAgo) return false;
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
  }, [payments, searchQuery, methodFilter, dateFilter]);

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
      p.createdAt ? p.createdAt.toDate().toISOString() : new Date().toISOString(),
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
    link.download = `${safeSlug}-payments.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Toolbar: Search + Method Filter + Date Range + CSV Export */}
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

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'today', label: 'Today' },
                  { id: '7d', label: '7 Days' },
                  { id: 'all', label: 'All Time' },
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
              {payments.length === 0 ? 'No transactions in your ledger yet' : 'No matching transactions'}
            </p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto mb-5">
              {payments.length === 0
                ? 'Payments received on your live soundbox will automatically appear here with searchable UTR and RRN references.'
                : 'Try clearing your search query or switching the date and method filters.'}
            </p>
            {payments.length === 0 ? (
              <button
                type="button"
                onClick={onGoToSoundbox}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Open Live Soundbox
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setMethodFilter('all');
                  setDateFilter('all');
                }}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer"
              >
                Reset Filters
              </button>
            )}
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
                      {formatDateAndTime(payment.createdAt)}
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
                    {formatDateAndTime(selectedPayment.createdAt)}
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
