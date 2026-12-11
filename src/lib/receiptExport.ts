export interface TransferReceiptData {
  transactionId: string;
  direction: 'sent' | 'received';
  amount: number;
  fee: number;
  fromUsername: string;
  toUsername: string;
  note?: string;
  timestampMs: number;
  status: 'completed' | 'pending' | 'rejected';
  channel?: string;
}

export function formatReceiptDateTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatReceiptCurrency(value: number): string {
  const num = Number.isFinite(value) ? value : 0;
  return `$${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatReceiptSummaryText(receipt: TransferReceiptData): string {
  const cleanFrom = receipt.fromUsername.replace(/^@/, '');
  const cleanTo = receipt.toUsername.replace(/^@/, '');
  const lines = [
    'PhantomTradex Transfer Receipt',
    '------------------------------',
    `Status: ${receipt.status.toUpperCase()}`,
    `Amount: ${formatReceiptCurrency(receipt.amount)} USD`,
    `Fee: ${formatReceiptCurrency(receipt.fee)}`,
    `From: @${cleanFrom}`,
    `To: @${cleanTo}`,
    `Date: ${formatReceiptDateTime(receipt.timestampMs)}`,
    `Transaction ID: ${receipt.transactionId}`,
    `Channel: ${receipt.channel || 'Main Balance · Instant P2P'}`,
  ];
  if (receipt.note && receipt.note.trim()) {
    lines.push(`Note: ${receipt.note.trim()}`);
  }
  return lines.join('\n');
}

export function buildWhatsAppShareUrl(receipt: TransferReceiptData): string {
  const text = formatReceiptSummaryText(receipt);
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width > maxWidth) {
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width > maxWidth) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function renderReceiptCanvas(receipt: TransferReceiptData): HTMLCanvasElement {
  const scale = 2;
  const width = 520;
  const hasNote = Boolean(receipt.note && receipt.note.trim());
  const height = hasNote ? 730 : 668;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to initialize canvas for receipt export.');
  }

  ctx.scale(scale, scale);

  // Outer canvas background
  ctx.fillStyle = '#0B0B0F';
  ctx.fillRect(0, 0, width, height);

  // Subtle top glow
  const glow = ctx.createRadialGradient(width / 2, 70, 10, width / 2, 70, 260);
  glow.addColorStop(0, 'rgba(171, 159, 242, 0.16)');
  glow.addColorStop(1, 'rgba(11, 11, 15, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, 260);

  // Main receipt card
  const cardX = 24;
  const cardY = 24;
  const cardW = width - 48;
  const cardH = height - 48;

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 24);
  ctx.fillStyle = '#14141B';
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = '#252534';
  ctx.stroke();

  // Header brand + badge
  ctx.fillStyle = '#AB9FF2';
  drawRoundedRect(ctx, cardX + 28, cardY + 28, 36, 36, 10);
  ctx.fill();

  ctx.fillStyle = '#0B0B0F';
  ctx.font = '800 16px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('PT', cardX + 46, cardY + 47);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 17px system-ui, -apple-system, sans-serif';
  ctx.fillText('PhantomTradex', cardX + 76, cardY + 40);

  ctx.fillStyle = '#9CA3AF';
  ctx.font = '500 11px system-ui, -apple-system, sans-serif';
  ctx.fillText('PEER TRANSFER RECEIPT', cardX + 76, cardY + 57);

  // Status pill on right
  const statusText = receipt.status.toUpperCase();
  const isOk = receipt.status === 'completed';
  const badgeW = 98;
  const badgeH = 26;
  const badgeX = cardX + cardW - 28 - badgeW;
  const badgeY = cardY + 33;
  drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 13);
  ctx.fillStyle = isOk ? 'rgba(34, 197, 94, 0.14)' : 'rgba(245, 158, 11, 0.14)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = isOk ? 'rgba(34, 197, 94, 0.35)' : 'rgba(245, 158, 11, 0.35)';
  ctx.stroke();

  ctx.fillStyle = isOk ? '#4ADE80' : '#FBBF24';
  ctx.font = '700 11px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(statusText, badgeX + badgeW / 2, badgeY + 13.5);

  // Amount panel
  const amountBoxY = cardY + 86;
  drawRoundedRect(ctx, cardX + 24, amountBoxY, cardW - 48, 118, 18);
  ctx.fillStyle = '#1B1B26';
  ctx.fill();
  ctx.strokeStyle = '#2A2A3B';
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#A1A1AA';
  ctx.font = '600 11px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    receipt.direction === 'received' ? 'AMOUNT RECEIVED' : 'TOTAL SENT',
    width / 2,
    amountBoxY + 26
  );

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 38px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(formatReceiptCurrency(receipt.amount), width / 2, amountBoxY + 64);

  ctx.fillStyle = '#AB9FF2';
  ctx.font = '600 12px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    `${receipt.channel || 'Main Balance · Instant P2P'} · USD`,
    width / 2,
    amountBoxY + 96
  );

  // Dashed divider
  const dashY = amountBoxY + 136;
  ctx.save();
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(cardX + 24, dashY);
  ctx.lineTo(cardX + cardW - 24, dashY);
  ctx.strokeStyle = '#2A2A3B';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // Detail rows
  const cleanFrom = `@${receipt.fromUsername.replace(/^@/, '')}`;
  const cleanTo = `@${receipt.toUsername.replace(/^@/, '')}`;
  const rows: Array<{ label: string; value: string; mono?: boolean; accent?: string }> = [
    { label: 'Date & Time', value: formatReceiptDateTime(receipt.timestampMs), mono: true },
    { label: 'Transaction ID', value: receipt.transactionId, mono: true },
    { label: 'From', value: cleanFrom },
    { label: 'To', value: cleanTo, accent: '#AB9FF2' },
    { label: 'Transfer Fee', value: formatReceiptCurrency(receipt.fee), mono: true, accent: '#4ADE80' },
    { label: 'Settlement', value: 'Instant Main Balance Ledger' },
  ];

  let y = dashY + 30;
  const leftX = cardX + 28;
  const rightX = cardX + cardW - 28;

  for (const row of rows) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#9CA3AF';
    ctx.font = '500 12.5px system-ui, -apple-system, sans-serif';
    ctx.fillText(row.label, leftX, y);

    ctx.textAlign = 'right';
    ctx.fillStyle = row.accent || '#F4F4F5';
    ctx.font = row.mono
      ? '600 12.5px ui-monospace, SFMono-Regular, Menlo, monospace'
      : '600 13px system-ui, -apple-system, sans-serif';
    ctx.fillText(row.value, rightX, y, cardW - 180);

    y += 18;
    ctx.beginPath();
    ctx.moveTo(leftX, y);
    ctx.lineTo(rightX, y);
    ctx.strokeStyle = '#20202C';
    ctx.lineWidth = 1;
    ctx.stroke();
    y += 28;
  }

  if (hasNote && receipt.note) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#9CA3AF';
    ctx.font = '500 12px system-ui, -apple-system, sans-serif';
    ctx.fillText('Note / Reference', leftX, y - 4);

    ctx.fillStyle = '#E4E4E7';
    ctx.font = '500 12.5px system-ui, -apple-system, sans-serif';
    const noteLines = wrapText(ctx, receipt.note.trim(), cardW - 56).slice(0, 2);
    let noteY = y + 16;
    for (const line of noteLines) {
      ctx.fillText(line, leftX, noteY);
      noteY += 18;
    }
  }

  // Footer
  const footerY = cardY + cardH - 28;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#71717A';
  ctx.font = '500 11px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    'Verified PhantomTradex Ledger Receipt · Immutable Record',
    width / 2,
    footerY
  );

  return canvas;
}

export async function receiptToPngBlob(receipt: TransferReceiptData): Promise<Blob> {
  const canvas = renderReceiptCanvas(receipt);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not generate PNG image.'));
    }, 'image/png');
  });
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Wraps the crisp high-DPI receipt canvas JPEG image stream inside a standards-compliant
 * standalone PDF 1.4 binary document sized edge-to-edge to the receipt image so the
 * exported PDF renders cleanly in image form without blank page margins.
 */
export async function receiptToPdfBlob(receipt: TransferReceiptData): Promise<Blob> {
  const canvas = renderReceiptCanvas(receipt);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
  const base64 = dataUrl.split(',')[1] || '';
  const binary = atob(base64);
  const imgBytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    imgBytes[i] = binary.charCodeAt(i);
  }

  const encoder = new TextEncoder();
  const imgW = canvas.width;
  const imgH = canvas.height;

  // Full-bleed PDF page dimensions matching the receipt image (1 pt = 2 px at 2x scale)
  const pageW = Math.round(imgW / 2);
  const pageH = Math.round(imgH / 2);

  const contentStream = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;

  const objects: Array<{ id: number; body: Uint8Array }> = [
    {
      id: 1,
      body: encoder.encode('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
    },
    {
      id: 2,
      body: encoder.encode('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'),
    },
    {
      id: 3,
      body: encoder.encode(
        `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`
      ),
    },
    {
      id: 4,
      body: concatBytes([
        encoder.encode(
          `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${imgBytes.length} >>\nstream\n`
        ),
        imgBytes,
        encoder.encode('\nendstream\nendobj\n'),
      ]),
    },
    {
      id: 5,
      body: encoder.encode(
        `5 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`
      ),
    },
  ];

  const header = concatBytes([
    encoder.encode('%PDF-1.4\n'),
    new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]),
  ]);
  const parts: Uint8Array[] = [header];
  const offsets: number[] = [0];
  let cursor = header.length;

  for (const obj of objects) {
    offsets.push(cursor);
    parts.push(obj.body);
    cursor += obj.body.length;
  }

  const xrefOffset = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(encoder.encode(xrefLines.join('') + trailer));

  const pdfBytes = concatBytes(parts);
  const buffer = pdfBytes.buffer.slice(
    pdfBytes.byteOffset,
    pdfBytes.byteOffset + pdfBytes.byteLength
  ) as ArrayBuffer;
  return new Blob([buffer], { type: 'application/pdf' });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function copyReceiptImageToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
    ) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function shareOrDownloadReceiptFile(params: {
  blob: Blob;
  filename: string;
  mimeType: string;
}): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const { blob, filename, mimeType } = params;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      const file = new File([blob], filename, { type: mimeType });
      const canShareFiles =
        typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : false;
      if (canShareFiles) {
        await navigator.share({
          title: 'PhantomTradex Transfer Receipt',
          files: [file],
        });
        return 'shared';
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return 'cancelled';
    }
  }
  downloadBlob(blob, filename);
  return 'downloaded';
}
