import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  MessageCircle,
  Share2,
  X,
} from 'lucide-react';
import { useToast } from './Toast';
import {
  copyReceiptImageToClipboard,
  downloadBlob,
  formatReceiptCurrency,
  formatReceiptDateTime,
  receiptToPdfBlob,
  receiptToPngBlob,
  shareOrDownloadReceiptFile,
  type TransferReceiptData,
} from '../lib/receiptExport';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';

interface TransferReceiptModalProps {
  receipt: TransferReceiptData | null;
  onClose: () => void;
}

export const TransferReceiptModal: React.FC<TransferReceiptModalProps> = ({
  receipt,
  onClose,
}) => {
  const { showToast } = useToast();
  const [exporting, setExporting] = useState<string | null>(null);
  const [copiedTx, setCopiedTx] = useState(false);
  const [whatsappNotice, setWhatsappNotice] = useState<string | null>(null);

  useBodyScrollLock(Boolean(receipt));

  useEffect(() => {
    setWhatsappNotice(null);
    setCopiedTx(false);
    setExporting(null);
  }, [receipt?.transactionId]);

  if (!receipt) return null;

  const cleanFrom = `@${receipt.fromUsername.replace(/^@/, '')}`;
  const cleanTo = `@${receipt.toUsername.replace(/^@/, '')}`;
  const shortId = receipt.transactionId.slice(0, 10);
  const formattedDate = formatReceiptDateTime(receipt.timestampMs);

  const handleCopyTxId = async () => {
    try {
      await navigator.clipboard.writeText(receipt.transactionId);
      setCopiedTx(true);
      showToast('Transaction ID copied', 'success');
      window.setTimeout(() => setCopiedTx(false), 1800);
    } catch {
      showToast('Unable to copy transaction ID.', 'error');
    }
  };

  const handleCopyReceiptImage = async () => {
    setExporting('copy-img');
    try {
      const blob = await receiptToPngBlob(receipt);
      const copied = await copyReceiptImageToClipboard(blob);
      if (copied) {
        showToast('Receipt image copied — paste directly into WhatsApp or any chat', 'success');
      } else {
        downloadBlob(blob, `PhantomTradex-Receipt-${shortId}.png`);
        showToast('Clipboard image unavailable here — PNG downloaded instead', 'info');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to copy receipt image.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleDownloadPng = async () => {
    setExporting('download-png');
    try {
      const blob = await receiptToPngBlob(receipt);
      downloadBlob(blob, `PhantomTradex-Receipt-${shortId}.png`);
      showToast('Receipt image saved as PNG', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to generate image.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleDownloadPdf = async () => {
    setExporting('download-pdf');
    try {
      const blob = await receiptToPdfBlob(receipt);
      downloadBlob(blob, `PhantomTradex-Receipt-${shortId}.pdf`);
      showToast('Image-form PDF receipt saved', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to generate PDF.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleShareWhatsAppImage = async () => {
    setExporting('whatsapp-img');
    setWhatsappNotice(null);
    try {
      const blob = await receiptToPngBlob(receipt);
      const filename = `PhantomTradex-Receipt-${shortId}.png`;
      const outcome = await shareOrDownloadReceiptFile({
        blob,
        filename,
        mimeType: 'image/png',
      });
      if (outcome === 'shared') {
        showToast('Receipt image shared', 'success');
        return;
      }
      if (outcome === 'cancelled') return;

      const copied = await copyReceiptImageToClipboard(blob);
      setWhatsappNotice(
        copied
          ? 'Receipt PNG copied to clipboard and downloaded. Open WhatsApp and paste or attach the image.'
          : 'Receipt PNG downloaded. Open WhatsApp and attach the saved PNG image.'
      );
      showToast(
        copied
          ? 'Receipt image copied & saved — paste or attach in WhatsApp'
          : 'Receipt image saved — attach the PNG in WhatsApp',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to prepare receipt image.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleShareImage = async () => {
    setExporting('share-png');
    try {
      const blob = await receiptToPngBlob(receipt);
      const outcome = await shareOrDownloadReceiptFile({
        blob,
        filename: `PhantomTradex-Receipt-${shortId}.png`,
        mimeType: 'image/png',
      });
      if (outcome === 'shared') {
        showToast('Receipt image shared', 'success');
      } else if (outcome === 'downloaded') {
        const copied = await copyReceiptImageToClipboard(blob);
        showToast(
          copied
            ? 'PNG image copied & saved — paste or attach in any app'
            : 'PNG image saved — attach it in any app',
          'info'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to share image.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleSharePdf = async () => {
    setExporting('share-pdf');
    try {
      const blob = await receiptToPdfBlob(receipt);
      const outcome = await shareOrDownloadReceiptFile({
        blob,
        filename: `PhantomTradex-Receipt-${shortId}.pdf`,
        mimeType: 'application/pdf',
      });
      if (outcome === 'shared') {
        showToast('Image-form PDF receipt shared', 'success');
      } else if (outcome === 'downloaded') {
        showToast('Image-form PDF downloaded — attach it in WhatsApp or any app', 'info');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to share PDF.', 'error');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm overscroll-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="transfer-receipt-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto ios-scroll rounded-3xl bg-[#14141B] border border-[#252534] shadow-2xl"
      >
        {/* Top Modal Bar */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-[#222230]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-extrabold text-xs flex items-center justify-center shrink-0">
              PT
            </div>
            <div>
              <h2 id="transfer-receipt-title" className="text-sm font-bold text-white leading-tight">
                PhantomTradex Transfer Receipt
              </h2>
              <p className="text-[11px] text-zinc-400">Verified peer settlement</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt"
            className="w-9 h-9 rounded-xl bg-[#1C1C26] hover:bg-[#252533] text-zinc-400 hover:text-white flex items-center justify-center transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Receipt Body */}
        <div className="p-5 space-y-5">
          {/* Amount & Status Summary */}
          <div className="rounded-2xl bg-[#1B1B26] border border-[#2A2A3B] p-5 text-center space-y-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#22C55E]/15 border border-[#22C55E]/30 text-[#4ADE80] text-[11px] font-bold uppercase tracking-wide">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{receipt.status}</span>
            </div>
            <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold pt-1">
              {receipt.direction === 'received' ? 'Amount Received' : 'Total Sent'}
            </div>
            <div className="text-4xl font-extrabold font-mono-tabular text-white tracking-tight">
              {formatReceiptCurrency(receipt.amount)}
            </div>
            <div className="text-xs text-[#AB9FF2] font-medium">
              {receipt.channel || 'Main Balance · Instant P2P'}
            </div>
          </div>

          {/* Structured Receipt Rows */}
          <div className="divide-y divide-[#222230] text-xs">
            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-zinc-400 shrink-0">Date &amp; Time</span>
              <span className="font-mono-tabular font-semibold text-white text-right">
                {formattedDate}
              </span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-zinc-400 shrink-0">Transaction ID</span>
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-mono-tabular font-semibold text-zinc-100 truncate">
                  {receipt.transactionId}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyTxId()}
                  title="Copy transaction ID"
                  className="w-7 h-7 rounded-lg bg-[#1C1C26] hover:bg-[#252533] text-zinc-300 hover:text-white flex items-center justify-center shrink-0"
                >
                  {copiedTx ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-zinc-400 shrink-0">From</span>
              <span className="font-semibold text-white text-right truncate">{cleanFrom}</span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-zinc-400 shrink-0">To</span>
              <span className="font-semibold text-[#AB9FF2] text-right truncate">{cleanTo}</span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-zinc-400 shrink-0">Transfer Fee</span>
              <span className="font-mono-tabular font-semibold text-[#4ADE80]">
                {formatReceiptCurrency(receipt.fee)}
              </span>
            </div>

            {receipt.note && receipt.note.trim() && (
              <div className="py-2.5 flex items-start justify-between gap-4">
                <span className="text-zinc-400 shrink-0">Note</span>
                <span className="text-zinc-200 text-right break-words">{receipt.note.trim()}</span>
              </div>
            )}
          </div>

          {/* Share & Download Controls (Image PNG + Image-based PDF) */}
          <div className="space-y-2.5 pt-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              Share or Save Receipt (Image &amp; PDF)
            </div>

            <button
              type="button"
              onClick={() => void handleShareWhatsAppImage()}
              disabled={exporting !== null}
              className="w-full min-h-[46px] px-4 rounded-2xl bg-[#22C55E]/15 border border-[#22C55E]/40 hover:bg-[#22C55E]/25 text-[#4ADE80] font-bold text-xs flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-60 transition-colors"
            >
              <MessageCircle className="w-4 h-4 shrink-0" />
              <span>
                {exporting === 'whatsapp-img'
                  ? 'Preparing Receipt Image...'
                  : 'Share Receipt Image to WhatsApp'}
              </span>
            </button>

            {whatsappNotice && (
              <div className="rounded-2xl bg-[#1B1B26] border border-[#22C55E]/30 p-3 text-xs text-zinc-200 flex items-center justify-between gap-3">
                <span className="leading-snug">{whatsappNotice}</span>
                <a
                  href="https://wa.me/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[34px] px-3 rounded-xl bg-[#22C55E] text-[#0B0B0F] font-bold text-[11px] flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <span>Open WhatsApp</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleShareImage()}
                disabled={exporting !== null}
                className="min-h-[44px] px-3 rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60 transition-colors"
              >
                <Share2 className="w-4 h-4 shrink-0" />
                <span>{exporting === 'share-png' ? 'Preparing...' : 'Share Image'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleSharePdf()}
                disabled={exporting !== null}
                className="min-h-[44px] px-3 rounded-2xl bg-[#1C1C26] border border-[#AB9FF2]/50 hover:border-[#AB9FF2] text-white font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60 transition-colors"
              >
                <FileText className="w-4 h-4 text-[#AB9FF2] shrink-0" />
                <span>{exporting === 'share-pdf' ? 'Preparing...' : 'Share PDF'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleDownloadPng()}
                disabled={exporting !== null}
                className="min-h-[44px] px-3 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-zinc-500 text-zinc-100 font-semibold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60 transition-colors"
              >
                <Download className="w-4 h-4 text-zinc-300 shrink-0" />
                <span>{exporting === 'download-png' ? 'Saving...' : 'Save PNG'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleDownloadPdf()}
                disabled={exporting !== null}
                className="min-h-[44px] px-3 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-zinc-500 text-zinc-100 font-semibold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60 transition-colors"
              >
                <Download className="w-4 h-4 text-zinc-300 shrink-0" />
                <span>{exporting === 'download-pdf' ? 'Saving...' : 'Save PDF'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyReceiptImage()}
              disabled={exporting !== null}
              className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] hover:bg-[#232330] border border-[#2C2C3D] text-zinc-200 hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 transition-colors"
            >
              <ImageIcon className="w-3.5 h-3.5 text-[#AB9FF2]" />
              <span>{exporting === 'copy-img' ? 'Copying Image...' : 'Copy Receipt Image'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
