/**
 * Saca el texto de un PDF digital, página por página y renglón por renglón, dentro del teléfono
 * (pdf.js va incluido en vendor/pdfjs: no se sube el archivo a ningún lado y funciona sin internet).
 */

const PDFJS_URL = new URL('../vendor/pdfjs/pdf.min.mjs', import.meta.url).href;
const WORKER_URL = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

let pdfjsPromise = null;
function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(PDFJS_URL).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = WORKER_URL;
      return lib;
    }).catch((err) => {
      pdfjsPromise = null; // que se pueda reintentar
      throw err;
    });
  }
  return pdfjsPromise;
}

/**
 * Junta los pedazos de texto de una página en renglones: mismo alto (y) = mismo renglón,
 * ordenados de izquierda a derecha. `items` son los de pdf.js (str, transform[4]=x, transform[5]=y).
 */
export function groupItemsIntoLines(items) {
  const pieces = (items || [])
    .filter((it) => it && typeof it.str === 'string' && it.str.trim())
    .map((it) => ({
      str: it.str,
      x: it.transform ? it.transform[4] : 0,
      y: it.transform ? it.transform[5] : 0,
      w: it.width || 0,
      h: Math.abs(it.height || (it.transform ? it.transform[3] : 0) || 8),
    }));
  // De arriba hacia abajo (en PDF la y crece hacia arriba)
  pieces.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const p of pieces) {
    const tol = Math.max(2, Math.min(p.h, 14) * 0.45);
    const row = rows.find((r) => Math.abs(r.y - p.y) <= tol);
    if (row) row.items.push(p);
    else rows.push({ y: p.y, items: [p] });
  }
  rows.sort((a, b) => b.y - a.y);
  const out = [];
  for (const r of rows) {
    r.items.sort((a, b) => a.x - b.x);
    let text = '';
    let lastEnd = null;
    let lastStr = '';
    for (const it of r.items) {
      if (lastEnd === null) text = it.str;
      else {
        const gap = it.x - lastEnd;
        const prevIsNumber = NUMBERISH.test(lastStr.trim());
        const nextIsWord = /^\s*\p{L}/u.test(it.str);
        // Dos tablas lado a lado (o el menú de un informe con diseño): después de una cifra, un hueco
        // y luego texto = otro renglón. Lo mismo con un hueco muy grande entre dos textos.
        if (nextIsWord && ((prevIsNumber && gap > 18) || (!prevIsNumber && gap > 70 && !NUMBERISH.test(it.str.trim())))) {
          out.push(text);
          text = it.str;
        } else {
          // Pedazos pegados (misma palabra partida) van sin espacio; si hay hueco, con espacio
          text += gap > 1 || /\s$/.test(text) || /^\s/.test(it.str) ? ` ${it.str}` : it.str;
        }
      }
      lastEnd = it.x + it.w;
      lastStr = it.str;
    }
    out.push(text);
  }
  return out.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

const NUMBERISH = /^[($-]*\$?\s*\(?[\d.,]+\)?$|^[-—–]$/;

/**
 * Lee un PDF (ArrayBuffer/Uint8Array). Devuelve { pages: [{ num, lines }], pageCount, textChars }.
 * onProgress(pagina, total) se llama al terminar cada página.
 */
export async function extractPdfText(data, { onProgress, maxPages = 400 } = {}) {
  const lib = await loadPdfJs();
  const task = lib.getDocument({
    data: data instanceof Uint8Array ? data : new Uint8Array(data),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: false,
  });
  const doc = await task.promise;
  const pageCount = doc.numPages;
  const total = Math.min(pageCount, maxPages);
  const pages = [];
  let textChars = 0;
  try {
    for (let n = 1; n <= total; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const lines = groupItemsIntoLines(content.items);
      textChars += lines.reduce((s, l) => s + l.length, 0);
      pages.push({ num: n, lines });
      page.cleanup();
      if (onProgress) onProgress(n, total);
    }
  } finally {
    task.destroy();
  }
  return { pages, pageCount, readPages: total, textChars };
}
