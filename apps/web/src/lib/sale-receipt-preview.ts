import { apiFetchBlob } from './api';

const MAX_PDF_BYTES = 10 * 1024 * 1024;

/** Call directly from the click handler, before any await, to retain popup activation. */
export async function openSaleReceiptPdf(saleId: string): Promise<void> {
  if (
    typeof saleId !== 'string' ||
    saleId.length === 0 ||
    saleId.length > 200 ||
    saleId === '.' ||
    saleId === '..' ||
    /\s/u.test(saleId) ||
    Array.from(saleId).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  ) {
    throw new Error('El identificador de la venta no es valido.');
  }

  let encodedId: string;
  try {
    encodedId = encodeURIComponent(saleId);
  } catch (cause) {
    throw new Error('El identificador de la venta no es valido.', { cause });
  }

  return openAuthenticatedPdf(`/sales/${encodedId}/receipt-pdf`);
}

export async function openThermalPrinterTestPdf(): Promise<void> {
  return openAuthenticatedPdf('/settings/thermal-printer/test-pdf');
}

/** Only report routes constructed by the UI; never accept arbitrary authenticated URLs. */
export async function openReportPdf(endpoint: string): Promise<void> {
  if (!/^\/reports\/(?:operational\/pdf|daily\/\d{4}-\d{2}-\d{2}\/pdf|daily-closures\/[A-Za-z0-9_-]{1,200}\/pdf)$/.test(endpoint)) {
    throw new Error('La ruta del reporte PDF no es válida.');
  }
  return openAuthenticatedPdf(endpoint);
}

async function openAuthenticatedPdf(endpoint: string): Promise<void> {
  if (typeof window === 'undefined') {
    throw new Error('El recibo PDF solo se puede abrir desde el navegador.');
  }

  let preview: Window | null = null;
  let objectUrl: string | null = null;
  let closePoll: number | undefined;
  const release = () => {
    if (closePoll !== undefined) {
      window.clearInterval(closePoll);
      closePoll = undefined;
    }
    if (objectUrl !== null) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  };

  try {
    // The noopener feature returns no handle in browsers; detach the blank tab ourselves.
    preview = window.open('about:blank', '_blank');
    if (!preview || preview.closed) {
      throw new Error('El navegador bloqueo la ventana del recibo. Permite las ventanas emergentes e intenta de nuevo.');
    }
    preview.opener = null;
    if (preview.opener !== null) {
      throw new Error('No se pudo abrir una ventana segura para el recibo.');
    }

    const blob = await apiFetchBlob(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/pdf' },
    });
    if (!(blob instanceof Blob) || blob.type.split(';')[0]?.trim().toLowerCase() !== 'application/pdf') {
      throw new Error('El servidor no devolvio un recibo PDF valido.');
    }
    if (blob.size === 0 || blob.size > MAX_PDF_BYTES) {
      throw new Error('El recibo PDF esta vacio o supera el limite de 10 MiB.');
    }
    if (await blob.slice(0, 5).text() !== '%PDF-') {
      throw new Error('El contenido del recibo no es un PDF valido.');
    }
    if (preview.closed) {
      throw new Error('La ventana del recibo se cerro antes de cargar el PDF.');
    }

    objectUrl = URL.createObjectURL(blob);
    // Keep bytes available for native PDF viewing/printing until the tab is closed.
    closePoll = window.setInterval(() => {
      if (preview?.closed) release();
    }, 1000);
    preview.location.replace(objectUrl);
  } catch (cause) {
    release();
    try {
      preview?.close();
    } catch {
      // A browser cleanup failure must not mask the original request/viewer error.
    }
    const detail = cause instanceof Error ? ` ${cause.message}` : '';
    throw new Error(`No se pudo abrir el PDF del recibo.${detail}`, { cause });
  }
}
