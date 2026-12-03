export const maxAuditPhotos = 20;

const supportedPhotoTypes = ["image/jpeg", "image/png", "image/webp"];
const maxPhotoBytes = 1024 * 1024;

export class AuditPhotoError extends Error {}

async function loadPhoto(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (bitmap) return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = reject;
      image.src = url;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function prepareAuditPhoto(file: File): Promise<File> {
  if (supportedPhotoTypes.includes(file.type) && file.size > 0 && file.size <= maxPhotoBytes) return file;
  try {
    const image = await loadPhoto(file);
    try {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("Image canvas unavailable");
      for (const [size, quality] of [[2048, 0.84], [1536, 0.76], [1024, 0.68]]) {
        const scale = Math.min(1, size / Math.max(image.width, image.height));
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
        const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
        if (jpeg && jpeg.size <= maxPhotoBytes) {
          const basename = file.name.replace(/\.[^.]+$/, "").slice(0, 240) || "photo";
          return new File([jpeg], `${basename}.jpg`, { type: "image/jpeg" });
        }
      }
      throw new Error("Image encoding failed");
    } finally {
      image.release();
    }
  } catch {
    throw new AuditPhotoError("Не удалось подготовить фото. Выберите JPEG, PNG или WebP.");
  }
}

export function auditFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
    reader.onerror = () => reject(new AuditPhotoError("Не удалось прочитать файл. Выберите его заново."));
    reader.readAsDataURL(file);
  });
}
