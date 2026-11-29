import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';

import { acceptDrawing } from '../shared/stickers.ts';
import type { StickerFailure } from '../shared/stickers.ts';
import type { Notebook } from './notebook.ts';
import { STICKER_INSTRUCTIONS } from './stickerPrompt.ts';

const MODEL = 'claude-sonnet-5-5';
const MAX_PROMPT = 200;
/** Each request costs about two cents, so a runaway loop stops at well under a dollar a day. */
const DAILY_REQUESTS = 30;
const CHOICES = 3;

const Reply = z.object({
  stickers: z.array(
    z.object({
      label: z.string(),
      body: z.string(),
      face: z.object({ cx: z.number(), cy: z.number() }).nullable(),
    }),
  ),
});

const failure = (error: StickerFailure, status: number) => Response.json({ error }, { status });

/** Draws a few stickers from the user's words, in the style of the starter set. */
export async function handleStickers(
  request: Request,
  env: Env,
  notebook: DurableObjectStub<Notebook>,
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405 });
  }
  const sent = await request.json<{ prompt?: unknown }>().catch(() => null);
  const prompt = typeof sent?.prompt === 'string' ? sent.prompt.trim() : '';
  if (!prompt || prompt.length > MAX_PROMPT) return failure('bad_prompt', 400);
  if (!env.ANTHROPIC_API_KEY) return failure('unavailable', 503);
  if (!(await notebook.spendStickerRequest(DAILY_REQUESTS))) return failure('daily_limit', 429);

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 60_000 });
  try {
    const reply = await client.messages.parse({
      model: MODEL,
      max_tokens: 16_000,
      system: [{ type: 'text', text: STICKER_INSTRUCTIONS, cache_control: { type: 'ephemeral' } }],
      output_config: { effort: 'low', format: zodOutputFormat(Reply) },
      messages: [{ role: 'user', content: prompt }],
    });
    const offered = reply.parsed_output?.stickers ?? [];
    const stickers = offered
      .map(acceptDrawing)
      .filter((drawing) => drawing !== null)
      .slice(0, CHOICES);
    // The user's words are not logged: only how the request went and what it cost.
    console.log('stickers', {
      stop: reply.stop_reason,
      offered: offered.length,
      kept: stickers.length,
      input: reply.usage.input_tokens,
      cached: reply.usage.cache_read_input_tokens,
      output: reply.usage.output_tokens,
    });
    if (reply.stop_reason === 'refusal') return failure('refused', 422);
    if (stickers.length === 0) return failure('no_sticker', 502);
    return Response.json({ stickers });
  } catch (error) {
    if (!(error instanceof APIError)) throw error;
    console.error('stickers failed', error.status, error.message);
    return failure('unavailable', 503);
  }
}
