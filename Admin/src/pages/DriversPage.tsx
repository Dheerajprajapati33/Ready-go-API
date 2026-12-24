import React, { useEffect, useState } from 'react';
import {
  Search,
  Filter,
  CheckCircle2,
  XCircle,
  Eye,
  FileText,
  AlertCircle,
  Phone,
  Mail,
  ShieldAlert,
  ExternalLink,
  Image as ImageIcon,
  ZoomIn,
  IndianRupee,
  Calendar,
  MapPin,
  Wallet,
  TrendingUp,
  History,
} from 'lucide-react';
import {
  getDriverApplications,
  reviewDriverApplication,
  verifyDriverDocument,
  getDriverDocuments,
  getDriverHistory,
} from '../api/adminApi';
import { StatusBadge } from '../components/ui/StatusBadge';

export const DriversPage: React.FC = () => {
  const [drivers, setDrivers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [cityFilter, setCityFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedDriver, setSelectedDriver] = useState<any | null>(null);
  const [selectedDriverDocs, setSelectedDriverDocs] = useState<any[]>([]);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ url: string; title: string } | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');

  const getCurrentMonth = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  };

  const [historyDriver, setHistoryDriver] = useState<any | null>(null);
  const [historyMonth, setHistoryMonth] = useState<string>(getCurrentMonth);
  const [historyData, setHistoryData] = useState<any | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadDriverHistory = async (driver: any, month: string) => {
    const driverId = driver.driverId || driver.userId || driver.id || driver._id;
    if (!driverId) return;
    setHistoryLoading(true);
    try {
      const res: any = await getDriverHistory(driverId, { month });
      setHistoryData(res?.data || null);
    } catch (err) {
      console.error('Error fetching driver history:', err);
      setHistoryData(null);
    } finally {
      setHistoryLoading(false);
    }
  };

  const openDriverHistory = (driver: any) => {
    const month = getCurrentMonth();
    setHistoryDriver(driver);
    setHistoryMonth(month);
    loadDriverHistory(driver, month);
  };

  const formatRupees = (paise?: number) => {
    const value = (Number(paise || 0) / 100).toFixed(2);
    return `₹${value.endsWith('.00') ? value.slice(0, -3) : value}`;
  };

  const loadDrivers = async () => {
    try {
      setLoading(true);
      const res: any = await getDriverApplications({
        status: statusFilter,
        city: cityFilter,
        limit: 50,
      });
      const items = Array.isArray(res?.data) ? res.data : res?.data?.items || [];
      setDrivers(items);
    } catch (err) {
      console.error('Error fetching drivers:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleInspect = async (driver: any) => {
    setSelectedDriver(driver);
    setSelectedDriverDocs(driver.documents || []);
    setInspectLoading(true);
    try {
      const driverUserId = driver.driverId || driver.userId;
      const res: any = await getDriverDocuments({ driverId: driverUserId });
      const docs = Array.isArray(res?.data) ? res.data : res?.data?.items || [];
      if (docs && docs.length > 0) {
        setSelectedDriverDocs(docs);
      }
    } catch (err) {
      console.warn('Could not fetch fresh documents, using cached:', err);
    } finally {
      setInspectLoading(false);
    }
  };

  useEffect(() => {
    loadDrivers();
  }, [statusFilter, cityFilter]);

  const handleReview = async (decision: 'APPROVED' | 'REJECTED' | 'ACTION_REQUIRED') => {
    if (!selectedDriver) return;
    try {
      setActionLoading(true);
      const id = selectedDriver.id || selectedDriver._id || selectedDriver.applicationId;
      await reviewDriverApplication(id, {
        decision: decision === 'ACTION_REQUIRED' ? 'ACTION_REQUIRED' : decision,
        remarks: rejectionReason || `Application marked as ${decision}`,
      });
      setSelectedDriver(null);
      setRejectionReason('');
      await loadDrivers();
    } catch (err) {
      console.error('Failed to review application:', err);
    } finally {
      setActionLoading(false);
    }
  };

  const filteredDrivers = drivers.filter((d) => {
    const q = searchTerm.toLowerCase();
    const name = (d.driverName || '').toLowerCase();
    const phone = (d.phone || '').toLowerCase();
    const city = (d.city || '').toLowerCase();
    return name.includes(q) || phone.includes(q) || city.includes(q);
  });

  return (
    <div className="space-y-6">
      {/* Title & Info */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Driver KYC & Onboarding</h1>
          <p className="text-sm text-slate-500">
            Review submitted licenses, vehicle registrations, and verify driver partner profiles
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-4">
        {/* Search */}
        <div className="relative flex-1 min-w-[260px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search driver by name, phone, or city..."
            className="w-full pl-10 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 text-slate-800"
          />
        </div>

        {/* Status Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto py-1">
          {['ALL', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'].map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                statusFilter === st
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {st.replace(/_/g, ' ')}
            </button>
          ))}
        </div>
      </div>

      {/* Drivers Applications Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-600">
            <thead className="bg-slate-50 text-slate-700 text-xs uppercase font-bold tracking-wider border-b border-slate-200">
              <tr>
                <th className="px-6 py-4">Driver Partner</th>
                <th className="px-6 py-4">City</th>
                <th className="px-6 py-4">Vehicle Category</th>
                <th className="px-6 py-4">Plate / Vehicle</th>
                <th className="px-6 py-4">KYC Status</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-slate-400">
                    Loading driver applications...
                  </td>
                </tr>
              ) : filteredDrivers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-slate-400">
                    No driver applications match the selected criteria.
                  </td>
                </tr>
              ) : (
                filteredDrivers.map((driver) => {
                  const id = driver.id || driver._id || driver.applicationId;
                  return (
                    <tr key={id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-800 font-bold flex items-center justify-center text-sm shrink-0">
                            {driver.driverName?.[0] || 'D'}
                          </div>
                          <div>
                            <button
                              type="button"
                              onClick={() => openDriverHistory(driver)}
                              title="Click to view monthly income & full trip history"
                              className="font-bold text-slate-900 hover:text-emerald-700 hover:underline text-left flex items-center gap-1.5 cursor-pointer"
                            >
                              <span>{driver.driverName || 'Driver Partner'}</span>
                              <History className="w-3.5 h-3.5 text-slate-400" />
                            </button>
                            <div className="text-xs text-slate-400 flex items-center gap-1">
                              <Phone className="w-3 h-3 inline" /> {driver.phone || '+91 9811223344'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 font-medium text-slate-700">{driver.city || 'Delhi NCR'}</td>
                      <td className="px-6 py-4">
                        <span className="capitalize px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 font-semibold text-xs">
                          {driver.vehicleCategory || driver.vehicle?.category || 'Moto'}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <div className="text-slate-900 font-semibold text-xs">
                          {driver.vehicle?.plateNumber || driver.vehicle?.registrationNumber || 'DL 01 AB 1234'}
                        </div>
                        <div className="text-xs text-slate-400">{driver.vehicle?.model || 'Hero Splendor'}</div>
                      </td>
                      <td className="px-6 py-4">
                        <StatusBadge status={driver.applicationStatus || driver.status || 'PENDING'} />
                      </td>
                      <td className="px-6 py-4 text-right">
                        <button
                          onClick={() => handleInspect(driver)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors shadow-xs"
                        >
                          <Eye className="w-3.5 h-3.5" /> Inspect KYC
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Driver KYC Inspection Modal */}
      {selectedDriver && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-2xl rounded-2xl shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  KYC Verification: {selectedDriver.driverName || 'Driver Partner'}
                </h3>
                <p className="text-xs text-slate-500">
                  Review submitted documents and verify against platform safety standards
                </p>
              </div>
              <button
                onClick={() => setSelectedDriver(null)}
                className="w-8 h-8 rounded-full bg-white border border-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-6 overflow-y-auto space-y-6">
              {/* Driver Details Card */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-400 block font-medium">Phone</span>
                  <span className="font-bold text-slate-800">{selectedDriver.phone || '+91 9811223344'}</span>
                </div>
                <div>
                  <span className="text-slate-400 block font-medium">City</span>
                  <span className="font-bold text-slate-800">{selectedDriver.city || 'Delhi NCR'}</span>
                </div>
                <div>
                  <span className="text-slate-400 block font-medium">Vehicle Category</span>
                  <span className="font-bold text-slate-800 uppercase">{selectedDriver.vehicleCategory || 'MOTO'}</span>
                </div>
                <div>
                  <span className="text-slate-400 block font-medium">Vehicle Model</span>
                  <span className="font-bold text-slate-800">{selectedDriver.vehicle?.model || 'Hero Splendor'}</span>
                </div>
                <div>
                  <span className="text-slate-400 block font-medium">Plate Number</span>
                  <span className="font-bold text-slate-800">{selectedDriver.vehicle?.plateNumber || 'DL 01 AB 1234'}</span>
                </div>
                <div>
                  <span className="text-slate-400 block font-medium">Application ID</span>
                  <span className="font-bold text-slate-800 truncate block">{selectedDriver.id || selectedDriver._id}</span>
                </div>
              </div>

              {/* Uploaded Documents Preview */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <FileText className="w-4 h-4 text-emerald-600" /> Uploaded Proofs & Credentials
                  </h4>
                  <span className="text-xs font-semibold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full">
                    {selectedDriverDocs.length} Document{selectedDriverDocs.length === 1 ? '' : 's'}
                  </span>
                </div>

                {inspectLoading ? (
                  <div className="p-8 text-center bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-400">
                    Loading submitted documents...
                  </div>
                ) : selectedDriverDocs.length === 0 ? (
                  <div className="p-6 text-center bg-slate-50 rounded-xl border border-dashed border-slate-300">
                    <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
                    <p className="text-sm font-semibold text-slate-700">No Documents Uploaded Yet</p>
                    <p className="text-xs text-slate-400 mt-1">
                      The driver partner has not submitted license or registration photos yet.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {selectedDriverDocs.map((doc: any, idx: number) => {
                      const imageUrl = doc.documentUrl || doc.fileUrl;
                      const typeLabel = (doc.documentType || 'DOCUMENT').replace(/_/g, ' ');
                      const isVerified = doc.status === 'VERIFIED';
                      const isRejected = doc.status === 'REJECTED';

                      return (
                        <div
                          key={doc.id || doc._id || idx}
                          className="border border-slate-200 rounded-xl p-3 bg-white space-y-2 shadow-xs"
                        >
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-slate-800 capitalize">
                              {typeLabel} {doc.side ? `(${doc.side})` : ''}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-md font-semibold text-[11px] ${
                                isVerified
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : isRejected
                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                              }`}
                            >
                              {doc.status || 'PENDING'}
                            </span>
                          </div>

                          {/* Image Box */}
                          {imageUrl ? (
                            <div className="relative group rounded-lg overflow-hidden border border-slate-200 bg-slate-900 h-44 flex items-center justify-center">
                              <img
                                src={imageUrl}
                                alt={typeLabel}
                                className="w-full h-full object-contain cursor-pointer transition-transform group-hover:scale-105"
                                onClick={() => setPreviewImage({ url: imageUrl, title: typeLabel })}
                                onError={(e) => {
                                  const target = e.currentTarget;
                                  target.style.display = 'none';
                                  const fallback = target.parentElement?.querySelector('.fallback-preview');
                                  if (fallback) (fallback as HTMLElement).style.display = 'flex';
                                }}
                              />
                              <div
                                style={{ display: 'none' }}
                                className="fallback-preview w-full h-full items-center justify-center text-slate-400 text-xs flex-col gap-1 p-4 bg-slate-100"
                              >
                                <ImageIcon className="w-6 h-6 text-slate-400" />
                                <span>Preview Unavailable</span>
                                <span className="text-[10px] text-slate-400 truncate max-w-[200px]">{imageUrl}</span>
                              </div>
                              <div className="absolute bottom-2 right-2 flex items-center gap-1.5 opacity-90 group-hover:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  onClick={() => setPreviewImage({ url: imageUrl, title: typeLabel })}
                                  className="bg-slate-900/80 hover:bg-slate-900 text-white text-[11px] px-2 py-1 rounded-md font-medium flex items-center gap-1 shadow-md backdrop-blur-xs"
                                >
                                  <ZoomIn className="w-3 h-3" /> Zoom
                                </button>
                                <a
                                  href={imageUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="bg-slate-900/80 hover:bg-slate-900 text-white text-[11px] px-2 py-1 rounded-md font-medium flex items-center gap-1 shadow-md backdrop-blur-xs"
                                >
                                  <ExternalLink className="w-3 h-3" /> Full
                                </a>
                              </div>
                            </div>
                          ) : (
                            <div className="h-44 bg-slate-100 rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-slate-400 text-xs">
                              No image uploaded
                            </div>
                          )}

                          {/* Document Metadata Details */}
                          <div className="text-[11px] text-slate-500 pt-1 border-t border-slate-100 flex items-center justify-between">
                            <span>
                              {doc.documentNumber || doc.maskedNumber || 'Ref: ' + (doc._id || doc.id || 'N/A').slice(-6)}
                            </span>
                            {doc.expiryDate && <span>Expires: {doc.expiryDate}</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Review Remarks / Reason */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Admin Verification Notes / Rejection Reason (Optional)
                </label>
                <textarea
                  rows={2}
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="Enter notes or explanation if rejecting/requesting re-upload..."
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>
            </div>

            {/* Modal Actions */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-3">
              <button
                onClick={() => setSelectedDriver(null)}
                className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                onClick={() => handleReview('REJECTED')}
                disabled={actionLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-semibold transition-colors"
              >
                <XCircle className="w-4 h-4" /> Reject Application
              </button>
              <button
                onClick={() => handleReview('APPROVED')}
                disabled={actionLoading}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition-colors shadow-xs"
              >
                <CheckCircle2 className="w-4 h-4" /> Approve & Activate Driver
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Driver Monthly Income & Trip History Modal */}
      {historyDriver && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setHistoryDriver(null)}
        >
          <div
            className="bg-white w-full max-w-4xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 bg-slate-50">
              <div>
                <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <TrendingUp className="w-5 h-5 text-emerald-600" />
                  {historyData?.driver?.fullName || historyDriver.driverName || 'Driver Partner'} — Monthly Income & History
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {historyData?.driver?.phone || historyDriver.phone} •{' '}
                  <span className="capitalize">{historyData?.driver?.vehicleCategory || historyDriver.vehicleCategory || 'moto'}</span> •{' '}
                  {historyData?.driver?.city || historyDriver.city || 'Delhi NCR'}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-1.5">
                  <Calendar className="w-4 h-4 text-slate-500" />
                  <input
                    type="month"
                    value={historyMonth}
                    onChange={(e) => {
                      const nextMonth = e.target.value;
                      setHistoryMonth(nextMonth);
                      loadDriverHistory(historyDriver, nextMonth);
                    }}
                    className="text-xs font-semibold text-slate-800 bg-transparent focus:outline-none"
                  />
                </div>
                <button
                  onClick={() => setHistoryDriver(null)}
                  className="w-8 h-8 rounded-full bg-white border border-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="p-6 overflow-y-auto space-y-6">
              {historyLoading ? (
                <div className="py-12 text-center text-sm text-slate-400">
                  Loading monthly income and trip history...
                </div>
              ) : !historyData ? (
                <div className="py-12 text-center text-sm text-rose-500">
                  Could not load history for this driver.
                </div>
              ) : (
                <>
                  {/* Summary Cards */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200">
                      <div className="text-xs font-semibold text-emerald-700 flex items-center gap-1">
                        <IndianRupee className="w-3.5 h-3.5" /> Total Monthly Income
                      </div>
                      <div className="text-2xl font-bold text-emerald-900 mt-1">
                        {formatRupees(historyData.summary?.totalIncomePaise)}
                      </div>
                      <div className="text-[11px] text-emerald-700 mt-1">
                        {historyData.summary?.completedTrips || 0} completed rides
                      </div>
                    </div>

                    <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-xs font-semibold text-slate-600">Ride Earnings</div>
                      <div className="text-xl font-bold text-slate-900 mt-1">
                        {formatRupees(historyData.summary?.rideIncomePaise)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        Cash: {formatRupees(historyData.summary?.cashIncomePaise)} • Online: {formatRupees(historyData.summary?.onlineIncomePaise)}
                      </div>
                    </div>

                    <div className="p-4 rounded-xl bg-amber-50 border border-amber-200">
                      <div className="text-xs font-semibold text-amber-700">Bonus & Incentives</div>
                      <div className="text-xl font-bold text-amber-900 mt-1">
                        {formatRupees(historyData.summary?.bonusIncomePaise)}
                      </div>
                      <div className="text-[11px] text-amber-700 mt-1">
                        Surge, referral & incentives
                      </div>
                    </div>

                    <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-xs font-semibold text-slate-600 flex items-center gap-1">
                        <Wallet className="w-3.5 h-3.5" /> Current Wallet
                      </div>
                      <div className="text-xl font-bold text-slate-900 mt-1">
                        {formatRupees(historyData.driver?.availableWalletBalancePaise)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        Cancelled this month: {historyData.summary?.cancelledTrips || 0}
                      </div>
                    </div>
                  </div>

                  {/* Income Sources Breakdown */}
                  {(historyData.summary?.byVehicleCategory?.length > 0 || historyData.summary?.byWalletCategory?.length > 0) && (
                    <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                      <div className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                        Income Sources ({historyMonth})
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {historyData.summary?.byVehicleCategory?.map((cat: any) => (
                          <span
                            key={cat.categoryId}
                            className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-semibold text-slate-800 capitalize"
                          >
                            {cat.categoryId}: {formatRupees(cat.incomePaise)} ({cat.ridesCount} rides)
                          </span>
                        ))}
                        {historyData.summary?.byWalletCategory?.map((w: any) => (
                          <span
                            key={w.category}
                            className="px-3 py-1.5 rounded-lg bg-amber-100/70 border border-amber-200 text-xs font-semibold text-amber-900"
                          >
                            {w.category.replace(/_/g, ' ')}: {formatRupees(w.amountPaise)} ({w.count}x)
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Trip-by-Trip History */}
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 mb-3">
                      Rides & Earnings History ({historyData.rides?.length || 0})
                    </h4>
                    {!historyData.rides || historyData.rides.length === 0 ? (
                      <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center text-xs text-slate-500">
                        No rides found for {historyMonth}.
                      </div>
                    ) : (
                      <div className="overflow-x-auto rounded-xl border border-slate-200">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase">
                            <tr>
                              <th className="px-4 py-3">Date & Time</th>
                              <th className="px-4 py-3">Rider</th>
                              <th className="px-4 py-3">Pickup → Dropoff</th>
                              <th className="px-4 py-3">Payment</th>
                              <th className="px-4 py-3">Status</th>
                              <th className="px-4 py-3 text-right">Fare</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {historyData.rides.map((r: any) => (
                              <tr key={r.id} className="hover:bg-slate-50/70">
                                <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                                  {new Date(r.createdAt).toLocaleString()}
                                </td>
                                <td className="px-4 py-3">
                                  <div className="font-semibold text-slate-900">{r.riderName || 'Rider'}</div>
                                  {r.riderPhone && <div className="text-[11px] text-slate-400">{r.riderPhone}</div>}
                                </td>
                                <td className="px-4 py-3 text-slate-700 max-w-xs">
                                  <div className="flex items-start gap-1">
                                    <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                                    <span className="truncate">
                                      {r.pickup?.address || 'Pickup'} → {r.dropoff?.address || 'Dropoff'}
                                    </span>
                                  </div>
                                </td>
                                <td className="px-4 py-3 uppercase font-semibold text-slate-600">
                                  {r.paymentMethodId || 'cash'}
                                </td>
                                <td className="px-4 py-3">
                                  <StatusBadge status={r.status} />
                                </td>
                                <td className="px-4 py-3 text-right font-bold text-slate-900">
                                  {formatRupees(r.farePaise)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Wallet Transactions */}
                  {historyData.walletTransactions?.length > 0 && (
                    <div>
                      <h4 className="text-sm font-bold text-slate-900 mb-3">
                        Wallet Transactions ({historyData.walletTransactions.length})
                      </h4>
                      <div className="space-y-2">
                        {historyData.walletTransactions.map((tx: any) => (
                          <div
                            key={tx._id}
                            className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs"
                          >
                            <div>
                              <div className="font-semibold text-slate-900">{tx.description}</div>
                              <div className="text-[11px] text-slate-500">
                                {tx.category} • {new Date(tx.createdAt).toLocaleString()}
                              </div>
                            </div>
                            <div className={`font-bold ${tx.type === 'CREDIT' ? 'text-emerald-700' : 'text-rose-600'}`}>
                              {tx.type === 'CREDIT' ? '+' : '-'}{formatRupees(tx.amountPaise)}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* High-Resolution Document Image Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-60 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-4xl max-h-[90vh] overflow-hidden shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <h4 className="text-sm font-bold text-slate-900 capitalize">{previewImage.title}</h4>
              <div className="flex items-center gap-2">
                <a
                  href={previewImage.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 flex items-center gap-1 px-3 py-1 bg-emerald-50 rounded-lg"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> Open in New Tab
                </a>
                <button
                  onClick={() => setPreviewImage(null)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center text-sm font-bold"
                >
                  ✕
                </button>
              </div>
            </div>
            <div className="p-4 overflow-auto flex items-center justify-center bg-slate-950 max-h-[78vh]">
              <img
                src={previewImage.url}
                alt={previewImage.title}
                className="max-w-full max-h-[74vh] object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

