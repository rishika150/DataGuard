import { Inject, Injectable } from '@nestjs/common';
import type { AiOutcome, AiStatus } from '@dataguard/contracts';
import { CONFIG, type Config, MODEL_ID } from '../../common/config';
import { errorTag, log } from '../../common/logger';
import type { ModelRequest } from './context';

/** Raw model text, or a fixed code. Nothing the provider wrote about an error is passed on. */
export type ModelAnswer = { ok: true; text: string; model: string } | { ok: false; outcome: 'UNAVAILABLE' | 'REJECTED'; code: string };

const MAX_RESPONSE_BYTES = 256 * 1024;
const unavailable = (code: string): ModelAnswer => ({ ok: false, outcome: 'UNAVAILABLE', code });
const rejected = (code: string): ModelAnswer => ({ ok: false, outcome: 'REJECTED', code });
const object = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * One request to the OpenAI Responses API: no tools, no storage, bounded output, one deadline for headers and body,
 * no redirects and no retries, so a proposal costs at most one call.
 */
@Injectable()
export class AiProvider {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  async ask(request: ModelRequest): Promise<ModelAnswer> {
    const { AI_API_KEY: key, AI_MODEL: model } = this.config;
    if (this.config.AI_MODE === 'off' || !key || !model) return unavailable('AI_NOT_CONFIGURED');
    const signal = AbortSignal.timeout(this.config.AI_TIMEOUT_MS);
    const started = performance.now();
    let answer: ModelAnswer;
    try {
      const response = await fetch(this.config.aiEndpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          instructions: request.instructions,
          input: request.input,
          text: { format: { type: 'json_schema', name: 'investigation_plan', strict: true, schema: request.schema } },
          max_output_tokens: this.config.AI_MAX_OUTPUT_TOKENS,
          store: false,
        }),
      });
      if (response.ok) answer = interpret(await readBounded(response), model);
      else {
        await response.body?.cancel();
        answer = unavailable(statusCode(response.status));
      }
    } catch (e) {
      if (e instanceof ResponseTooLargeError) answer = rejected('AI_RESPONSE_TOO_LARGE');
      else answer = unavailable(signal.aborted ? 'AI_TIMEOUT' : 'AI_UNREACHABLE');
      log.warn('model request failed', { reason: errorTag(e) });
    }
    log.info('model request finished', { result: answer.ok ? 'ANSWERED' : answer.code, durationMs: Math.round(performance.now() - started) });
    return answer;
  }
}

class ResponseTooLargeError extends Error {}

async function readBounded(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
  while (reader) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new ResponseTooLargeError();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function statusCode(status: number): string {
  if (status === 401 || status === 403) return 'AI_NOT_AUTHORIZED';
  if (status === 429) return 'AI_RATE_LIMITED';
  return status >= 500 ? 'AI_PROVIDER_ERROR' : 'AI_REQUEST_REFUSED';
}

/** Reads the response envelope. Refusals are looked for before any text is used. */
export function interpret(body: string, configured: string): ModelAnswer {
  let envelope: Record<string, unknown>;
  try {
    envelope = object(JSON.parse(body));
  } catch {
    return rejected('AI_RESPONSE_INVALID');
  }
  const content = list(envelope.output)
    .map(object)
    .filter((item) => item.type === 'message')
    .flatMap((item) => list(item.content).map(object));
  if (content.some((part) => part.type === 'refusal')) return rejected('AI_REFUSED');
  if (envelope.status === 'incomplete') return rejected('AI_OUTPUT_INCOMPLETE');
  if (envelope.status === 'failed') return unavailable('AI_PROVIDER_ERROR');
  if (envelope.status !== 'completed') return rejected('AI_RESPONSE_INVALID');
  const texts = content.filter((part) => part.type === 'output_text').map((part) => part.text);
  const [text] = texts;
  if (texts.length !== 1 || typeof text !== 'string') return rejected('AI_RESPONSE_INVALID');
  const { model } = envelope;
  return { ok: true, text, model: typeof model === 'string' && MODEL_ID.test(model) ? model : configured };
}

const REASONS: Record<string, string> = {
  AI_TIMEOUT: 'the model did not answer in time',
  AI_UNREACHABLE: 'the provider could not be reached',
  AI_NOT_AUTHORIZED: 'the provider did not accept the configured credentials',
  AI_RATE_LIMITED: 'the provider reported a rate or spending limit',
  AI_PROVIDER_ERROR: 'the provider reported an error',
  AI_REQUEST_REFUSED: 'the provider did not accept the request',
  AI_REFUSED: 'the model declined to answer',
  AI_OUTPUT_INCOMPLETE: 'the answer was cut off',
};
const FALLBACK = 'This proposal was generated by deterministic rules instead.';

/** What the operator is told. Without an outcome it describes the configuration only. */
export function aiStatus(config: Config, outcome?: AiOutcome, code?: string | null): AiStatus {
  const status = (message: string): AiStatus => ({ mode: config.AI_MODE, available: config.AI_MODE !== 'off', message });
  if (config.AI_MODE === 'off') {
    return status('AI is off. Proposals and explanations are generated by deterministic rules; no model was called.');
  }
  switch (outcome) {
    case 'PROPOSED':
      return status('A model proposed this diagnostic. It passed the policy checks, but its explanation is not verified evidence. Nothing runs until an operator approves it.');
    case 'UNAVAILABLE':
      return status(`AI is unavailable: ${REASONS[code ?? ''] ?? 'no usable answer was received'}. ${FALLBACK}`);
    case 'REJECTED':
      return status(`The AI answer was rejected: ${REASONS[code ?? ''] ?? 'it did not satisfy the investigation policy'}. ${FALLBACK}`);
    case 'LIMITED':
      return status(`The daily limit for AI requests has been reached, so no model was called. ${FALLBACK}`);
    default:
      return status('AI proposals are enabled. Each one must pass a fixed policy and be approved by an operator before anything runs.');
  }
}
