import { NextResponse } from 'next/server';
import { requireOperator } from '@/lib/operator';
import { readDocument, recordDownload } from '@/lib/queries/documents';

export const dynamic = 'force-dynamic';

/**
 * Hand a filed document back.
 *
 * ALWAYS AN ATTACHMENT, whatever it is. A PDF rendered inline runs in the origin of
 * this console, where the operator holds a live session — so a crafted "scan" handed in
 * by a provider would be a script with the operator's cookie. `Content-Disposition:
 * attachment` plus `nosniff` (set globally in next.config.ts) means the browser saves
 * it rather than running it. There is deliberately no inline preview.
 *
 * The content type is the one recorded at upload and checked against the accepted list
 * there, never one derived from the filename at serve time.
 *
 * Opening a document is audited separately from listing one, which is the whole point
 * of § 3.8's read log: "who looked at this household's information" has to be
 * answerable, and loading an index is not the same as opening a Live Scan result.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ documentId: string }> },
) {
  const { ctx } = await requireOperator();
  const { documentId } = await params;

  const doc = await readDocument(documentId);
  if (!doc) {
    /*
     * HTML, NOT JSON, BECAUSE THIS IS A NAVIGATION AND NOT AN API CALL.
     *
     * Document links in `components/Documents.tsx` are plain anchors in the page, so
     * clicking one whose bytes were dropped by `redactDocument` took the operator's tab
     * to `{"error":"No such document, or it was redacted."}` on a blank white page —
     * no console chrome, no nav, no way back but the browser's own button. It is the one
     * genuine dead end left in the application.
     *
     * It also read as a fault rather than as a correct refusal. An operator who has just
     * clicked a document and been handed a JSON blob cannot tell whether the file is
     * gone or the console is broken, and "or it was redacted" leaves both open.
     *
     * So: the same shape as `not-found.tsx` — say which of the two it is, say what
     * survives a redaction, and offer a way back. Served as a 404 still, because that is
     * what it is.
     */
    const body = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>That document is not here</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center;
         justify-content:center; background:#f7f7f5; color:#16181d;
         font:15px/1.6 ui-sans-serif, system-ui, -apple-system, sans-serif; padding:1rem }
  .card { background:#fff; border:1px solid #e3e3e0; border-radius:12px;
          padding:1.5rem; max-width:30rem }
  h1 { font-size:1rem; margin:0 0 .5rem }
  p { margin:.5rem 0; font-size:.8125rem; color:#4a4f5a }
  a { color:#16181d }
</style></head>
<body><div class="card">
  <h1>That document is not here</h1>
  <p>It was redacted, or the record was filed against a different subject.</p>
  <p>A redacted document keeps its row: the filing, who filed it and its SHA-256 are
     still on the record it belongs to. What is gone is the file itself.</p>
  <p><a href="/today">Back to Today</a></p>
</div></body></html>`;
    return new NextResponse(body, {
      status: 404,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  await recordDownload(ctx, documentId);

  // A filename reaches a header here, so quotes and newlines come out of it first:
  // a response header is not a place a provider gets to write CRLF.
  const safe = doc.filename.replace(/["\\\r\n]/g, '_');

  return new NextResponse(new Uint8Array(doc.bytes), {
    headers: {
      'content-type': doc.contentType,
      'content-disposition': `attachment; filename="${safe}"`,
      'content-length': String(doc.bytes.length),
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store, max-age=0',
      // So anyone holding a copy can confirm it is the one the record means.
      'x-document-sha256': doc.sha256Hex,
    },
  });
}
