import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream } from 'pdf-lib';
import sharp from 'sharp';

export const governmentIdError = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });
const unavailable = () => governmentIdError(503, 'HR_ID_STORAGE_NOT_CONFIGURED', 'Private government ID storage requires administrator configuration.');
const invalid = () => governmentIdError(422, 'HR_ID_INVALID_FILE', 'Choose a readable JPG, PNG, or PDF without active content.');
export const documentTypes = ['image/jpeg', 'image/png', 'application/pdf'];
export const uploadLimit = () => {
  const limit = Number(process.env.HR_ID_UPLOAD_MAX_BYTES || 10 * 1024 * 1024);
  if (!Number.isSafeInteger(limit) || limit < 1024 || limit > 25 * 1024 * 1024) throw unavailable();
  return limit;
};

const getKey = () => {
  const hex = process.env.HR_ID_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw unavailable();
  return Buffer.from(hex, 'hex');
};

export function seal(bytes, scope, key = getKey()) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(scope));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function unseal(bytes, scope, key = getKey()) {
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

const range = (path, parent) => {
  const delta = relative(parent, path);
  return delta === '' || (!isAbsolute(delta) && delta !== '..' && !delta.startsWith(`..${sep}`));
};

const throwStorageError = error => {
  if (['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST'].includes(error.code)) throw unavailable();
  throw error;
};

async function storagePath(key) {
  const root = process.env.HR_ID_PRIVATE_STORAGE_DIR;
  if (!root || !isAbsolute(root) || !/^[a-f0-9-]{36}$/.test(key)) throw unavailable();
  const sourceRoot = fileURLToPath(new URL('../../../', import.meta.url));
  if (range(root, sourceRoot)) throw unavailable();
  await mkdir(root, { recursive: true, mode: 0o700 }).catch(throwStorageError);
  const resolved = await realpath(root).catch(throwStorageError);
  if (range(resolved, sourceRoot)) throw unavailable();
  return join(resolved, key);
}

export async function storeDocument(bytes) {
  const storageKey = randomUUID();
  const dataKey = randomBytes(32);
  const wrappedKey = seal(dataKey, `key:${storageKey}`);
  const path = await storagePath(storageKey);
  const file = await open(path, 'wx', 0o600).catch(throwStorageError);
  try {
    await file.writeFile(seal(bytes, `document:${storageKey}`, dataKey));
    await file.sync();
  } catch (error) {
    await file.close();
    await unlink(path).catch(() => {});
    throwStorageError(error);
  }
  await file.close();
  return { storageKey, wrappedKey };
}

export async function readDocument({ storage_key, wrapped_key, file_size }) {
  const key = unseal(wrapped_key, `key:${storage_key}`);
  const handle = await open(await storagePath(storage_key), 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== file_size + 28) throw invalid();
    return unseal(await handle.readFile(), `document:${storage_key}`, key);
  } finally {
    await handle.close();
  }
}

export async function removeDocument(storageKey) {
  await unlink(await storagePath(storageKey)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
}

const blockedPdfNames = new Set(['/AA', '/OpenAction', '/JS', '/JavaScript', '/EmbeddedFiles', '/EmbeddedFile', '/EF', '/RichMedia', '/Launch', '/SubmitForm', '/ImportData', '/GoToR', '/GoToE', '/URI', '/XFA', '/Movie', '/Sound', '/FileAttachment', '/Screen', '/3D']);
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');
const jpegSignature = Buffer.from('ffd8ff', 'hex');
const jpegEnd = Buffer.from('ffd9', 'hex');

const imageSignatureMatches = (bytes, mime) => mime === 'image/jpeg'
  ? bytes.subarray(0, 3).equals(jpegSignature) && bytes.subarray(-2).equals(jpegEnd)
  : bytes.subarray(0, 8).equals(pngSignature) && bytes.subarray(-12).equals(pngEnd);
const validatePassivePdf = async bytes => {
  const ending = bytes.subarray(-1024).toString('latin1');
  const xref = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(ending);
  if (!bytes.subarray(0, 8).toString('ascii').startsWith('%PDF-') || !xref || Number(xref[1]) >= bytes.length) throw invalid();
  const xrefStart = bytes.subarray(Number(xref[1]), Number(xref[1]) + 32).toString('ascii');
  if (!/^(xref\s|\d+\s+\d+\s+obj\b)/.test(xrefStart)) throw invalid();
  const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
  const pages = pdf.getPages();
  if (!pages.length || pages.length > 50) throw invalid();
  const pending = pdf.context.enumerateIndirectObjects().map(([, object]) => object);
  let visited = 0;
  while (pending.length) {
    const value = pending.pop();
    if (++visited > 100_000) throw invalid();
    if (value instanceof PDFName && blockedPdfNames.has(value.toString())) throw invalid();
    if (value instanceof PDFStream) pending.push(value.dict);
    if (value instanceof PDFDict) {
      for (const [name, item] of value.entries()) pending.push(name, item);
    }
    if (value instanceof PDFArray) pending.push(...value.asArray());
  }
};

export async function validateIdentificationDocument(bytes, mimeType, filename) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || !documentTypes.includes(mimeType)) throw invalid();
  if (bytes.length > uploadLimit()) throw governmentIdError(413, 'HR_ID_FILE_TOO_LARGE', 'This file exceeds the government ID upload limit.');
  const safeName = String(filename || '').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 190);
  const extensions = { 'image/jpeg': /\.jpe?g$/i, 'image/png': /\.png$/i, 'application/pdf': /\.pdf$/i };
  if (!extensions[mimeType].test(safeName)) throw invalid();
  try {
    if (mimeType === 'application/pdf') await validatePassivePdf(bytes);
    else {
      if (!imageSignatureMatches(bytes, mimeType)) throw invalid();
      const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 20_000_000, pages: 1 });
      const metadata = await image.metadata();
      if (`image/${metadata.format}` !== mimeType || (metadata.pages || 1) !== 1) throw invalid();
      await image.stats();
    }
  } catch {
    throw invalid();
  }
  return safeName;
}
