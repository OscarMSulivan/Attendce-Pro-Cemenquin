import type { CompanyFormatKey, CompanyFormatTemplateMeta } from '../types/portal';

let cachedFormats: Record<string, CompanyFormatTemplateMeta> | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 30_000;

export const CompanyFormatsService = {
  async list(force = false): Promise<Record<string, CompanyFormatTemplateMeta>> {
    if (!force && cachedFormats && Date.now() - cachedAt < CACHE_TTL_MS) {
      return cachedFormats;
    }
    try {
      const res = await fetch('/api/company-formats');
      if (!res.ok) return cachedFormats || {};
      const data = await res.json();
      if (data?.ok && data.formats && typeof data.formats === 'object') {
        cachedFormats = data.formats as Record<string, CompanyFormatTemplateMeta>;
        cachedAt = Date.now();
        return cachedFormats;
      }
      return cachedFormats || {};
    } catch {
      return cachedFormats || {};
    }
  },

  invalidateCache(): void {
    cachedFormats = null;
    cachedAt = 0;
  },

  async upload(
    key: CompanyFormatKey,
    file: File
  ): Promise<{ ok: boolean; format?: CompanyFormatTemplateMeta; error?: string }> {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
      reader.readAsDataURL(file);
    });

    const res = await fetch(`/api/company-formats/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataBase64,
      }),
    });
    const data = await res.json();
    if (res.ok && data?.ok) {
      this.invalidateCache();
      return { ok: true, format: data.format };
    }
    return { ok: false, error: data?.error || 'No se pudo subir el formato.' };
  },

  async remove(key: CompanyFormatKey): Promise<{ ok: boolean; error?: string }> {
    const res = await fetch(`/api/company-formats/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (res.ok && data?.ok) {
      this.invalidateCache();
      return { ok: true };
    }
    return { ok: false, error: data?.error || 'No se pudo eliminar el formato.' };
  },

  getDownloadUrl(key: CompanyFormatKey): string {
    return `/api/company-formats/${encodeURIComponent(key)}/download`;
  },

  triggerDownload(key: CompanyFormatKey, fileName?: string): void {
    const a = document.createElement('a');
    a.href = this.getDownloadUrl(key);
    if (fileName) a.download = fileName;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  },
};
