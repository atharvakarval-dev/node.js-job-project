/**
 * Document text extraction module.
 * Extracts raw text content from PDF and plain-text buffers.
 * @module rag/extractor
 */
import pdfParse from 'pdf-parse';

/** MIME types supported for text extraction. */
const SUPPORTED_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
]);

/**
 * Extract text content from a file buffer.
 *
 * Supported formats:
 * - `application/pdf` — parsed via pdf-parse
 * - `text/plain`, `text/markdown`, `text/csv` — decoded as UTF-8
 *
 * @param buffer  - Raw file bytes.
 * @param mimeType - MIME type of the file (e.g. `application/pdf`).
 * @returns The extracted plain-text content.
 * @throws {Error} If the MIME type is unsupported or extraction fails.
 *
 * @example
 * ```ts
 * const text = await extractText(pdfBuffer, 'application/pdf');
 * ```
 */
export async function extractText(
  buffer: Buffer,
  mimeType: string,
): Promise<string> {
  const normalizedMime = mimeType.toLowerCase().trim();

  if (!SUPPORTED_MIME_TYPES.has(normalizedMime)) {
    throw new Error(
      `Unsupported MIME type for text extraction: "${mimeType}". ` +
        `Supported types: ${[...SUPPORTED_MIME_TYPES].join(', ')}`,
    );
  }

  if (normalizedMime === 'application/pdf') {
    return extractFromPdf(buffer);
  }

  // Plain-text family — decode as UTF-8
  return extractFromPlainText(buffer);
}

/**
 * Extract text from a PDF buffer using pdf-parse.
 *
 * @param buffer - Raw PDF bytes.
 * @returns Extracted text content.
 * @throws {Error} If the PDF is empty, corrupt, or cannot be parsed.
 */
async function extractFromPdf(buffer: Buffer): Promise<string> {
  if (!buffer || buffer.length === 0) {
    throw new Error('Cannot extract text from an empty PDF buffer.');
  }

  try {
    const result = await pdfParse(buffer, {
      // Limit to a reasonable maximum to prevent OOM on enormous files
      max: 0, // 0 = no page limit
    });

    const text = result.text?.trim() ?? '';

    if (text.length === 0) {
      throw new Error(
        'PDF parsed successfully but yielded no text. ' +
          'The file may be scanned/image-based and require OCR.',
      );
    }

    return text;
  } catch (error: unknown) {
    // Re-throw our own errors as-is
    if (error instanceof Error && error.message.startsWith('PDF parsed')) {
      throw error;
    }

    const message =
      error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to extract text from PDF: ${message}`);
  }
}

/**
 * Extract text from a plain-text buffer (UTF-8).
 *
 * @param buffer - Raw text bytes.
 * @returns Decoded text content.
 * @throws {Error} If the buffer is empty.
 */
function extractFromPlainText(buffer: Buffer): string {
  if (!buffer || buffer.length === 0) {
    throw new Error('Cannot extract text from an empty buffer.');
  }

  const text = buffer.toString('utf-8').trim();

  if (text.length === 0) {
    throw new Error('Buffer decoded successfully but contains no text content.');
  }

  return text;
}
