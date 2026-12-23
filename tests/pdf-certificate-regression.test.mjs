import test from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import QRCode from 'qrcode';

test('QR code PNG generation produces a valid PNG data URL', async () => {
  const payload = 'https://crispr26.example.com/#pass?id=SYN26-STG1-0001';
  const qrDataUrl = await QRCode.toDataURL(payload, {
    width: 300,
    margin: 1,
    color: { dark: '#000000', light: '#ffffff' },
    errorCorrectionLevel: 'M',
  });
  assert.ok(qrDataUrl.startsWith('data:image/png;base64,'));
  const raw = Buffer.from(qrDataUrl.split(',')[1], 'base64');
  // PNG magic bytes: 89 50 4E 47
  assert.deepEqual([...raw.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.ok(raw.length > 200);
});

test('jsPDF v4.2.1 generates A4 Digital Pass PDF matching DigitalPassView API usage with embedded QR', async () => {
  const qrDataUrl = await QRCode.toDataURL('SYN26-STG1-0001', { width: 256, margin: 1 });

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  doc.setFillColor(250, 250, 252);
  doc.rect(0, 0, 210, 297, 'F');
  doc.setDrawColor(200, 200, 210);
  doc.setLineWidth(0.5);
  doc.setFillColor(7, 3, 18);
  doc.roundedRect(20, 15, 170, 135, 5, 5, 'FD');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text("CRISPR GENE EDITING TECHNOLOGIES '26", 105, 34, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text('Staging Alpha (SYN26-STG1-0001)', 105, 65, { align: 'center' });
  doc.addImage(qrDataUrl, 'PNG', 147.5, 82.5, 30, 30);

  const bytes = new Uint8Array(doc.output('arraybuffer'));
  const header = Buffer.from(bytes.slice(0, 8)).toString('ascii');
  assert.ok(header.startsWith('%PDF-1.'), `Unexpected PDF header: ${header}`);
  assert.ok(bytes.length > 1500, `PDF unexpectedly small: ${bytes.length}`);
});

test('Bulk multi-page PDF certificate export and JSZip bundle produce valid archives', async () => {
  const participants = ['Alpha Leader', 'Alpha Member 2', 'Alpha Member 3'];
  const zip = new JSZip();

  for (const name of participants) {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const qr = await QRCode.toDataURL(`CERT:${name}`, { width: 128, margin: 1 });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(22);
    doc.text(name, 148.5, 100, { align: 'center' });
    doc.addImage(qr, 'PNG', 250, 160, 25, 25);
    const pdfBytes = doc.output('arraybuffer');
    assert.ok(Buffer.from(pdfBytes.slice(0, 5)).toString('ascii') === '%PDF-');
    zip.file(`${name.replace(/[^a-zA-Z0-9_-]/g, '_')}-certificate.pdf`, pdfBytes);
  }

  const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
  // ZIP PK magic bytes: 50 4B 03 04
  assert.deepEqual([...zipBuf.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);

  const reloaded = await JSZip.loadAsync(zipBuf);
  const files = Object.keys(reloaded.files);
  assert.equal(files.length, 3);
});

test('Certificate email attachment validation enforces count, MIME, filename, and size limits', () => {
  const ALLOWED_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg']);
  const MAX_ATTACHMENTS = 10;
  const MAX_SINGLE_BYTES = 5 * 1024 * 1024;
  const sanitize = (name) => String(name || 'cert.pdf').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);

  const validateBatch = (items) => {
    if (!Array.isArray(items) || items.length === 0) return false;
    if (items.length > MAX_ATTACHMENTS) return false;
    return items.every((i) => ALLOWED_MIMES.has(i.mimeType) && i.size > 0 && i.size <= MAX_SINGLE_BYTES);
  };

  assert.equal(validateBatch([{ mimeType: 'application/pdf', size: 1024 }]), true);
  assert.equal(validateBatch([{ mimeType: 'image/png', size: 2048 }]), true);
  assert.equal(validateBatch([{ mimeType: 'text/html', size: 100 }]), false);
  assert.equal(validateBatch([{ mimeType: 'application/pdf', size: MAX_SINGLE_BYTES + 1 }]), false);
  assert.equal(validateBatch(Array.from({ length: 11 }, () => ({ mimeType: 'image/png', size: 100 }))), false);
  assert.equal(sanitize('../../evil<script>.pdf'), '.._.._evil_script_.pdf');
});

test('ZIP attachment base64 magic prefix validates real PK archive header', async () => {
  const zip = new JSZip();
  zip.file('Leader-certificate.jpg', 'mock-bytes');
  const b64 = await zip.generateAsync({ type: 'base64' });
  assert.ok(b64.startsWith('UEs'), `Expected base64 ZIP prefix UEs, got ${b64.slice(0, 6)}`);
  assert.equal(Buffer.from('<html>evil</html>').toString('base64').startsWith('UEs'), false);
});

test('certificateGenerator.ts preserves native 300 DPI template quality and aligns strictly above both dotted lines', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync('src/utils/certificateGenerator.ts', 'utf8');
  // Must preserve native 300 DPI PNG dimensions without altering original template artwork
  assert.match(src, /natW >= 2000/);
  assert.doesNotMatch(src, /redrawSharpDefaultTemplateText/);
  // public/certificate-template.png must be true PNG (89 50 4E 47) and >= 3000px wide
  const tplBytes = fs.readFileSync('public/certificate-template.png');
  assert.deepEqual([...tplBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  const tplWidth = tplBytes.readUInt32BE(16);
  const tplHeight = tplBytes.readUInt32BE(20);
  assert.ok(tplWidth >= 3400 && tplHeight >= 2400, `Expected 300 DPI landscape PNG, got ${tplWidth}x${tplHeight}`);
  // Dotted lines sit at 56.75% (y=1408/2481) and 62.03% (y=1539/2481); baselines MUST be strictly above them
  const nameYMatch = src.match(/nameBaselineYRatio:\s*([0-9.]+)/);
  const detailsYMatch = src.match(/detailsBaselineYRatio:\s*([0-9.]+)/);
  const badgeYMatch = src.match(/badgeCenterYRatio:\s*([0-9.]+)/);
  assert.ok(nameYMatch && detailsYMatch && badgeYMatch);
  const nameY = Number(nameYMatch[1]);
  const detailsY = Number(detailsYMatch[1]);
  const badgeY = Number(badgeYMatch[1]);
  assert.ok(nameY > 0.54 && nameY < 0.56, `nameBaselineYRatio out of range: ${nameY}`);
  assert.ok(detailsY > 0.60 && detailsY < 0.616, `detailsBaselineYRatio out of range: ${detailsY}`);
  assert.ok(badgeY > 0.50 && badgeY < 0.52, `badgeCenterYRatio out of range: ${badgeY}`);
  // Must use crisp 300 DPI JPEG for email attachments so 4-member teams stay compact & fast
  assert.match(src, /CERTIFICATE_EMAIL_JPEG_QUALITY = 0\.85/);
  assert.match(src, /compression:\s*'STORE'/);
  assert.match(src, /templateImageCache/);
  // Service worker must NOT serve stale v1/v2 cached assets
  const sw = fs.readFileSync('public/sw.js', 'utf8');
  assert.match(sw, /crispr26-pwa-v([3-9]|\d{2,})/);
});
