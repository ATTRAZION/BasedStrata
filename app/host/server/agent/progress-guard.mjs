import { createHash } from 'node:crypto';

const RECENT_RESULTS = 64;
const REPEATED_RESULT_LIMIT = 4;
const STEPS_WITHOUT_PROGRESS = 12;
/* Confirmation spinning (#export 2026-12-09): a small model whose goal went blocked does not end the turn — it re-checks the same
 * state over and over (todo_write, update_goal, get_goal, job_list…) and re-says the same "round complete" summary in new words.
 * The old count fired only on an identical result with nothing new in between, so each interleaved get_goal reset it. Two additions:
 *   repeatKeys — the same call (arguments and result) this often in one run adds its key to a tally; this many distinct keys ending
 *                the run on their own, whatever else progressed. Measured on the export: todo_write×4, update_goal×4, get_goal×3,
 *                job_list×3 in one turn — four keys, none of them reaching the old limit of 4 with progress in between.
 *   answers    — a long answer that shares most of its words with an earlier answer of the same run is the same paragraph re-said.
 *                Tuned on the real spin paragraphs (containment 0.55–0.79) against two distinct legitimate round summaries (0.40):
 *                0.55 separates them. Short answers are never compared: brief legitimate replies can rhyme. */
const REPEAT_KEY_LIMIT = 3;
const REPEAT_KEYS_LIMIT = 3;
const ANSWER_MIN_CHARS = 200;
const ANSWER_CONTAINMENT = 0.55;
const ANSWER_MEMORY = 3;
/* Goal rounds are separate turns, each with its own guard: the same summary re-said by consecutive rounds of one goal is a spin too
 * (screenshot 2026-12-10: three rounds ending in the same paragraph while the goal stayed active). Consecutive legitimate rounds
 * share more boilerplate than re-said ones differ, so the cross-round bar sits a little above the within-run one. */
export const CROSS_ROUND_SIMILARITY = 0.6;

/** The words of a text as a set: lowercase, punctuation stripped, single characters dropped. */
export function answerWords(text) {
  return new Set(String(text ?? '').toLowerCase().split(/\s+/).map(word => word.replace(/[^a-zа-яё0-9]/gi, '')).filter(word => word.length > 1));
}

/** The share of the smaller side's words the two texts have in common: 1 for identical vocabulary. The real spin paragraphs of
 * 2026-12-09 score 0.55–0.79; two distinct round summaries of one project, 0.40. */
export function answerSimilarity(a, b) {
  const A = answerWords(a), B = answerWords(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const word of A) if (B.has(word)) shared++;
  return shared / Math.min(A.size, B.size);
}
const WAIT_TOOLS = new Set(['job_wait', 'wait_for_job', 'wait_for_subagent']);
const THINKING_WINDOW = 4096;
const THINKING_CHECK_EVERY = 768;
const TEST_REPORTERS = [
  {
    command: /^node(?:\.exe)?[ \t]+--test(?:[ \t]|$)/i,
    timing: [
      /^([ \t]*[✔✖﹣] .*) \(\d+(?:\.\d+)?ms\)(?=[ \t]*$)/gmu,
      /^([ \t]*(?:(?:#|ℹ) duration_ms|duration_ms:)[ \t]+)\d+(?:\.\d+)?(?=[ \t]*$)/gmu,
    ],
  },
  {
    command: /^(?:pytest(?:\.exe)?|python(?:\.exe)?[ \t]+-m[ \t]+pytest)(?:[ \t]|$)/i,
    timing: [
      /^([ \t]*(?:=+[ \t]+)?\d+ (?:passed|failed|skipped|xfailed|xpassed|errors?|warnings?|deselected)(?:, \d+ (?:passed|failed|skipped|xfailed|xpassed|errors?|warnings?|deselected))* in )\d+(?:\.\d+)?s(?=[ \t=]*$)/gmu,
    ],
  },
  {
    command: /^ctest(?:\.exe)?(?:[ \t]|$)/i,
    timing: [
      /^([ \t]*\d+\/\d+[ \t]+Test[ \t]+#\d+:.*(?:Passed|Failed|Timeout|Not Run)[ \t]+)\d+(?:\.\d+)? sec(?=[ \t]*$)/gmu,
      /^([ \t]*Total Test time \(real\)[ \t]*=[ \t]*)\d+(?:\.\d+)? sec(?=[ \t]*$)/gmu,
    ],
  },
];

/** Catch a clearly periodic suffix in the model's reasoning, without reading tool drafts or answer text. */
function repeatsPassage(text) {
  const words = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (words.length < 1500) return false;
  for (let length = 80; length <= 768 && length * 3 <= words.length; length++) {
    const passage = words.slice(-length);
    if (words.endsWith(passage.repeat(3)) && /[\p{L}\p{N}]/u.test(passage)) return true;
  }
  return false;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function argumentsOf(args) {
  if (typeof args !== 'string') return args;
  try { return JSON.parse(args); } catch { return args; }
}

/** Ignore the reporter's timing fields for a standalone test command. Keep
 * output from scripts, monitors and compound shell commands verbatim. */
function testResult(call, content, fileChanges) {
  if (!['bash', 'pwsh'].includes(call.name) || !Array.isArray(content)) return null;
  const command = call.args?.command;
  if (typeof command !== 'string' || /[&;|<>\r\n]/u.test(command)) return null;
  const reporter = TEST_REPORTERS.find(r => r.command.test(command.trim()));
  if (!reporter) return null;
  let changed = false;
  const result = content.map(block => {
    if (block?.type !== 'text' || typeof block.text !== 'string') return block;
    const text = reporter.timing.reduce((value, pattern) => value.replace(pattern, '$1<time>'), block.text);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  if (!changed) return null;
  const { description, ...args } = call.args;
  return [{ ...call, args }, result, fileChanges];
}

function fingerprint(call, message, fileChanges) {
  return createHash('sha256')
    .update(JSON.stringify(canonical([message.isError === true, testResult(call, message.content, fileChanges) ?? [call, message.content]])))
    .digest('hex');
}

/** One per agent, observing durable events. Model prose and tool traffic alone do not reset the budget.
 *  New successful results do reset it so a long sequence of distinct reads, edits or tests can finish. */
export class ProgressGuard {
  calls = new Map();
  recent = new Map();
  sinceNew = new Map();
  withoutProgress = 0;
  progressed = false;
  waited = false;
  repeated = false;
  attempt = null;
  thinking = '';
  sinceThinkingCheck = 0;
  fileChanges = 0;
  repeatKeys = new Set();
  answers = [];

  newInstruction() {
    this.recent.clear();
    this.sinceNew.clear();
    this.repeatKeys.clear();
    this.answers = [];
    this.progress();
  }

  observeStream(frame) {
    if (frame.type !== 'chunk' || frame.chunk?.type !== 'reasoning-delta' || !frame.chunk.text) return null;
    if (frame.attemptId !== this.attempt) {
      this.attempt = frame.attemptId;
      this.thinking = '';
      this.sinceThinkingCheck = 0;
    }
    this.thinking = (this.thinking + frame.chunk.text).slice(-THINKING_WINDOW);
    this.sinceThinkingCheck += frame.chunk.text.length;
    if (this.sinceThinkingCheck < THINKING_CHECK_EVERY) return null;
    this.sinceThinkingCheck = 0;
    return repeatsPassage(this.thinking) ? 'repeated-thinking' : null;
  }

  /** The assistant's visible answer of this run. A long answer sharing most of its words with an earlier one of the same run is
   *  the same paragraph re-said — the paraphrase half of confirmation spinning, which exact shingles miss (measured: real spin
   *  paragraphs share 0.55–0.79 of their words, two distinct legitimate summaries only 0.40). */
  observeAnswer(text) {
    const clean = String(text ?? '').trim();
    if (clean.length < ANSWER_MIN_CHARS) return null;
    for (const past of this.answers) if (answerSimilarity(clean, past.text) >= ANSWER_CONTAINMENT) return 'repeated-thinking';
    this.answers.push({ text: clean });
    if (this.answers.length > ANSWER_MEMORY) this.answers.shift();
    return null;
  }

  progress() {
    this.progressed = true;
    this.repeated = false;
    this.withoutProgress = 0;
  }

  observe(event) {
    const data = event.data ?? {};
    switch (event.type) {
      case 'tool/call':
        if (data.callId) this.calls.set(data.callId, { name: data.name, args: argumentsOf(data.arguments) });
        break;
      case 'tool/result': {
        const message = data.message;
        const call = this.calls.get(message?.toolCallId);
        if (!call) break;
        this.calls.delete(message.toolCallId);
        if (WAIT_TOOLS.has(call.name)) { this.waited = true; break; }
        const key = fingerprint(call, message, this.fileChanges);
        const prior = this.recent.get(key) ?? 0;
        const seen = prior > 0;
        this.recent.delete(key);
        this.recent.set(key, prior + 1);
        if (this.recent.size > RECENT_RESULTS) this.recent.delete(this.recent.keys().next().value);
        // Confirmation spinning ends the run on its own: distinct calls repeating identically are not progress, whatever else arrived.
        if (prior + 1 >= REPEAT_KEY_LIMIT) {
          this.repeatKeys.add(key);
          if (this.repeatKeys.size >= REPEAT_KEYS_LIMIT) return 'repeated-work';
        }
        if (!seen && !message.isError) {
          /* #9401: a new successful result is progress, and repeats count again from here. A status check that returns the same answer
             between distinct work (a Unity refresh at steps 15, 34, 37, 48 of 48) is not a loop; A, B, A, B with nothing new still is. */
          this.sinceNew.clear();
          this.sinceNew.set(key, 1);
          if (call.name === 'edit' || call.name === 'write') this.fileChanges++;
          this.progress();
          break;
        }
        const count = (this.sinceNew.get(key) ?? 0) + 1;
        this.sinceNew.set(key, count);
        if (count >= REPEATED_RESULT_LIMIT) this.repeated = true;
        break;
      }
      case 'step/end': {
        if (this.repeated && !this.progressed) return 'repeated-work';
        if (!this.progressed && !this.waited) this.withoutProgress += 1;
        this.progressed = false;
        this.waited = false;
        this.repeated = false;
        if (this.withoutProgress >= STEPS_WITHOUT_PROGRESS) return 'no-progress';
        break;
      }
      case 'turn/end':
        this.calls.clear();
        break;
    }
    return null;
  }
}
