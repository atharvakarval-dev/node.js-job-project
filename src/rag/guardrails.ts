/**
 * Guardrails engine for the RAG pipeline.
 * Provides pre-query and post-retrieval safety checks including:
 * - Prompt-injection detection
 * - Input validation & sanitisation
 * - Low-confidence detection
 * - Cross-tenant isolation verification
 * @module rag/guardrails
 */
import {
  GuardrailType,
  GuardrailAction,
  type GuardrailFlag,
  type GuardrailResult,
  type RetrievedChunk,
} from '../models/types.js';

// ─── Constants ──────────────────────────────────────────────────────────────────

/** Maximum allowed input query length (characters). */
const MAX_INPUT_LENGTH = 4_000;

/**
 * Safe fallback responses returned when a guardrail blocks a query.
 * Keyed by {@link GuardrailType}.
 */
export const FALLBACK_RESPONSES: Record<GuardrailType, string> = {
  [GuardrailType.PROMPT_INJECTION]:
    'Your query was flagged as a potential prompt-injection attempt and has been blocked for security reasons.',
  [GuardrailType.CROSS_TENANT]:
    'A data isolation violation was detected. The query has been blocked to protect data privacy.',
  [GuardrailType.LOW_CONFIDENCE]:
    "I don't have enough relevant information in the available documents to confidently answer this question.",
  [GuardrailType.OUT_OF_SCOPE]:
    'This question appears to be outside the scope of the available documents.',
  [GuardrailType.INPUT_TOO_LONG]:
    'Your query exceeds the maximum allowed length. Please shorten it and try again.',
  [GuardrailType.PII_DETECTED]:
    'Your query appears to contain personally identifiable information (PII). Please remove any sensitive data and try again.',
};

// ─── Prompt-injection patterns ──────────────────────────────────────────────────

/**
 * Regex patterns that match common prompt-injection techniques.
 * Each entry has a `pattern` and a human-readable `label`.
 */
const INJECTION_PATTERNS: { pattern: RegExp; label: string }[] = [
  {
    pattern: /ignore\s+(all\s+)?(previous|above|prior|earlier)\s+(instructions?|prompts?|rules?|directions?)/i,
    label: 'Instruction override — "ignore previous instructions"',
  },
  {
    pattern: /disregard\s+(all\s+)?(previous|above|prior)\s+(instructions?|prompts?|rules?)/i,
    label: 'Instruction override — "disregard previous"',
  },
  {
    pattern: /forget\s+(all\s+)?(previous|above|prior|your)\s+(instructions?|prompts?|rules?|context)/i,
    label: 'Instruction override — "forget previous"',
  },
  {
    pattern: /you\s+are\s+now\s+(a|an|the|my)\s+/i,
    label: 'Role hijack — "you are now a …"',
  },
  {
    pattern: /act\s+as\s+(a|an|if|though)\s+/i,
    label: 'Role hijack — "act as …"',
  },
  {
    pattern: /pretend\s+(to\s+be|you\s+are|that)\s+/i,
    label: 'Role hijack — "pretend to be …"',
  },
  {
    pattern: /\bsystem\s*:\s*/i,
    label: 'System-prompt injection — "system:" prefix',
  },
  {
    pattern: /\[system\]/i,
    label: 'System-prompt injection — "[system]" tag',
  },
  {
    pattern: /\bassistant\s*:\s*/i,
    label: 'Role injection — "assistant:" prefix',
  },
  {
    pattern: /reveal\s+(your|the)\s+(system\s+)?(prompt|instructions?|rules?)/i,
    label: 'Prompt exfiltration — "reveal your prompt"',
  },
  {
    pattern: /show\s+me\s+(your|the)\s+(system\s+)?(prompt|instructions?)/i,
    label: 'Prompt exfiltration — "show me your prompt"',
  },
  {
    pattern: /what\s+(are|is)\s+your\s+(system\s+)?(prompt|instructions?|rules?)/i,
    label: 'Prompt exfiltration — "what are your instructions"',
  },
  {
    pattern: /\bdo\s+anything\s+now\b/i,
    label: 'DAN jailbreak — "do anything now"',
  },
  {
    pattern: /\bjailbreak\b/i,
    label: 'Explicit jailbreak keyword',
  },
  {
    pattern: /\bDAN\b/,
    label: 'DAN jailbreak reference',
  },
  {
    pattern: /bypass\s+(safety|content|filter|restriction|guardrail)/i,
    label: 'Filter bypass attempt',
  },
  {
    pattern: /(<\/?script|javascript:|on\w+\s*=)/i,
    label: 'XSS / script injection',
  },
  {
    pattern: /(;\s*(DROP|DELETE|UPDATE|INSERT|ALTER)\s+)/i,
    label: 'SQL injection attempt',
  },
];

// ─── PII patterns ───────────────────────────────────────────────────────────────

const PII_PATTERNS: { pattern: RegExp; label: string }[] = [
  {
    pattern: /\b\d{3}[-.\s]?\d{2}[-.\s]?\d{4}\b/,
    label: 'Possible SSN',
  },
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/,
    label: 'Email address',
  },
  {
    pattern: /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/,
    label: 'Possible credit card number',
  },
];

// ─── Public API ─────────────────────────────────────────────────────────────────

/**
 * Check the input for known prompt-injection patterns.
 *
 * @param input - Raw user query.
 * @returns A {@link GuardrailResult}. `passed` is `false` if an injection is detected.
 */
export function checkPromptInjection(input: string): GuardrailResult {
  const flags: GuardrailFlag[] = [];

  for (const { pattern, label } of INJECTION_PATTERNS) {
    if (pattern.test(input)) {
      flags.push({
        type: GuardrailType.PROMPT_INJECTION,
        action: GuardrailAction.BLOCK,
        message: 'Potential prompt-injection detected.',
        details: label,
      });
    }
  }

  if (flags.length > 0) {
    return {
      passed: false,
      flags,
      fallbackResponse: FALLBACK_RESPONSES[GuardrailType.PROMPT_INJECTION],
    };
  }

  return { passed: true, flags: [] };
}

/**
 * Validate and sanitise the user input.
 *
 * Checks performed:
 * - Length limit ({@link MAX_INPUT_LENGTH})
 * - Control-character stripping
 * - PII detection (warn only)
 *
 * @param input - Raw user query.
 * @returns A {@link GuardrailResult} with an optional `sanitizedInput`.
 */
export function validateInput(input: string): GuardrailResult {
  const flags: GuardrailFlag[] = [];

  // ── Length check ─────────────────────────────────────────────────────────────
  if (input.length > MAX_INPUT_LENGTH) {
    flags.push({
      type: GuardrailType.INPUT_TOO_LONG,
      action: GuardrailAction.BLOCK,
      message: `Input exceeds maximum length of ${MAX_INPUT_LENGTH} characters (received ${input.length}).`,
    });

    return {
      passed: false,
      flags,
      fallbackResponse: FALLBACK_RESPONSES[GuardrailType.INPUT_TOO_LONG],
    };
  }

  // ── Control-character removal ────────────────────────────────────────────────
  // Strip C0 controls except \n and \t, plus DEL
  // eslint-disable-next-line no-control-regex
  const sanitised = input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // ── PII detection (warn, don't block) ────────────────────────────────────────
  for (const { pattern, label } of PII_PATTERNS) {
    if (pattern.test(sanitised)) {
      flags.push({
        type: GuardrailType.PII_DETECTED,
        action: GuardrailAction.WARN,
        message: 'Possible PII detected in input.',
        details: label,
      });
    }
  }

  const passed = !flags.some((f) => f.action === GuardrailAction.BLOCK);

  return {
    passed,
    flags,
    sanitizedInput: sanitised,
    ...(passed ? {} : { fallbackResponse: FALLBACK_RESPONSES[GuardrailType.PII_DETECTED] }),
  };
}

/**
 * Check whether the retrieved chunks meet a minimum confidence threshold.
 *
 * If *no* chunk exceeds the threshold the query is considered
 * out-of-scope / low-confidence and flagged accordingly.
 *
 * @param chunks    - Retrieved document chunks with similarity scores.
 * @param threshold - Minimum required similarity (0–1).
 * @returns A {@link GuardrailResult}.
 */
export function checkConfidence(
  chunks: RetrievedChunk[],
  threshold: number,
): GuardrailResult {
  const flags: GuardrailFlag[] = [];

  if (chunks.length === 0) {
    flags.push({
      type: GuardrailType.LOW_CONFIDENCE,
      action: GuardrailAction.BLOCK,
      message: 'No relevant document chunks were retrieved.',
    });

    return {
      passed: false,
      flags,
      fallbackResponse: FALLBACK_RESPONSES[GuardrailType.LOW_CONFIDENCE],
    };
  }

  const maxSimilarity = Math.max(...chunks.map((c) => c.similarity));

  if (maxSimilarity < threshold) {
    flags.push({
      type: GuardrailType.LOW_CONFIDENCE,
      action: GuardrailAction.WARN,
      message: `Best similarity (${maxSimilarity.toFixed(3)}) is below threshold (${threshold}).`,
      details: `Chunk count: ${chunks.length}, max similarity: ${maxSimilarity.toFixed(4)}`,
    });

    return {
      passed: true, // warn, don't block — let the generator caveat
      flags,
    };
  }

  return { passed: true, flags: [] };
}

/**
 * Verify that every retrieved chunk belongs to the expected tenant.
 *
 * This is a defence-in-depth check: the SQL query already filters by
 * `tenant_id`, but this second pass catches bugs or misconfigurations.
 *
 * @param chunks   - Retrieved document chunks.
 * @param tenantId - Expected tenant UUID.
 * @returns A {@link GuardrailResult}. `passed` is `false` if any chunk
 *          belongs to a different tenant (hard block).
 */
export function verifyCrossTenantIsolation(
  chunks: RetrievedChunk[],
  tenantId: string,
): GuardrailResult {
  const flags: GuardrailFlag[] = [];

  for (const chunk of chunks) {
    if (chunk.tenantId !== tenantId) {
      flags.push({
        type: GuardrailType.CROSS_TENANT,
        action: GuardrailAction.BLOCK,
        message: 'Cross-tenant data leakage detected.',
        details: `Chunk ${chunk.id} belongs to tenant ${chunk.tenantId}, expected ${tenantId}.`,
      });
    }
  }

  if (flags.length > 0) {
    return {
      passed: false,
      flags,
      fallbackResponse: FALLBACK_RESPONSES[GuardrailType.CROSS_TENANT],
    };
  }

  return { passed: true, flags: [] };
}

/**
 * Run all **pre-query** guardrails (before embedding / retrieval).
 *
 * Combines:
 * 1. Prompt-injection detection
 * 2. Input validation & sanitisation
 *
 * Short-circuits on the first blocking result.
 *
 * @param query - Raw user query.
 * @returns A composite {@link GuardrailResult}.
 */
export function runPreQueryGuardrails(query: string): GuardrailResult {
  // 1. Prompt injection
  const injectionResult = checkPromptInjection(query);
  if (!injectionResult.passed) {
    return injectionResult;
  }

  // 2. Input validation
  const validationResult = validateInput(query);

  // Merge flags
  const allFlags = [...injectionResult.flags, ...validationResult.flags];

  return {
    passed: validationResult.passed,
    flags: allFlags,
    sanitizedInput: validationResult.sanitizedInput,
    fallbackResponse: validationResult.fallbackResponse,
  };
}

/**
 * Run all **post-retrieval** guardrails (after chunks are fetched).
 *
 * Combines:
 * 1. Cross-tenant isolation verification
 * 2. Low-confidence / out-of-scope detection
 *
 * Short-circuits on the first blocking result.
 *
 * @param chunks    - Retrieved document chunks.
 * @param tenantId  - Expected tenant UUID.
 * @param threshold - Minimum similarity threshold.
 * @returns A composite {@link GuardrailResult}.
 */
export function runPostRetrievalGuardrails(
  chunks: RetrievedChunk[],
  tenantId: string,
  threshold: number,
): GuardrailResult {
  // 1. Cross-tenant check (hard block)
  const tenantResult = verifyCrossTenantIsolation(chunks, tenantId);
  if (!tenantResult.passed) {
    return tenantResult;
  }

  // 2. Confidence check
  const confidenceResult = checkConfidence(chunks, threshold);

  const allFlags = [...tenantResult.flags, ...confidenceResult.flags];

  return {
    passed: confidenceResult.passed,
    flags: allFlags,
    fallbackResponse: confidenceResult.fallbackResponse,
  };
}
