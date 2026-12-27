import { supabase, isSupabaseConfigured } from './supabaseClient';

export type StorageBucket = 'event-media' | 'submissions' | 'receipts';

export interface UploadResult {
  ok: boolean;
  url?: string;
  path?: string;
  message?: string;
}

const BUCKET_RULES: Record<
  StorageBucket,
  { maxBytes: number; allowedMimes: Set<string>; isPrivate: boolean }
> = {
  'event-media': {
    maxBytes: 5 * 1024 * 1024, // 5 MB
    allowedMimes: new Set(['image/png', 'image/jpeg', 'image/webp']),
    isPrivate: false,
  },
  submissions: {
    maxBytes: 10 * 1024 * 1024, // 10 MB
    allowedMimes: new Set(['application/pdf', 'image/png', 'image/jpeg']),
    isPrivate: true,
  },
  receipts: {
    maxBytes: 5 * 1024 * 1024, // 5 MB
    allowedMimes: new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']),
    isPrivate: true,
  },
};

function sanitizePathSegment(value: string, maxLen = 64): string {
  return String(value || 'item')
    .replace(/\.\./g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen) || 'item';
}

function randomSuffix(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.randomUUID) {
    return globalThis.crypto.randomUUID().slice(0, 8);
  }
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hasMatchingMagicBytes(file: Blob, mime: string): Promise<boolean> {
  if (file.size < 12) return false;
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (mime === 'image/png') {
    return header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47;
  }
  if (mime === 'image/jpeg') {
    return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  }
  if (mime === 'image/webp') {
    return (
      header[0] === 0x52 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x46 &&
      header[8] === 0x57 && header[9] === 0x45 && header[10] === 0x42 && header[11] === 0x50
    );
  }
  if (mime === 'application/pdf') {
    return header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46 && header[4] === 0x2d;
  }
  return false;
}

export function validateStorageUpload(
  bucket: StorageBucket,
  file: { size: number; type?: string }
): { ok: boolean; message?: string } {
  const rule = BUCKET_RULES[bucket];
  if (!rule) return { ok: false, message: 'Unknown storage bucket.' };
  if (!file || file.size <= 0) {
    return { ok: false, message: 'File appears to be empty.' };
  }
  if (file.size > rule.maxBytes) {
    const mb = Math.round(rule.maxBytes / (1024 * 1024));
    return { ok: false, message: `File exceeds ${mb} MB limit for ${bucket}.` };
  }
  const rawMime = String(file.type || '').toLowerCase().trim();
  const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  if (!mime || !rule.allowedMimes.has(mime)) {
    return {
      ok: false,
      message: `Unsupported file type (${mime || 'unknown'}). Allowed: ${Array.from(rule.allowedMimes).join(', ')}.`,
    };
  }
  return { ok: true };
}

/**
 * Converts a Base64 data URL (e.g. from image compressor) into a Blob for Storage upload.
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, b64] = dataUrl.split(',');
  const mimeMatch = header?.match(/data:(.*?);/);
  const mime = mimeMatch?.[1] || 'application/octet-stream';
  const binary = atob(b64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Uploads a File or Blob to Supabase Storage with strict size, MIME, filename, and non-overwrite checks.
 * For private buckets (`receipts`, `submissions`), generates a short-lived signed URL when permitted.
 */
export async function uploadFileToStorage(
  bucket: StorageBucket,
  folder: string,
  fileName: string,
  file: File | Blob
): Promise<UploadResult> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase Storage not configured.' };
  }

  const validation = validateStorageUpload(bucket, file);
  if (!validation.ok) {
    return { ok: false, message: validation.message };
  }
  const signatureOk = await hasMatchingMagicBytes(file, String(file.type || '').toLowerCase().trim());
  if (!signatureOk) {
    return { ok: false, message: 'File contents do not match the declared file type (rejected for security).' };
  }

  const safeFolder = String(folder || 'uploads')
    .split('/')
    .map((seg) => sanitizePathSegment(seg, 40))
    .filter(Boolean)
    .join('/') || 'uploads';
  const dotIdx = String(fileName || 'file.bin').lastIndexOf('.');
  const rawExt = dotIdx > 0 ? String(fileName).slice(dotIdx).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) : '';
  const rawBase = dotIdx > 0 ? String(fileName).slice(0, dotIdx) : String(fileName || 'file');
  const safeBase = sanitizePathSegment(rawBase, Math.max(12, 72 - rawExt.length));
  const safeName = `${safeBase}${rawExt}`;
  const filePath = `${safeFolder}/${Date.now()}_${randomSuffix()}_${safeName}`;

  let error: { message: string; statusCode?: string | number } | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const upRes = await supabase.storage.from(bucket).upload(filePath, file, {
      cacheControl: '3600',
      upsert: false, // Prevent overwriting existing files (SEC-012)
      contentType: file.type,
    });
    error = upRes.error as { message: string; statusCode?: string | number } | null;
    if (!error) break;
    const msg = error.message.toLowerCase();
    const isTransient =
      msg.includes('network') ||
      msg.includes('fetch') ||
      msg.includes('timeout') ||
      msg.includes('502') ||
      msg.includes('503') ||
      msg.includes('504') ||
      String(error.statusCode || '') === '503';
    if (!isTransient || attempt === 1) break;
    const jitterBuf = new Uint16Array(1);
    globalThis.crypto.getRandomValues(jitterBuf);
    await new Promise((r) => setTimeout(r, 400 + (jitterBuf[0] % 450)));
  }

  if (error) {
    return { ok: false, message: error.message };
  }

  if (BUCKET_RULES[bucket].isPrivate) {
    const signed = await getSignedStorageUrl(bucket, filePath, 3600);
    return {
      ok: true,
      url: signed.ok ? signed.url : undefined,
      path: filePath,
    };
  }

  const { data } = supabase.storage.from(bucket).getPublicUrl(filePath);
  return {
    ok: true,
    url: data.publicUrl,
    path: filePath,
  };
}

export async function getSignedStorageUrl(
  bucket: StorageBucket,
  filePath: string,
  expiresInSeconds = 3600
): Promise<{ ok: boolean; url?: string; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase Storage not configured.' };
  }
  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(filePath, expiresInSeconds);
  if (error || !data?.signedUrl) {
    return { ok: false, message: error?.message || 'Unable to sign URL.' };
  }
  return { ok: true, url: data.signedUrl };
}

export async function uploadDataUrlToStorage(
  bucket: StorageBucket,
  folder: string,
  fileName: string,
  dataUrl: string
): Promise<UploadResult> {
  try {
    const blob = dataUrlToBlob(dataUrl);
    return await uploadFileToStorage(bucket, folder, fileName, blob);
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Failed to parse image data URL.' };
  }
}
