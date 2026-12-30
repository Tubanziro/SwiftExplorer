export const MAX_PDF_PREVIEW_BYTES = 200 * 1024 * 1024;

/**
 * Turns a PDF into a blob URL for an iframe. The blob is typed as PDF whatever the file contains,
 * so a web page named `.pdf` can never run inside the app. Returns null if it is not a PDF.
 */
export async function createPdfBlobUrl(src: string): Promise<string | null> {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  // Readers accept some leading junk before the signature
  const head = await blob.slice(0, 1024).text();
  if (!head.includes("%PDF-")) return null;
  return URL.createObjectURL(blob.slice(0, blob.size, "application/pdf"));
}
