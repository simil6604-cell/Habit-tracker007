import Anthropic from "@anthropic-ai/sdk";
import type { AIProvider } from "./provider";
import { recordAIFailure, recordAISuccess } from "./health";
import { describeKeyShape, inspectApiKey } from "./api-key";
import {
  anthropicEffort,
  anthropicModel,
  readEffort,
  DEFAULT_MAX_TOKENS,
  MAX_OUTPUT_TOKENS,
  STRETCH_FACTOR,
  TOOL_CALL_FLOOR,
  type Effort,
} from "./model-config";
import {
  collectTools,
  MAX_TOOL_ROUNDS,
  parseToolInput,
  toolDefinitions,
  type ProviderTool,
} from "./tool-use";

/**
 * What the API said, in its own words, trimmed to a line.
 *
 * The SDK puts the server's JSON on `error`, and its own prefixed copy on
 * `message`. Either will do; the point is that something names the actual
 * problem rather than its number.
 */
function apiReason(err: InstanceType<typeof Anthropic.APIError>): string {
  const body = err.error as { error?: { message?: unknown } } | undefined;
  const fromBody = typeof body?.error?.message === "string" ? body.error.message : "";
  const raw = (fromBody || err.message || "").trim();
  if (!raw) return "";
  // The SDK prefixes its own message with the status; saying it twice reads
  // like a stutter in a sentence someone is already unhappy to be reading.
  const cleaned = raw.replace(/^\d{3}\s+/, "").trim();
  return cleaned ? `: ${cleaned.slice(0, 300)}` : "";
}

function friendlyAnthropicError(err: unknown): string {
  if (err instanceof Anthropic.APIError) {
    // Wording stays host-agnostic: this message is shown to someone whose app
    // may be running on Render, not next to a .env file they can open.
    if (err.status === 401) {
      // The shape goes with it: a 401 is most often a key that arrived in
      // pieces, and "re-paste it" is advice someone has usually just followed.
      return `the API key was rejected as invalid (${describeKeyShape(process.env.ANTHROPIC_API_KEY)}). Re-paste ANTHROPIC_API_KEY where your app's environment variables are set, or make a new key if it is complete and still refused`;
    }
    if (err.status === 403) return "the API key was refused (403) — it may be disabled, or restricted to a different workspace";
    if (err.status === 429) return "the AI service is rate-limited or out of credit right now — check your Anthropic account's usage and billing";
    /*
     * Out of credit.
     *
     * It arrives as a 400 rather than a 402, so it reads like a malformed
     * request — and the app wrapped it in "try again in a moment", which is
     * advice that can never work. Reported exactly that way, with a photo
     * attached, and for a while it looked like the photo's fault.
     *
     * Matched on the API's own words because there is no code for it. Said
     * plainly, with the one place it can be fixed, because nothing in this
     * app can fix it.
     */
    if (err.status === 400 && /credit balance is too low/i.test(apiReason(err))) {
      return "the Anthropic account has run out of credit, so every AI feature is refused until it is topped up — add credit at console.anthropic.com under Plans & Billing. Trying again will not help until then";
    }
    if (err.status && err.status >= 500) return "the AI service is temporarily unavailable — this one is at their end, try again shortly";
    /*
     * Everything else, with what the API actually said.
     *
     * This used to stop at the number. "the AI service returned an error
     * (400)" was reported by a student who had attached a photo, and it
     * says nothing: a 400 is the API refusing something specific about the
     * request, and it always comes with a sentence naming it — which image,
     * which field, what was wrong with it. Throwing that away meant the one
     * person who could act on it never saw it, and neither could anyone
     * reading the report.
     */
    return `the AI service returned an error (${err.status ?? "unknown"})${apiReason(err)}`;
  }
  return err instanceof Error ? err.message : "the AI service could not be reached";
}

export type ProviderImage = { base64: string; mediaType: ImageMediaType };

/**
 * One turn of a real conversation, as the Messages API wants it.
 *
 * The school AI used to flatten its history into a single user message with
 * "Student:" and "Tutor:" written in front of each line. That is the shape
 * you use when the API only takes one string, and this one does not: it
 * takes a list of turns, and told which words were its own, Claude follows a
 * thread far better than it does reading a transcript of itself.
 */
/**
 * A past turn may carry its pictures with it.
 *
 * Without this the history said "[sent 3 photos]" and nothing more, so a
 * question four turns later about "the diagram in the second one" was asked
 * of a model that had never seen it. Re-sending them is what makes the
 * conversation work the way a chat with Claude does; the prefix is cached,
 * so the second time they cost about a tenth of the first.
 */
export type ProviderTurn = {
  role: "user" | "assistant";
  content: string;
  images?: ProviderImage[];
};

function collectTurnImages(value: unknown): ProviderImage[] {
  if (!Array.isArray(value)) return [];
  const images: ProviderImage[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { base64, mediaType } = entry as { base64?: unknown; mediaType?: unknown };
    if (typeof base64 !== "string" || !base64) continue;
    images.push({ base64, mediaType: asMediaType(mediaType) });
  }
  return images;
}

function collectTurns(context: Record<string, unknown>): ProviderTurn[] {
  if (!Array.isArray(context.turns)) return [];
  const turns: ProviderTurn[] = [];
  for (const entry of context.turns) {
    if (!entry || typeof entry !== "object") continue;
    const { role, content, images } = entry as { role?: unknown; content?: unknown; images?: unknown };
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") continue;
    const text = content.trim();
    if (!text) continue;
    // Two of the same role in a row are legal, but a leading assistant turn
    // is not: the API refuses a conversation that does not start with the
    // person. A history that has been trimmed can easily begin that way.
    if (turns.length === 0 && role === "assistant") continue;
    const pictures = collectTurnImages(images);
    turns.push({ role, content: text, ...(pictures.length > 0 ? { images: pictures } : {}) });
  }
  return turns;
}

export type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

const MEDIA_TYPES: ImageMediaType[] = ["image/jpeg", "image/png", "image/gif", "image/webp"];

function asMediaType(value: unknown): ImageMediaType {
  return MEDIA_TYPES.includes(value as ImageMediaType) ? (value as ImageMediaType) : "image/jpeg";
}

/**
 * Both shapes a caller can attach pictures in: `imageBase64`/`imageMediaType`
 * for a single one, or `images` for several.
 *
 * The single-image form came first and a dozen call sites still use it, so it
 * keeps working exactly as before; asking a question about six photos of the
 * same worksheet needs the plural one. Anything malformed is dropped rather
 * than sent — a half-built image block is rejected by the API with an error
 * that says nothing about which caller built it.
 */
export function collectImages(context: Record<string, unknown>): ProviderImage[] {
  const images: ProviderImage[] = [];

  if (typeof context.imageBase64 === "string" && context.imageBase64) {
    images.push({ base64: context.imageBase64, mediaType: asMediaType(context.imageMediaType) });
  }

  if (Array.isArray(context.images)) {
    for (const entry of context.images) {
      if (!entry || typeof entry !== "object") continue;
      const { base64, mediaType } = entry as { base64?: unknown; mediaType?: unknown };
      if (typeof base64 !== "string" || !base64) continue;
      images.push({ base64, mediaType: asMediaType(mediaType) });
    }
  }

  return images;
}

/**
 * A PDF sent along with the question.
 *
 * Worth its own block type rather than being turned into text first: the
 * model reads the pages, so a past paper keeps its diagrams, its mark
 * allocations and its layout, all of which are the thing being asked about.
 */
export type ProviderDocument = { base64: string; title?: string };

export function collectDocuments(context: Record<string, unknown>): ProviderDocument[] {
  if (!Array.isArray(context.documents)) return [];
  const documents: ProviderDocument[] = [];
  for (const entry of context.documents) {
    if (!entry || typeof entry !== "object") continue;
    const { base64, title } = entry as { base64?: unknown; title?: unknown };
    if (typeof base64 !== "string" || !base64) continue;
    documents.push({ base64, ...(typeof title === "string" && title ? { title } : {}) });
  }
  return documents;
}

/**
 * Runs one tool call and shapes the answer the model gets back.
 *
 * A tool that throws is reported as a failed tool, not as a failed request:
 * the model can read "no subject called Fysics" and try again with the right
 * name, which is the whole point of handing the failure back rather than
 * turning it into an error page.
 */
async function runTool(
  tools: ProviderTool[],
  call: Anthropic.ToolUseBlock
): Promise<Anthropic.ToolResultBlockParam> {
  const base = { type: "tool_result", tool_use_id: call.id } as const;
  const tool = tools.find((candidate) => candidate.name === call.name);
  if (!tool) {
    return { ...base, content: `There is no tool called ${call.name}.`, is_error: true };
  }
  // Always parsed, never read out of the raw text with a pattern.
  const input = parseToolInput(call.input);
  if (!input) {
    return { ...base, content: "Those arguments were not readable as JSON. Send them again.", is_error: true };
  }
  try {
    const outcome = await tool.run(input);
    return { ...base, content: outcome.message, is_error: outcome.ok ? undefined : true };
  } catch (err) {
    return {
      ...base,
      content: err instanceof Error ? err.message : "That did not work.",
      is_error: true,
    };
  }
}

/**
 * Every text block of one reply, joined.
 *
 * Joined rather than taken first: a reply can arrive as several blocks, with
 * non-text ones (thinking, tool use) sitting among them.
 */
function messageText(message: Anthropic.Message): string {
  return message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();
}

export class AnthropicProvider implements AIProvider {
  name = "anthropic";
  private client: Anthropic;
  private model: string;
  private effort: Effort;

  constructor() {
    this.client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    this.model = anthropicModel();
    this.effort = anthropicEffort();
  }

  /**
   * One request. Separate because the tool loop makes several of them, and a
   * try/catch repeated per round is a try/catch that drifts.
   */
  private async send(
    messages: Anthropic.MessageParam[],
    system: Anthropic.MessageCreateParams["system"],
    maxTokens: number,
    tools: ReturnType<typeof toolDefinitions>,
    effort: Effort,
    onText?: (chunk: string) => void
  ): Promise<Anthropic.Message> {
    const params = {
      model: this.model,
      max_tokens: maxTokens,
      // Thinking is always on and cannot be switched off on this model;
      // effort is the dial, and it is set rather than left to a default
      // that moves when the model does.
      output_config: { effort },
      system,
      // Omitted rather than sent empty: an empty list is a different
      // request from one with no tools at all.
      ...(tools.length > 0 ? { tools } : {}),
      // tool_choice is deliberately left alone. Forcing a tool is refused
      // outright on this model, and "auto" is what we want anyway: most
      // questions are questions, and answering one is not an action.
      messages,
    } satisfies Anthropic.MessageCreateParams;

    try {
      /*
       * Streamed when someone is watching the words arrive.
       *
       * The request and the answer are identical either way — what changes
       * is when the first word appears. Waiting for the whole reply is why
       * this chat felt slow next to Claude while doing the same work: a
       * thirty-second answer showed nothing for thirty seconds. Streamed,
       * it starts writing as soon as it has something to write.
       */
      if (onText) {
        const stream = this.client.messages.stream(params);
        stream.on("text", onText);
        return await stream.finalMessage();
      }
      return await this.client.messages.create(params);
    } catch (err) {
      const message = friendlyAnthropicError(err);
      recordAIFailure(message);
      throw new Error(message);
    }
  }

  /**
   * The caller's "a word just arrived" callback, if it passed one.
   *
   * It rides in `context` rather than in the AIProvider interface so that
   * every one of the thirty-odd call sites that wants a finished string
   * keeps working untouched, and the mock provider does not have to grow a
   * second method it has nothing to do with.
   */
  private static onTextOf(context: Record<string, unknown>): ((chunk: string) => void) | undefined {
    return typeof context.onText === "function"
      ? (context.onText as (chunk: string) => void)
      : undefined;
  }

  async generate(prompt: string, context: Record<string, unknown> = {}): Promise<string> {
    /*
     * Checked before the request, not after it fails. A key with a lookalike
     * character in it never reaches the API at all: the SDK puts it in an HTTP
     * header, headers are Latin-1 only, and what surfaces in the chat is
     * "Cannot convert argument to a ByteString because the character at index
     * 7 has a value of 1072" — which names no key and reads like a bug in this
     * app. Saying it plainly here is the difference between a fixable problem
     * and an evening lost.
     */
    const keyProblem = inspectApiKey(process.env.ANTHROPIC_API_KEY);
    if (keyProblem) {
      recordAIFailure(keyProblem.problem);
      throw new Error(`${keyProblem.problem} ${keyProblem.fix}`);
    }

    const systemText = typeof context.system === "string" ? context.system : undefined;
    const maxTokens = typeof context.maxTokens === "number" ? context.maxTokens : DEFAULT_MAX_TOKENS;
    const images = collectImages(context);
    const documents = collectDocuments(context);
    // What this app can let Claude actually do, this turn. Empty for every
    // call site that has not been given any, which is most of them.
    const tools = collectTools(context);
    /*
     * How hard to think, this call.
     *
     * A chat turn asks for CHAT_EFFORT and a piece of work does not, which
     * is the difference between a conversation and a job: in a
     * back-and-forth the waiting is the whole cost, and marking a past
     * paper is worth a minute. ANTHROPIC_EFFORT still sets the default for
     * everything that does not ask.
     */
    const effort = readEffort(context.effort) ?? this.effort;
    const definitions = toolDefinitions(tools);
    const onText = AnthropicProvider.onTextOf(context);

    /*
     * Attachments first, then the question.
     *
     * The order is not cosmetic: a document or an image placed after the text
     * is markedly less likely to be used, and a question that ends "...what
     * did I get wrong on question 3" wants the pages already in hand.
     */
    const attachments: Anthropic.ContentBlockParam[] = [
      ...documents.map(
        (document): Anthropic.DocumentBlockParam => ({
          type: "document",
          source: { type: "base64", media_type: "application/pdf", data: document.base64 },
          ...(document.title ? { title: document.title } : {}),
        })
      ),
      ...images.map(
        (image): Anthropic.ImageBlockParam => ({
          type: "image",
          source: { type: "base64", media_type: image.mediaType, data: image.base64 },
        })
      ),
    ];

    const content: Anthropic.MessageParam["content"] =
      attachments.length > 0 ? [...attachments, { type: "text", text: prompt }] : prompt;

    /*
     * The earlier turns, then this one.
     *
     * A past turn that carried photos is rebuilt with them, in the same
     * order as a fresh one — pictures first, then what was said about them.
     * Everything that passes no turns is unchanged: one user message,
     * exactly as before.
     */
    const conversation: Anthropic.MessageParam[] = [
      ...collectTurns(context).map((turn): Anthropic.MessageParam => {
        if (!turn.images || turn.images.length === 0) {
          return { role: turn.role, content: turn.content };
        }
        return {
          role: turn.role,
          content: [
            ...turn.images.map(
              (image): Anthropic.ImageBlockParam => ({
                type: "image",
                source: { type: "base64", media_type: image.mediaType, data: image.base64 },
              })
            ),
            { type: "text", text: turn.content },
          ],
        };
      }),
      { role: "user", content },
    ];

    /*
     * The system prompt is marked cacheable.
     *
     * It is the long, unchanging half of every request — which syllabus,
     * which subjects, what is due — repeated on every message of a
     * conversation. Cached, the repeat costs about a tenth as much and comes
     * back sooner. Nothing else is marked: the question changes every time,
     * and a breakpoint after something volatile caches nothing.
     *
     * A prefix shorter than the model's minimum simply is not cached. That
     * is not an error and needs no handling here.
     */
    const system: Anthropic.MessageCreateParams["system"] = systemText
      ? [{ type: "text", text: systemText, cache_control: { type: "ephemeral" } }]
      : undefined;

    /*
     * And so is everything up to and including this question.
     *
     * Which is what makes a conversation that carries its photos affordable.
     * Re-sending six pictures of a past paper on every turn would otherwise
     * be paid for in full every turn; behind a breakpoint the repeat is a
     * cache read at about a tenth of the price, and it comes back sooner
     * too. The breakpoint sits on the last block of the newest message, so
     * the next turn — whose history ends exactly here — reads all of it back.
     *
     * Only done when there is a conversation to cache: on a one-shot call
     * the system breakpoint above already covers the unchanging half.
     */
    if (conversation.length > 1) {
      const last = conversation[conversation.length - 1];
      const blocks: Anthropic.ContentBlockParam[] =
        typeof last.content === "string" ? [{ type: "text", text: last.content }] : [...last.content];
      const tail = blocks[blocks.length - 1];
      if (tail) {
        blocks[blocks.length - 1] = { ...tail, cache_control: { type: "ephemeral" } } as Anthropic.ContentBlockParam;
        conversation[conversation.length - 1] = { role: last.role, content: blocks };
      }
    }

    /*
     * The room this turn has, which is not the same as the length of the
     * answer. Thinking is charged against max_tokens, and so is every tool
     * call written on the way — so a request carrying tools is given a
     * floor whatever the caller asked for. TOOL_CALL_FLOOR says why.
     */
    let budget = Math.min(
      MAX_OUTPUT_TOKENS,
      definitions.length > 0 ? Math.max(maxTokens, TOOL_CALL_FLOOR) : maxTokens
    );
    let message = await this.send(conversation, system, budget, definitions, effort, onText);
    /** Whether the one retry with more room has been spent. */
    let stretched = false;
    let rounds = 0;
    /*
     * What it said on the way, round by round.
     *
     * A turn that calls a tool usually says something first — "right, that
     * exam is on the 4th, adding it" — and that used to be thrown away: only
     * the last round's text was returned. Harmless while nobody could see
     * it; wrong the moment the words are streamed to the screen as they
     * arrive, because then the student watches a sentence appear and then
     * vanish from the saved reply. Kept, so what is shown and what is stored
     * are the same thing.
     */
    const said: string[] = [];

    /*
     * The tool loop.
     *
     * Claude asks for a tool, this app runs it, the result goes back as
     * another turn, and it carries on from there — which is what makes "add
     * that exam for me" one sentence rather than a sentence and then four
     * taps on a form. The loop is bounded; MAX_TOOL_ROUNDS says why.
     */
    for (;;) {
    while (definitions.length > 0 && message.stop_reason === "tool_use") {
      const calls = message.content.filter(
        (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
      );
      if (calls.length === 0) break;

      // The assistant turn goes back exactly as it arrived, thinking blocks
      // and all: a thinking block is only valid in the conversation that
      // produced it, and rebuilding the turn from its text would drop the
      // reasoning that led to the tool call.
      const preamble = messageText(message);
      if (preamble) said.push(preamble);
      conversation.push({ role: "assistant", content: message.content });

      const exhausted = rounds >= MAX_TOOL_ROUNDS;
      // Every result in ONE user message, in the order they were asked for.
      // Several tool_use blocks can arrive together, and splitting them
      // across messages is rejected.
      const results: Anthropic.ContentBlockParam[] = [];
      for (const call of calls) {
        results.push(
          exhausted
            ? {
                type: "tool_result",
                tool_use_id: call.id,
                content: "Out of steps for this turn — nothing was run. Say what you were about to do and ask them to confirm.",
                is_error: true,
              }
            : await runTool(tools, call)
        );
      }
      if (exhausted) {
        results.push({
          type: "text",
          text: "You have used all the steps available this turn. Answer in words now; do not ask for another tool.",
        });
      }
      conversation.push({ role: "user", content: results });

      message = await this.send(conversation, system, budget, definitions, effort, onText);
      rounds += 1;
      if (exhausted) break;
    }

    const text = [...said, messageText(message)].filter(Boolean).join("\n\n");

    if (text) {
      recordAISuccess();
      return text;
    }

    /*
     * Cut off before it said anything.
     *
     * Reported from the live app as "couldn't reach the AI service right
     * now", which it could: the request was fine and the ceiling was not.
     * Telling a student to "ask for something shorter" when they asked a
     * perfectly ordinary question is both unhelpful and untrue, so it asks
     * again with more room first — the same conversation, so nothing is
     * asked twice and no tool runs twice.
     */
    if (message.stop_reason === "max_tokens" && !stretched) {
      stretched = true;
      budget = Math.min(MAX_OUTPUT_TOKENS, budget * STRETCH_FACTOR);
      message = await this.send(conversation, system, budget, definitions, effort, onText);
      continue;
    }

    if (message.stop_reason === "max_tokens") {
      // Twice over, so the limit is not the problem. A truncated reply means
      // the connection is fine, so it isn't recorded as an outage either.
      throw new Error(
        `The AI's reply was cut off before it produced any text, twice, the second time with room for ${budget} tokens. Ask for one thing at a time.`
      );
    }
    if (message.stop_reason === "tool_use") {
      throw new Error(
        "The AI kept asking to do more things and never got to an answer. Ask again, one thing at a time."
      );
    }
    throw new Error(`The AI service returned no text (stop reason: ${message.stop_reason ?? "unknown"}).`);
    }
  }
}
