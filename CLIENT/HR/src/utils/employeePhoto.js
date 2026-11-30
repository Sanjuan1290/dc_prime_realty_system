export const EMPLOYEE_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']

export function employeeInitials(employee = {}) {
  return [employee.first_name, employee.last_name]
    .map(name => Array.from(String(name ?? '').trim().normalize('NFC'))[0] || '')
    .join('').toUpperCase()
}

export async function prepareEmployeePhoto(file) {
  if (!EMPLOYEE_PHOTO_TYPES.includes(file.type) || file.size > 12 * 1024 * 1024) {
    throw new Error('Choose a JPG, PNG, or WebP image up to 12 MB.')
  }

  let image
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, 640 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const context = canvas.getContext('2d', { alpha: false })
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.88)
  } catch {
    throw new Error('This image could not be opened. Choose another profile photo.')
  } finally {
    image?.close()
  }
}
