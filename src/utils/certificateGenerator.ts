import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import { TeamTicket } from '../types';

export interface GeneratedAttachment {
  name: string;
  mimeType: string;
  base64Data: string;
}

export interface RenderCertificateOptions {
  rankLabel?: string;
  templateUrl?: string;
  reuseCanvas?: HTMLCanvasElement;
}

// Native 300 DPI A4 landscape dimensions matching public/certificate-template.png (3509x2481)
export const CERTIFICATE_TARGET_WIDTH = 2480;
export const CERTIFICATE_MAX_WIDTH = 4096;
// Crisp 300 DPI JPEG quality 0.85 cuts email upload payload ~26% while staying print-sharp
export const CERTIFICATE_EMAIL_JPEG_QUALITY = 0.85;

// Exact template coordinates measured on the 300 DPI upright PDF template (3509x2481):
// - "This certificate is presented to" pill box bottom: y = 1221 (49.21%)
// - Dotted Line 1: y = 1408 (56.75%), span x = [747..2770] (57.65% width)
// - Dotted Line 2: y = 1539 (62.03%), span x = [740..2763] (57.65% width)
// - Body paragraph top: y = 1629 (65.66%)
export const CERTIFICATE_LAYOUT = {
  centerXRatio: 0.5,
  maxLineWidthRatio: 0.55,
  badgeCenterYRatio: 0.5095,
  badgeHeightRatio: 0.0276,
  nameBaselineYRatio: 0.5535,
  detailsBaselineYRatio: 0.6095,
} as const;

const SERIF_FONT = 'Georgia, "Times New Roman", Times, serif';
const DEFAULT_TEMPLATE_PATH = './certificate-template.png';
const DEFAULT_TEMPLATE_CACHE_BUST = './certificate-template.png?v=300dpi-opt1';

// In-memory cache so the 2.8 MB 300 DPI template is decoded ONCE per session instead of once per attendee
const templateImageCache = new Map<string, Promise<HTMLImageElement>>();

function resolveTemplateSrc(src?: string): string {
  if (!src || src === DEFAULT_TEMPLATE_PATH || src === '/certificate-template.png') {
    return DEFAULT_TEMPLATE_CACHE_BUST;
  }
  return src;
}

function cleanText(value?: string): string {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function loadTemplateImage(src: string): Promise<HTMLImageElement> {
  const resolved = resolveTemplateSrc(src);
  const cached = templateImageCache.get(resolved);
  if (cached) return cached;

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.src = resolved;
    img.onload = async () => {
      try {
        if (typeof img.decode === 'function') await img.decode();
      } catch {
        // already loaded
      }
      resolve(img);
    };
    img.onerror = () => {
      templateImageCache.delete(resolved);
      if (resolved !== DEFAULT_TEMPLATE_CACHE_BUST) {
        loadTemplateImage(DEFAULT_TEMPLATE_CACHE_BUST).then(resolve, reject);
      } else {
        reject(new Error('Failed to load ./certificate-template.png'));
      }
    };
  });

  templateImageCache.set(resolved, promise);
  return promise;
}

/**
 * Pre-warms and decodes the 300 DPI certificate template in memory so the very first
 * Preview or 1-click bulk send starts instantly.
 */
export function preloadCertificateTemplate(templateUrl?: string): void {
  void loadTemplateImage(templateUrl || DEFAULT_TEMPLATE_PATH).catch(() => {});
}

/**
 * Computes auto-fitted font sizes so long names, team names, and college names
 * never collide with or spill outside the template's dotted lines.
 */
export function computeFittedFontSize(
  initialSize: number,
  measuredWidth: number,
  maxWidth: number,
  minSize: number
): number {
  if (measuredWidth <= maxWidth || measuredWidth <= 0) return initialSize;
  return Math.max(minSize, initialSize * (maxWidth / measuredWidth));
}

/**
 * Renders the original 300 DPI certificate template losslessly at its native resolution
 * (zero alteration to logos, seals, signatures, borders, or printed body text) and overlays
 * crisp participant details strictly aligned above both dotted lines.
 */
export async function renderCertificateCanvas(
  participantName: string,
  teamLabel: string,
  collegeName: string,
  rankLabelOrOptions?: string | RenderCertificateOptions
): Promise<HTMLCanvasElement> {
  const opts: RenderCertificateOptions =
    typeof rankLabelOrOptions === 'string'
      ? { rankLabel: rankLabelOrOptions }
      : rankLabelOrOptions || {};

  const img = await loadTemplateImage(opts.templateUrl || DEFAULT_TEMPLATE_PATH);
  const natW = img.naturalWidth || 3509;
  const natH = img.naturalHeight || 2481;
  // Preserve native resolution losslessly for high-res templates (e.g. 3509x2481 300 DPI PDF export)
  const targetW =
    natW >= 2000
      ? Math.min(CERTIFICATE_MAX_WIDTH, natW)
      : Math.min(CERTIFICATE_MAX_WIDTH, Math.max(CERTIFICATE_TARGET_WIDTH, natW));
  const targetH = targetW === natW ? natH : Math.round(targetW * (natH / natW));

  const canvas = opts.reuseCanvas || document.createElement('canvas');
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Pixel-exact 1:1 draw when targetW === natW (preserves 100% original PDF template quality)
  ctx.drawImage(img, 0, 0, targetW, targetH);

  const scale = targetW / 1024;
  const centerX = targetW * CERTIFICATE_LAYOUT.centerXRatio;
  const maxLineWidth = targetW * CERTIFICATE_LAYOUT.maxLineWidthRatio;
  const nameY = targetH * CERTIFICATE_LAYOUT.nameBaselineYRatio;
  const detailsY = targetH * CERTIFICATE_LAYOUT.detailsBaselineYRatio;

  const cleanName = cleanText(participantName) || 'Participant';
  const rawTeam = cleanText(teamLabel);
  const showTeam = rawTeam && rawTeam.toLowerCase() !== cleanName.toLowerCase();
  const teamText = showTeam ? ` (${rawTeam})` : '';
  const cleanCollege = cleanText(collegeName).toUpperCase();
  const fromText = cleanCollege ? ' from' : '';

  // Line 1: Cohesive serif typography, auto-fitted inside the dotted line span
  let nameSize = 27 * scale;
  const measureLine1 = (size: number) => {
    ctx.font = `bold ${size}px ${SERIF_FONT}`;
    const wName = ctx.measureText(cleanName).width;
    ctx.font = `italic ${size * 0.78}px ${SERIF_FONT}`;
    const wTeam = teamText ? ctx.measureText(teamText).width : 0;
    ctx.font = `italic ${size * 0.74}px ${SERIF_FONT}`;
    const wFrom = fromText ? ctx.measureText(fromText).width : 0;
    return { wName, wTeam, wFrom, totalW: wName + wTeam + wFrom };
  };

  let line1 = measureLine1(nameSize);
  if (line1.totalW > maxLineWidth) {
    nameSize = computeFittedFontSize(nameSize, line1.totalW, maxLineWidth, 12 * scale);
    line1 = measureLine1(nameSize);
  }

  let currentX = centerX - line1.totalW / 2;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = '#1e3a8a';
  ctx.font = `bold ${nameSize}px ${SERIF_FONT}`;
  ctx.fillText(cleanName, currentX, nameY);
  currentX += line1.wName;

  if (teamText) {
    ctx.fillStyle = '#92400e';
    ctx.font = `italic ${nameSize * 0.78}px ${SERIF_FONT}`;
    ctx.fillText(teamText, currentX, nameY);
    currentX += line1.wTeam;
  }

  if (fromText) {
    ctx.fillStyle = '#475569';
    ctx.font = `italic ${nameSize * 0.74}px ${SERIF_FONT}`;
    ctx.fillText(fromText, currentX, nameY);
  }

  // Line 2: Institution / College centered cleanly above the second dotted line
  if (cleanCollege) {
    let detailsSize = 18.5 * scale;
    ctx.font = `bold ${detailsSize}px ${SERIF_FONT}`;
    const measuredCollege = ctx.measureText(cleanCollege).width;
    if (measuredCollege > maxLineWidth) {
      detailsSize = computeFittedFontSize(detailsSize, measuredCollege, maxLineWidth, 10 * scale);
      ctx.font = `bold ${detailsSize}px ${SERIF_FONT}`;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#0f172a';
    ctx.fillText(cleanCollege, centerX, detailsY);
  }

  // Optional Winner / Merit Distinction pill centered strictly between pill box and Line 1
  if (opts.rankLabel) {
    const badgeText = cleanText(opts.rankLabel).toUpperCase();
    const badgeFontSize = computeFittedFontSize(
      11.5 * scale,
      (() => {
        ctx.font = `bold ${11.5 * scale}px ${SERIF_FONT}`;
        return ctx.measureText(badgeText).width + 26 * scale;
      })(),
      maxLineWidth,
      8.5 * scale
    );
    ctx.font = `bold ${badgeFontSize}px ${SERIF_FONT}`;
    const bw = Math.min(maxLineWidth, ctx.measureText(badgeText).width + 26 * scale);
    const bh = targetH * CERTIFICATE_LAYOUT.badgeHeightRatio;
    const bx = centerX - bw / 2;
    const by = targetH * CERTIFICATE_LAYOUT.badgeCenterYRatio - bh / 2;

    drawRoundedRectPath(ctx, bx, by, bw, bh, bh / 2);
    ctx.fillStyle = '#fef3c7';
    ctx.fill();
    ctx.strokeStyle = '#b45309';
    ctx.lineWidth = Math.max(1.5, 1.2 * scale);
    ctx.stroke();

    ctx.fillStyle = '#92400e';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, centerX, by + bh / 2 + 0.4 * scale);
    ctx.textBaseline = 'alphabetic';
  }

  return canvas;
}

export async function renderCertificateBlob(
  participantName: string,
  teamLabel: string,
  collegeName: string,
  rankLabelOrOptions?: string | RenderCertificateOptions
): Promise<Blob> {
  const canvas = await renderCertificateCanvas(
    participantName,
    teamLabel,
    collegeName,
    rankLabelOrOptions
  );
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to export certificate PNG'));
    }, 'image/png');
  });
}

export function canvasToPdfBlob(canvas: HTMLCanvasElement): Blob {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });
  const imgData = canvas.toDataURL('image/jpeg', 0.94);
  doc.addImage(imgData, 'JPEG', 0, 0, 297, 210, undefined, 'FAST');
  return doc.output('blob');
}

export function getTeamParticipants(team: TeamTicket): string[] {
  const detailsNames = Array.isArray(team.memberDetails)
    ? team.memberDetails.map((m) => cleanText(m?.name)).filter(Boolean)
    : [];
  const members = Array.isArray(team.members) ? team.members.map((n) => cleanText(n)).filter(Boolean) : [];
  const raw = [cleanText(team.leaderName), ...members, ...detailsNames].filter(Boolean);
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const name of raw) {
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(name);
    }
  }
  return unique;
}

export async function buildTeamCertificatesZip(
  team: TeamTicket,
  rankLabel?: string,
  templateUrl?: string
): Promise<Blob> {
  const zip = new JSZip();
  const participants = getTeamParticipants(team);
  const sharedCanvas = document.createElement('canvas');

  try {
    for (const person of participants) {
      const blob = await renderCertificateBlob(person, team.teamName, team.college, {
        rankLabel,
        templateUrl,
        reuseCanvas: sharedCanvas,
      });
      const safeName = person.replace(/[^a-zA-Z0-9_-]/g, '_');
      const suffix = rankLabel ? `-${rankLabel.replace(/[^a-zA-Z0-9]+/g, '_')}` : '';
      zip.file(`${safeName}${suffix}-certificate.png`, blob);
    }

    return await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  } finally {
    sharedCanvas.width = 0;
    sharedCanvas.height = 0;
  }
}

export async function buildTeamCertificateAttachments(
  team: TeamTicket,
  rankLabel?: string,
  templateUrl?: string
): Promise<GeneratedAttachment[]> {
  const participants = getTeamParticipants(team);
  const attachments: GeneratedAttachment[] = [];
  const sharedCanvas = document.createElement('canvas');

  for (const person of participants) {
    const canvas = await renderCertificateCanvas(person, team.teamName, team.college, {
      rankLabel,
      templateUrl,
      reuseCanvas: sharedCanvas,
    });
    const dataUrl = canvas.toDataURL('image/jpeg', CERTIFICATE_EMAIL_JPEG_QUALITY);
    const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
    const safeName = person.replace(/[^a-zA-Z0-9_-]/g, '_');
    const suffix = rankLabel ? `-${rankLabel.replace(/[^a-zA-Z0-9]+/g, '_')}` : '';
    attachments.push({
      name: `${safeName}${suffix}-certificate.jpg`,
      mimeType: 'image/jpeg',
      base64Data,
    });
  }

  return attachments;
}

/**
 * High-speed ZIP bundler for emailing all team members' 300 DPI certificates strictly
 * to the Team Leader:
 *   - Reuses cached template image + single offscreen canvas (avoids GC stalls).
 *   - Uses compression: 'STORE' because JPEGs are already compressed (~100x faster than DEFLATE).
 */
export async function buildTeamCertificatesZipAttachment(
  team: TeamTicket,
  rankLabel?: string,
  templateUrl?: string
): Promise<GeneratedAttachment> {
  const participants = getTeamParticipants(team);
  const sharedCanvas = document.createElement('canvas');
  const MAX_DECODED_ZIP_BYTES = 9.2 * 1024 * 1024;
  const safeTeam = String(team.teamName || team.teamId || 'TEAM').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
  const safeId = String(team.teamId || 'TEAM').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
  const suffix = rankLabel ? `-${rankLabel.replace(/[^a-zA-Z0-9]+/g, '_')}` : '';

  try {
    let quality = CERTIFICATE_EMAIL_JPEG_QUALITY;
    let zipBase64 = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      const zip = new JSZip();
      for (const person of participants) {
        const canvas = await renderCertificateCanvas(person, team.teamName, team.college, {
          rankLabel,
          templateUrl,
          reuseCanvas: sharedCanvas,
        });
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        const safeName = String(person || 'Participant').replace(/[^a-zA-Z0-9_-]/g, '_');
        zip.file(`${safeName}${suffix}-certificate.jpg`, base64Data, { base64: true });
      }
      zipBase64 = await zip.generateAsync({
        type: 'base64',
        compression: 'STORE',
      });
      const decodedBytes = Math.floor((zipBase64.length * 3) / 4);
      if (decodedBytes <= MAX_DECODED_ZIP_BYTES) break;
      quality = Math.max(0.55, quality - 0.14);
    }

    return {
      name: `${safeTeam}-${safeId}-certificates.zip`,
      mimeType: 'application/zip',
      base64Data: zipBase64,
    };
  } finally {
    // Release ~35 MB RGBA backing store immediately after ZIP build
    sharedCanvas.width = 0;
    sharedCanvas.height = 0;
  }
}
