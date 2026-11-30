import { randomUUID } from 'node:crypto';
import sharp from 'sharp';

const maxBytes = 512 * 1024;
const maxBase64Length = Math.ceil(maxBytes / 3) * 4;
const invalidPhoto = () => Object.assign(new Error('Choose a readable JPG, PNG, or WebP profile photo.'), { statusCode: 400 });
const oversizedPhoto = () => Object.assign(new Error('The prepared profile photo must be 512 KB or smaller.'), { statusCode: 400 });

export async function prepareEmployeeProfilePhoto(value) {
  // Omitted means leave the current photo alone. A null value removes it.
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') throw invalidPhoto();
  if (value.length > maxBase64Length + 32) throw oversizedPhoto();
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw invalidPhoto();
  const [, format, encoded] = match;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > maxBytes) throw oversizedPhoto();
  if (bytes.toString('base64') !== encoded) throw invalidPhoto();

  try {
    // Re-encoding strips metadata and stores a bounded, single-frame image.
    const image = sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'warning' });
    const metadata = await image.metadata();
    if (metadata.format !== format || (metadata.pages ?? 1) !== 1) throw invalidPhoto();
    return await image.rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }).toBuffer();
  } catch {
    throw invalidPhoto();
  }
}

export async function saveEmployeeProfilePhoto(connection, employeeId, photo) {
  if (photo === undefined) return undefined;
  if (photo === null) {
    await connection.query('DELETE FROM employee_profile_photos WHERE employee_id = ?', [employeeId]);
    return null;
  }
  const version = randomUUID();
  await connection.query(`INSERT INTO employee_profile_photos (employee_id, photo_version, photo_bytes) VALUES (?, ?, ?)
    ON DUPLICATE KEY UPDATE photo_version = VALUES(photo_version), photo_bytes = VALUES(photo_bytes)`, [employeeId, version, photo]);
  return version;
}
