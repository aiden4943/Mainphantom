import React, { useEffect, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Clock,
  FileCheck2,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Link, useSearchParams } from 'react-router-dom';
import { SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { submitKyc } from '../lib/actions/kycSupportActions';
import { COMMUNITY_CATALOG } from '../lib/communityCatalog';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatDateTime } from '../lib/format';
import { compressImageFile } from '../lib/imageCompress';
import type { KycRequest } from '../types';

export const KycPage: React.FC = () => {
  const { user, profile, profileLoading } = useAuth();
  const { showToast } = useToast();
  const [searchParams] = useSearchParams();

  const preselectedCommunityId = searchParams.get('communityId') || COMMUNITY_CATALOG[0].id;
  const preselectedCommunityName =
    searchParams.get('name') ||
    COMMUNITY_CATALOG.find((c) => c.id === preselectedCommunityId)?.name ||
    COMMUNITY_CATALOG[0].name;

  const [communityId, setCommunityId] = useState(preselectedCommunityId);
  const [fullName, setFullName] = useState('');
  const [country, setCountry] = useState('');
  const [idType, setIdType] = useState('National ID');
  const [idNumber, setIdNumber] = useState('');
  const [idPhotoData, setIdPhotoData] = useState('');
  const [selfiePhotoData, setSelfiePhotoData] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [requests, setRequests] = useState<KycRequest[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(true);

  useEffect(() => {
    if (profile?.displayName && !fullName) {
      setFullName(profile.displayName);
    }
  }, [profile?.displayName, fullName]);

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      query(
        collection(db, 'kyc_requests'),
        where('uid', '==', user.uid),
        orderBy('createdAt', 'desc'),
        limit(15)
      ),
      (snap) => {
        setRequests(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<KycRequest, 'id'>) })));
        setLoadingRequests(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'kyc_requests');
        setLoadingRequests(false);
      }
    );
    return unsub;
  }, [user]);

  const selectedCommunityName =
    communityId === preselectedCommunityId
      ? preselectedCommunityName
      : COMMUNITY_CATALOG.find((c) => c.id === communityId)?.name || communityId;

  const handleImagePick = async (
    e: React.ChangeEvent<HTMLInputElement>,
    setter: (dataUrl: string) => void
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, {
        maxWidth: 960,
        maxHeight: 960,
        quality: 0.72,
        maxBytes: 280_000,
      });
      setter(compressed);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to process image.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fullName.trim().length < 2 || country.trim().length < 2 || idNumber.trim().length < 4) {
      showToast('Please fill in your full name, country, and ID number.', 'error');
      return;
    }
    if (!idPhotoData || !selfiePhotoData) {
      showToast('Please upload both your ID document photo and a selfie.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      await submitKyc({
        fullName: fullName.trim(),
        country: country.trim(),
        idType,
        idNumber: idNumber.trim(),
        communityId,
        communityName: selectedCommunityName,
        idPhotoData,
        selfiePhotoData,
      });
      showToast('KYC verification submitted. You will be notified once reviewed.', 'success');
      setIdNumber('');
      setIdPhotoData('');
      setSelfiePhotoData('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit KYC request.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const kycStatus = profile?.kycStatus || 'none';

  return (
    <div className="max-w-4xl mx-auto p-4 lg:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">KYC Verification</h1>
          <p className="text-sm text-zinc-400">
            Verify your identity once to unlock trading communities, signals, and higher desk limits.
          </p>
        </div>

        {profileLoading ? (
          <SkeletonBox className="h-9 w-32 rounded-xl" />
        ) : (
          <div className="flex items-center gap-2 rounded-2xl bg-[#14141B] border border-[#23232F] px-3.5 py-2 text-xs font-semibold">
            {kycStatus === 'approved' && (
              <>
                <CheckCircle2 className="w-4 h-4 text-[#22C55E]" />
                <span className="text-[#22C55E]">Verified Trader</span>
              </>
            )}
            {kycStatus === 'pending' && (
              <>
                <Clock className="w-4 h-4 text-amber-400" />
                <span className="text-amber-300">Review In Progress</span>
              </>
            )}
            {kycStatus === 'rejected' && (
              <>
                <XCircle className="w-4 h-4 text-[#EF4444]" />
                <span className="text-[#EF4444]">Action Required</span>
              </>
            )}
            {kycStatus === 'none' && (
              <>
                <ShieldCheck className="w-4 h-4 text-[#AB9FF2]" />
                <span className="text-zinc-300">Not Verified</span>
              </>
            )}
          </div>
        )}
      </div>

      {kycStatus === 'approved' && (
        <div className="rounded-3xl bg-[#22C55E]/10 border border-[#22C55E]/30 p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-6 h-6 text-[#22C55E] shrink-0 mt-0.5" />
            <div>
              <h2 className="font-semibold text-white">Identity Approved</h2>
              <p className="text-sm text-zinc-300">
                Your account is verified. You can enter any trading community immediately.
              </p>
            </div>
          </div>
          <Link
            to="/communities"
            className="min-h-[44px] px-4 rounded-2xl bg-[#22C55E] text-[#0B0B0F] font-semibold text-sm flex items-center justify-center whitespace-nowrap"
          >
            Browse Communities
          </Link>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Submission Form */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="lg:col-span-3 rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center gap-2 text-base font-semibold">
            <FileCheck2 className="w-5 h-5 text-[#AB9FF2]" />
            <h2>Identity &amp; Desk Access Request</h2>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-400">Community to Unlock</label>
            <select
              value={communityId}
              onChange={(e) => setCommunityId(e.target.value)}
              className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
            >
              {!COMMUNITY_CATALOG.some((c) => c.id === preselectedCommunityId) && (
                <option value={preselectedCommunityId}>{preselectedCommunityName}</option>
              )}
              {COMMUNITY_CATALOG.slice(0, 60).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.coin})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-400">Full Legal Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Alex Morgan"
                className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-400">Country / Region</label>
              <input
                type="text"
                required
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="United States"
                className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-400">Document Type</label>
              <select
                value={idType}
                onChange={(e) => setIdType(e.target.value)}
                className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
              >
                <option value="National ID">National ID</option>
                <option value="Passport">Passport</option>
                <option value="Driver License">Driver&apos;s License</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-400">Document Number</label>
              <input
                type="text"
                required
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder="ID / Passport number"
                className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <label className="rounded-2xl border border-dashed border-[#2C2C3D] hover:border-[#AB9FF2]/60 bg-[#1C1C26]/70 p-4 flex flex-col items-center justify-center gap-2 cursor-pointer text-center min-h-[136px]">
              {idPhotoData ? (
                <img
                  src={idPhotoData}
                  alt="ID document preview"
                  className="w-full h-24 object-cover rounded-xl"
                />
              ) : (
                <>
                  <Upload className="w-5 h-5 text-[#AB9FF2]" />
                  <span className="text-xs font-medium text-zinc-200">Upload ID Photo</span>
                  <span className="text-[11px] text-zinc-500">Front of ID or Passport</span>
                </>
              )}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleImagePick(e, setIdPhotoData)}
                className="hidden"
              />
            </label>

            <label className="rounded-2xl border border-dashed border-[#2C2C3D] hover:border-[#AB9FF2]/60 bg-[#1C1C26]/70 p-4 flex flex-col items-center justify-center gap-2 cursor-pointer text-center min-h-[136px]">
              {selfiePhotoData ? (
                <img
                  src={selfiePhotoData}
                  alt="Selfie verification preview"
                  className="w-full h-24 object-cover rounded-xl"
                />
              ) : (
                <>
                  <Camera className="w-5 h-5 text-[#AB9FF2]" />
                  <span className="text-xs font-medium text-zinc-200">Upload Live Selfie</span>
                  <span className="text-[11px] text-zinc-500">Clear face in good lighting</span>
                </>
              )}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="user"
                onChange={(e) => void handleImagePick(e, setSelfiePhotoData)}
                className="hidden"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm transition-colors disabled:opacity-60"
          >
            {submitting ? 'Encrypting & Submitting...' : 'Submit Verification'}
          </button>
        </form>

        {/* Submission History */}
        <div className="lg:col-span-2 rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
          <h2 className="text-base font-semibold">Your Verification History</h2>
          {loadingRequests ? (
            <div className="space-y-3">
              <SkeletonBox className="h-20 w-full rounded-2xl" />
              <SkeletonBox className="h-20 w-full rounded-2xl" />
            </div>
          ) : requests.length === 0 ? (
            <div className="rounded-2xl bg-[#1C1C26]/60 p-6 text-center text-sm text-zinc-400">
              No verification requests submitted yet.
            </div>
          ) : (
            <div className="space-y-3">
              {requests.map((req) => (
                <div
                  key={req.id}
                  className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold truncate">{req.communityName}</span>
                    <span
                      className={`text-xs font-semibold capitalize ${
                        req.status === 'approved'
                          ? 'text-[#22C55E]'
                          : req.status === 'rejected'
                            ? 'text-[#EF4444]'
                            : 'text-amber-300'
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-400">
                    {req.idType} · {req.country}
                  </div>
                  {req.adminNote && (
                    <div className="text-xs text-zinc-300 bg-[#14141B] rounded-xl px-2.5 py-1.5">
                      Reviewer note: {req.adminNote}
                    </div>
                  )}
                  <div className="text-[11px] font-mono-tabular text-zinc-500">
                    {formatDateTime(req.createdAt)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
