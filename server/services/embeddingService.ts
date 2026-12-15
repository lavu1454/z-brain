import { GoogleGenAI } from '@google/genai';
import { BLUEPRINT_LIMITS } from '../../shared/types.ts';
import { getServerConfig } from '../config.ts';

export class EmbeddingServiceError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'EmbeddingServiceError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface EmbeddingBatchResult {
  vectors: number[][];
  model: string;
  dimensions: number;
}

export type EmbedTextsFn = (texts: string[]) => Promise<EmbeddingBatchResult>;

let cachedClient: GoogleGenAI | null = null;

function getGenAIClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new EmbeddingServiceError(
      503,
      'EMBEDDING_UNAVAILABLE',
      'Gemini API key is not configured on the server. Embedding generation cannot run.',
      false
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
        timeout: 20_000,
      },
    });
  }
  return cachedClient;
}

function classifyGeminiError(err: unknown): EmbeddingServiceError {
  if (err instanceof EmbeddingServiceError) {
    return err;
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();
  const statusMatch = rawMessage.match(/\b(429|503|500|403|401|400)\b/);
  const statusNum = statusMatch ? Number(statusMatch[1]) : 0;

  if (
    statusNum === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  ) {
    return new EmbeddingServiceError(
      429,
      'GEMINI_QUOTA_EXCEEDED',
      'Gemini free-tier embedding quota or rate limit was reached. Please wait a moment and retry processing.',
      true
    );
  }

  if (statusNum === 401 || statusNum === 403 || lower.includes('api key')) {
    return new EmbeddingServiceError(
      503,
      'EMBEDDING_AUTH_ERROR',
      'Server Gemini API credentials were rejected. Please check the server GEMINI_API_KEY secret.',
      false
    );
  }

  if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out')) {
    return new EmbeddingServiceError(
      503,
      'EMBEDDING_TIMEOUT',
      'Embedding generation timed out while contacting Gemini. You can safely retry processing.',
      true
    );
  }

  return new EmbeddingServiceError(
    503,
    'EMBEDDING_UNAVAILABLE',
    `Gemini embedding service is temporarily unavailable (${rawMessage.slice(0, 140)}). You can safely retry processing.`,
    true
  );
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function embedSingleBatch(
  ai: GoogleGenAI,
  model: string,
  batch: string[],
  dimensions: number
): Promise<number[][]> {
  const maxAttempts = 3;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await ai.models.embedContent({
        model,
        contents: batch.map((text) => ({ role: 'user', parts: [{ text }] })),
        config: {
          outputDimensionality: dimensions,
        },
      });

      const embeddings = response.embeddings ?? [];
      if (embeddings.length !== batch.length) {
        throw new EmbeddingServiceError(
          503,
          'EMBEDDING_COUNT_MISMATCH',
          `Expected ${batch.length} embeddings from ${model}, received ${embeddings.length}.`,
          true
        );
      }

      const vectors: number[][] = [];
      for (const emb of embeddings) {
        const vals = emb.values ?? [];
        if (vals.length !== dimensions) {
          throw new EmbeddingServiceError(
            503,
            'EMBEDDING_DIMENSION_MISMATCH',
            `Expected ${dimensions}-dimensional embedding from ${model}, received ${vals.length}.`,
            false
          );
        }
        // Normalize finite numeric values cleanly for Firestore storage
        const clean = vals.map((v) => (Number.isFinite(v) ? Number(v) : 0));
        vectors.push(clean);
      }
      return vectors;
    } catch (err) {
      lastErr = err;
      const mapped = classifyGeminiError(err);
      if (!mapped.retryable || attempt === maxAttempts) {
        throw mapped;
      }
      const backoffMs = 400 * Math.pow(2, attempt - 1);
      await sleep(backoffMs);
    }
  }

  throw classifyGeminiError(lastErr);
}

/**
 * Generates real 768-dimensional embeddings using Gemini `gemini-embedding-2`.
 * Batches requests cleanly with bounded exponential backoff retry.
 */
export async function generateEmbeddings(texts: string[]): Promise<EmbeddingBatchResult> {
  const config = getServerConfig();
  const model = config.geminiEmbeddingModel;
  const dimensions = BLUEPRINT_LIMITS.EMBEDDING_DIMENSIONS;

  if (texts.length === 0) {
    return { vectors: [], model, dimensions };
  }

  const ai = getGenAIClient();
  const batchSize = 16;
  const allVectors: number[][] = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const slice = texts.slice(i, i + batchSize);
    const batchVectors = await embedSingleBatch(ai, model, slice, dimensions);
    allVectors.push(...batchVectors);
  }

  return {
    vectors: allVectors,
    model,
    dimensions,
  };
}
