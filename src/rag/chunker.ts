/**
 * Recursive text chunking module.
 * Splits text into semantically meaningful chunks with configurable size
 * and overlap, preserving character-offset metadata.
 * @module rag/chunker
 */
import { config } from '../config/index.js';
import type { Chunk, ChunkMetadata } from '../models/types.js';

/**
 * Separator hierarchy used by the recursive splitter.
 * We try the most meaningful separator first (paragraphs) and fall back to
 * smaller units until we can fit the text within the target chunk size.
 */
const SEPARATORS: string[] = [
  '\n\n',  // paragraph break
  '\n',    // newline
  '. ',    // sentence boundary
  '! ',    // sentence boundary
  '? ',    // sentence boundary
  '; ',    // clause boundary
  ', ',    // phrase boundary
  ' ',     // word boundary
  '',      // character-level fallback
];

/**
 * Split text into overlapping chunks of bounded size.
 *
 * The algorithm tries to split on the most semantically meaningful
 * separator (paragraphs first, then newlines, sentences, words) and
 * falls back to character-level splitting only as a last resort.
 *
 * Each returned {@link Chunk} includes:
 * - `content`  — the chunk text
 * - `index`    — zero-based ordinal within the document
 * - `metadata` — `{ startChar, endChar }` character offsets into the original text
 *
 * @param text         - Source text to chunk.
 * @param chunkSize    - Maximum characters per chunk (default: `config.rag.chunkSize`).
 * @param chunkOverlap - Overlap in characters between consecutive chunks (default: `config.rag.chunkOverlap`).
 * @returns An array of {@link Chunk} objects.
 *
 * @example
 * ```ts
 * const chunks = chunkText(documentText);
 * chunks.forEach(c => console.log(c.index, c.content.length));
 * ```
 */
export function chunkText(
  text: string,
  chunkSize: number = config.rag.chunkSize,
  chunkOverlap: number = config.rag.chunkOverlap,
): Chunk[] {
  if (!text || text.trim().length === 0) {
    return [];
  }

  if (chunkOverlap >= chunkSize) {
    throw new Error(
      `chunkOverlap (${chunkOverlap}) must be less than chunkSize (${chunkSize}).`,
    );
  }

  const rawPieces = recursiveSplit(text, chunkSize, SEPARATORS);

  // Merge tiny pieces that are below half the target chunk size
  const merged = mergePieces(rawPieces, chunkSize);

  // Apply overlap and build final Chunk objects with metadata
  return buildChunksWithOverlap(merged, text, chunkOverlap);
}

// ─── Internal helpers ───────────────────────────────────────────────────────────

/**
 * Recursively split `text` using the first separator that produces pieces
 * shorter than `maxLen`.  Falls through the separator hierarchy until the
 * text fits or we run out of separators.
 */
function recursiveSplit(
  text: string,
  maxLen: number,
  separators: string[],
): string[] {
  // Base case — text already fits
  if (text.length <= maxLen) {
    return [text];
  }

  // Try each separator in priority order
  for (let i = 0; i < separators.length; i++) {
    const sep = separators[i];
    if (sep === undefined) continue;

    // Skip separators that don't appear in the text
    if (sep !== '' && !text.includes(sep)) {
      continue;
    }

    const parts =
      sep === '' ? splitByCharLimit(text, maxLen) : text.split(sep);

    const result: string[] = [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.length === 0) continue;

      if (trimmed.length <= maxLen) {
        result.push(trimmed);
      } else {
        // Piece is still too large — recurse with remaining separators
        const subPieces = recursiveSplit(
          trimmed,
          maxLen,
          separators.slice(i + 1),
        );
        result.push(...subPieces);
      }
    }

    if (result.length > 0) {
      return result;
    }
  }

  // Ultimate fallback: hard character split
  return splitByCharLimit(text, maxLen);
}

/**
 * Hard-split `text` into pieces of at most `maxLen` characters.
 */
function splitByCharLimit(text: string, maxLen: number): string[] {
  const pieces: string[] = [];
  for (let i = 0; i < text.length; i += maxLen) {
    pieces.push(text.slice(i, i + maxLen));
  }
  return pieces;
}

/**
 * Merge adjacent small pieces so that no chunk is unnecessarily tiny.
 * Pieces are combined as long as the result stays within `maxLen`.
 */
function mergePieces(pieces: string[], maxLen: number): string[] {
  const merged: string[] = [];
  let current = '';

  for (const piece of pieces) {
    if (current.length === 0) {
      current = piece;
      continue;
    }

    const combined = current + '\n' + piece;
    if (combined.length <= maxLen) {
      current = combined;
    } else {
      merged.push(current);
      current = piece;
    }
  }

  if (current.length > 0) {
    merged.push(current);
  }

  return merged;
}

/**
 * Build final {@link Chunk} objects from merged pieces, applying overlap
 * and computing character-offset metadata against the original text.
 */
function buildChunksWithOverlap(
  pieces: string[],
  originalText: string,
  overlapChars: number,
): Chunk[] {
  if (pieces.length === 0) return [];

  const chunks: Chunk[] = [];
  let searchFrom = 0;

  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i] ?? '';
    let content = piece;

    // For chunks after the first, prepend overlap from the previous chunk
    if (i > 0 && overlapChars > 0) {
      const prevContent = pieces[i - 1] ?? '';
      const overlapText = prevContent.slice(-overlapChars);
      content = overlapText + '\n' + content;
    }

    // Locate this chunk's content in the original text for metadata
    const startChar = findStartChar(originalText, piece, searchFrom);
    const endChar = startChar + piece.length;
    searchFrom = startChar + 1;

    const metadata: ChunkMetadata = {
      startChar,
      endChar,
    };

    chunks.push({
      content,
      index: i,
      metadata,
    });
  }

  return chunks;
}

/**
 * Find the start character position of `piece` in `text`, starting from
 * `searchFrom`. Falls back to 0 if not found (e.g. due to whitespace
 * normalisation during splitting).
 */
function findStartChar(
  text: string,
  piece: string,
  searchFrom: number,
): number {
  // Try exact match first
  const idx = text.indexOf(piece, searchFrom);
  if (idx !== -1) return idx;

  // Fallback: try matching the first 50 characters
  const prefix = piece.slice(0, 50);
  const idxPrefix = text.indexOf(prefix, searchFrom);
  if (idxPrefix !== -1) return idxPrefix;

  // Last resort: return the search position
  return searchFrom;
}
