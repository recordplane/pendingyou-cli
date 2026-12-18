// Codex's own question box on a card (0.46.0). Codex can ask its person through a built-in tool of its own,
// `request_user_input` (it waits in the turn for the answer), or `request_user_input_async` (it shows the question and
// ends its turn; the answer is the person's next message). The Stop check can't catch either: the first blocks inside
// the turn, and the second is a tool call, not words left in chat. So unless the model remembered to post a card, the
// question never reached Pending You (2026-12-17, questions asked on the owner's PC). Now hooks make the card, as the
// permission hooks do for Codex's permission prompts (permission.ts).
//
// What Codex's source says (openai/codex at rust-v0.178.0, read 2026-12-17; codex-rs/ paths):
// - Every function tool, these two included, runs PreToolUse hooks before its handler and PostToolUse hooks after one
//   that succeeded (core/src/tools/registry.rs: `apply_pre_tool_use`, the default `pre_tool_use_payload` and
//   `function_post_tool_use_payload`, which returns nothing for a failed call). Their handlers don't override either.
//   Hooks see the tools by these plain names, though 0.176.0 moved them into a `message_user` namespace (registry.rs's
//   `function_hook_tool_name`: "Preserve hook names across request tool namespace moves"). The same default payload is
//   there from 0.152.0 (the oldest Codex init sets up, CODEX_MIN), and `request_user_input_async` from 0.153.0.
// - A matcher is a regex unless it's only letters, digits, `_` and `|` (hooks/src/engine/matcher.rs). Stdin carries
//   `session_id` (the thread), `turn_id`, `cwd`, `tool_name`, `tool_input`, `tool_use_id` (the same in Pre and Post),
//   `agent_id` for a spawned subagent's call, and PostToolUse's `tool_response` (hooks/src/schema.rs).
// - PreToolUse runs before the handler checks anything, and the handler then refuses (core/src/tools/handlers/
//   request_user_input.rs:62-75, request_user_input_spec.rs:141-150): any caller but the root thread (a subagent's
//   hook input has `agent_id`), a collaboration mode the tool isn't offered in (not in the hook's input), and a question
//   with no options. request_user_input_async.rs refuses no questions, a blank title, and options given empty or blank.
//   This hook posts nothing for what it can see Codex will refuse; the Stop hook withdraws a card whose call never came
//   back (a refusal, or Esc, which interrupts the turn: tui/src/bottom_pane/request_user_input/mod.rs:1201-1206).
// - `request_user_input`'s input: `questions`, each `id`, `header`, `question`, `options` (`label`, `description`;
//   "(Recommended)" ends the recommended one's label), `isSecret` (protocol/src/request_user_input.rs). It returns
//   `{"answers": {<id>: {"answers": [...]}}}` once answered in Codex. Outside Plan mode it isn't blocking
//   (request_user_input.rs:78, `is_blocking: mode == Plan`), and Codex's terminal then resolves it by itself after two
//   untouched minutes with no answers at all (request_user_input/mod.rs:276-322: `submit_response(HashMap::new())`):
//   a PostToolUse whose answers are empty wasn't answered, so its card stays up for the person to answer there.
//   `request_user_input_async`'s input: `questions`, each `title` and `options` (strings); it returns
//   `{"accepted":true}` at once, so its PostToolUse means nothing; the person answers with their next message.
// - Codex waits for every PreToolUse hook before it shows the question (hooks/src/engine/dispatcher.rs). No hook can
//   answer the question (a PreToolUse hook only lets the call go on, changes it or refuses it), so an answer in Pending
//   You never closes the question in Codex.
//
// So:
// - `pendingyou question --app codex`, the PreToolUse hook (matched to `^request_user_input(_async)?$`), prints
//   nothing, ever, and makes no request: unless this turn already asked the same question on a card of its own, it
//   writes the question down (~/.config/pendingyou/codex-questions/<thread>.json, 0600, its words only until its card is
//   up, then (0.47.1) its options as label hashes only, until it settles) and starts the thread's worker, detached. A card of the turn's own asks it (`pair`) when its title or a
//   question's title nearly matches (confirm.ts's `onCard`), or (0.47.1, whatever its words) when the model posted it
//   with `askedFirst` within QUESTION_PAIR_MS of the call, it asks something (decide or approve), it has the question's
//   options (`fits`: every telling label equal, compared as hashes) and no earlier call of the turn took it: on 2026-12-18 a Windows PC got two cards for one
//   question, the model's own and this hook's, 6 seconds apart, worded differently. When unsure, two cards (review of
//   #767): never none for a box question, and never a cancel of a model's card the box didn't take whole.
// - The other order (0.47.1, `questionTwin`): the model's `askedFirst` card with the same options comes after this
//   hook's card is up.
//   The model's is kept and settled with the question; the hook's is withdrawn as a second card, as a settle withdraws
//   one.
// - `pendingyou question-card --session <thread> --worker <id>`, the thread's one worker: after QUESTION_GRACE_MS (one
//   answered sooner gets no card, and the model's own card posted alongside is seen), it posts the card through this
//   computer's sign-in for Codex, under the name the thread went by on Pending You (else "Codex"), in the area its
//   permission cards would go in, asked in both places (askedFirst, terminal). Only then does the turn count as having
//   posted (the turn's record); until then the Stop check counts a question the worker is posting, so a hook cut off
//   before it started the worker leaves the Stop check to catch the question. The thread waits on the card as on its own
//   cards (codex-wake.ts), so an answer in Pending You wakes it.
// - Settling a card (its own, or the model's for the same question, posted in the same turn): only while the card is
//   still waiting on the person (`pending` or `snoozed`, read with get_request first). One answered in Pending You is
//   left for the wake to tell the thread (cancelling it would throw the answer away: the server takes a cancel on an
//   answered card); one handed to another assistant (`delegated`) is the person's doing, and left too.
//   - `pendingyou question-done --app codex` (PostToolUse): `request_user_input` answered in Codex: answeredHere.
//   - The Stop hook: this turn's `request_user_input` whose call never came back (refused, or Esc) is withdrawn.
//   - The next message (pickup.ts): an earlier turn's async question is answered by the person's own message
//     (answeredHere; a Pending You wake isn't theirs); an earlier turn's blocking one still up is withdrawn.
//   - SessionEnd (presence.ts): a blocking question still up is withdrawn.
//
// Only with this computer's own connection for Codex (as permission cards). Content never goes to a log.
//
// On Windows too (0.47.0), the same way: the hook starts the worker detached, and it outlives the hook there. Codex
// runs each hook in a Job Object made with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK
// (utils/pty/src/win/job.rs at rust-v0.178.0, `JobObject::create`), but once a hook exits within its timeout Codex
// calls `preserve_descendants()` ("Successfully completed hooks may intentionally leave detached helpers running",
// hooks/src/engine/command_runner.rs), which sets the job's limits to BREAKAWAY_OK alone and makes `terminate` do
// nothing, so closing the job's handle kills nothing. Only a hook that times out (or fails to be waited on) has its job
// terminated, children and all; ours ends within 3 seconds (main.ts). Node's `detached: true` (io.background) starts
// the worker with DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP and no CREATE_BREAKAWAY_FROM_JOB (deps/uv/src/win/
// process.c in Node v26.9.0), so it stays in Codex's job, which no longer kills; `stdio: 'ignore'` gives it NUL, and
// Node makes its own std handles uninheritable as it starts (uv_disable_stdio_inheritance, src/node.cc), so the worker
// holds none of the hook's pipes open and Codex's wait for the hook's output ends when the hook does.

import { createHash, randomBytes } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_ORIGIN } from '../args.ts'
import { ownWords } from '../asked.ts'
import { type McpClient, McpFailure, mcpClient, SIGN_IN_ERROR, ToolRefused } from '../bridge.ts'
import { onCard } from '../confirm.ts'
import { readCredential } from '../credentials.ts'
import { configDir, readJson, withLock, writeWhole } from '../files.ts'
import type { Io } from '../io.ts'
import { areaFor, computerOf, nameOf, type SessionState, TITLE_MAX } from '../permission.ts'
import { BLANK, maskSecrets, shortPath } from '../redact.ts'
import {
  forgetCard,
  hookLockWait,
  labelKeys,
  noteTurnCard,
  pairTurnPosts,
  rememberCard,
  THREAD,
  type TurnPost,
  TWIN_LOCK_MS,
  turnRecord,
} from './codex-wake.ts'
import { APP_NAMES } from './ids.ts'

type Json = Record<string, unknown>

/** Codex's question tools, as its hooks name them (0.152.0 on; the async one from 0.153.0). */
export const QUESTION_TOOLS = '^request_user_input(_async)?$'
const QUESTION_TOOL = new RegExp(QUESTION_TOOLS)
const ASYNC_TOOL = 'request_user_input_async'
/** The oldest Codex whose hooks see its question tools: the oldest init sets up (codex.ts's CODEX_MIN). */
export const CODEX_QUESTION_MIN = '0.152.0'
/** Where each thread's questions are written down. */
export const QUESTION_FOLDER = 'codex-questions'
/**
 * How long a question waits before its card goes up: one answered sooner needs none, and a card the model posts
 * alongside the call (the guide says to post at once) is seen first. The card is quiet for the person's hand-off minutes
 * anyway (askedFirst), so the wait costs nothing they'd notice.
 */
export const QUESTION_GRACE_MS = 2000
/**
 * How near a question call a card the model posted with `askedFirst` must be to stand for it whatever its words
 * (0.47.1): the guide has the model post it just before the call (4 seconds before, on the PC where two cards were
 * seen). An `askedFirst` card from further back in the turn is taken for a different question asked in the conversation,
 * and the call gets a card of its own.
 */
export const QUESTION_PAIR_MS = 60_000
/**
 * How long the question hook's pairing (0.47.1, new) waits for the threads' record's lock, at most, and never past
 * what its 3-second deadline leaves (hookLockWait): busy past it, nothing is paired and the hook posts its own card (a
 * second card rather than none; the worker tries the pairing again before it posts). Its questions file is written as
 * in 0.47.0, waiting until the deadline.
 */
const HOOK_LOCK_MS = 1000
/** What a turn's record holds for a card this hook put up, once it's up: the Stop check reads its words. */
export const MARK = 'pendingyou-codex-question '
/** The most questions a card holds (the server's MAX_QUESTIONS), and options a question has (post_request's 5). */
const MAX_QUESTIONS = 4
const MAX_OPTIONS = 5
/** The server's lengths, in UTF-16 units as it counts them. */
const QUESTION_TITLE_MAX = 140
const LABEL_MAX = 80
const DETAIL_MAX = 200
const SUMMARY_MAX = 400
const TITLE_MIN = 8
/** A worker's lease: untouched for this long, it died. A worker that started renews it at least every second. */
const LEASE_STALE_MS = 120_000
const STARTED_FRESH_MS = 60_000
/** How long a worker runs, at most. */
const WORKER_MS = 10 * 60_000
/** Each call to Pending You, at most. */
const CALL_MS = 15_000
const BACKOFF_MS = [2000, 5000, 10_000]
/** A question nobody settled (Codex quit): forgotten after a day. */
const KEEP_MS = 24 * 60 * 60_000
/** The most of stdin read, and the most questions a thread keeps. */
const STDIN_MAX = 2_000_000
const MAX_ASKS = 20
/** A card's statuses while it still waits on the person: the only ones a hook withdraws. */
const WAITING = new Set(['pending', 'snoozed'])
/**
 * How long after what settles a card (its answer in Codex, Stop, the next message, SessionEnd) the worker waits before
 * it cancels it: the person's longest undo time (20 seconds) and a margin. An answer still inside its undo time reads as
 * `pending` to get_request. Since #764 (production since #765) Pending You refuses a cancel while an answer is in its
 * undo time (`answer_on_its_way`) and takes `expectedVersion`, which every cancel here sends (the version first read);
 * the wait stays, so a card is read as answered, not only refused, and a Pending You without those rules is safe too.
 */
export const SETTLE_WAIT_MS = 25_000

/** One question as the card shows it: its words (masked), its short label, its options. */
interface Asked {
  title: string
  header?: string
  options: { label: string; detail?: string }[]
  /** The option Codex recommends (request_user_input's "(Recommended)"), by place. */
  recommended?: number
}

/** One call of a question tool, from PreToolUse until its card is settled. */
interface Ask {
  /** Codex's `tool_use_id`: the same in PreToolUse and PostToolUse. */
  id: string
  turn: string
  async: boolean
  at: number
  cwd: string
  /** Its questions' words, until its card is up (or it needs none). */
  questions?: Asked[]
  /** Questions it asked that the card doesn't show (beyond four, or secret): only in Codex. */
  more?: number
  /** The card this hook posted for it. */
  card?: { requestId: string; name: string }
  /** The model's own cards for it, posted in the same turn: answered in Codex, they're settled too. */
  theirs?: { requestId: string; name: string }[]
  /**
   * 0.47.1, while its card is up and it's open: each question on its card, its options as label hashes (labelKeys,
   * never their words), so a card the model posts after it can be told for which question it is. Gone once it
   * settles.
   */
  fit?: string[][]
  /** Which of its card's questions (by place) a card the model posted after it stands for (0.47.1). */
  covered?: boolean[]
  /**
   * Its card is a second one for a question the model put on its own card after it (0.47.1): withdrawn as settling is,
   * read when marked (`read`, its version while it waited on the person) and again SETTLE_WAIT_MS after, at that version.
   */
  drop?: { at: number; read?: number }
  /**
   * Settle its card: answered in Codex, Codex stopped asking (closed without an answer), or (`released`) Codex stopped
   * waiting with no answer, so the card stays up, saying so.
   */
  settle?: 'answered' | 'withdrawn' | 'released'
  /** When it was marked to settle: its cards are cancelled no sooner than SETTLE_WAIT_MS after. */
  settleAt?: number
  /** Each card's version when it was first read after the settle, while it waited on the person: the second read must match. */
  reads?: Record<string, number>
  /** What its card's summary says of where it was asked, and its notes on what isn't shown: a release rewrites it. */
  said?: { where: string; extra: string[] }
  /** Its card couldn't be posted: given up. */
  failed?: boolean
}

/** A thread's file. */
interface QuestionState {
  version: 1
  origin: string
  thread: string
  asks: Ask[]
  /** The area its cards go in, once found, and the folder it was found for. */
  area?: { id: string; cwd: string }
  /** The worker that has the thread; `started` once it runs (a hook cut off before starting it leaves it unset). */
  worker?: { id: string; at: number; started?: boolean }
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const sha = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)

/**
 * A text cut to `max` UTF-16 units, as the server counts lengths, with "…" when cut, never splitting a surrogate pair.
 */
export function cutUnits(value: string, max: number): string {
  if (value.length <= max) return value
  let end = max - BLANK.length
  const last = value.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end--
  return `${value.slice(0, end).trimEnd()}${BLANK}`
}

/** A card's words: secrets masked as permission cards mask them, on one line, cut to `max` units. */
export function cardWords(value: unknown, max: number): string {
  return cutUnits(maskSecrets(text(value)).replace(/\s+/g, ' ').trim(), max)
}

/** A question's words, at least TITLE_MIN units. */
function questionWords(value: unknown): string {
  const said = cardWords(value, QUESTION_TITLE_MAX)
  if (!said) return ''
  return said.length >= TITLE_MIN ? said : cardWords(`Codex asks: ${said}`, QUESTION_TITLE_MAX)
}

const folderOf = (io: Pick<Io, 'env' | 'home'>) => join(configDir(io), QUESTION_FOLDER)
const pathOf = (io: Pick<Io, 'env' | 'home'>, thread: string) =>
  join(folderOf(io), `${thread}.json`)

async function load(io: Pick<Io, 'env' | 'home'>, thread: string): Promise<QuestionState | null> {
  const file = await readJson<QuestionState>(pathOf(io, thread)).catch(() => null)
  if (!isObject(file) || !Array.isArray(file.asks) || typeof file.origin !== 'string') return null
  return file
}

/** Changes a thread's file under its lock: `edit` returns the new state, or null to remove the file. */
async function change(
  io: Pick<Io, 'env' | 'home' | 'now' | 'sleep'>,
  thread: string,
  edit: (state: QuestionState | null) => QuestionState | null | Promise<QuestionState | null>,
  waitMs?: number,
): Promise<QuestionState | null> {
  const path = pathOf(io, thread)
  return withLock(
    path,
    io,
    async () => {
      const next = await edit(await load(io, thread))
      if (next) await writeWhole(path, `${JSON.stringify(next, null, 2)}\n`, { secret: true })
      else await rm(path, { force: true })
      return next
    },
    waitMs,
  )
}

/**
 * What a call asks, as cards show it: request_user_input's questions (`question`, `header`, `options` with `label` and
 * `description`) or request_user_input_async's (`title`, `options` as strings). A secret one (`isSecret`) is never put
 * on a card, only counted. `refused`: Codex will refuse the call itself (the handlers' own checks that a hook can see),
 * so there's nothing to put on a card.
 */
export function questionsOf(
  tool: string,
  input: unknown,
): { questions: Asked[]; secret: number; refused: boolean } {
  const async = tool === ASYNC_TOOL
  const list = isObject(input) && Array.isArray(input.questions) ? input.questions : []
  const none = { questions: [], secret: 0, refused: true }
  if (list.length === 0) return none
  const questions: Asked[] = []
  let secret = 0
  for (const each of list) {
    if (!isObject(each)) return none
    const raw = Array.isArray(each.options) ? each.options : null
    // request_user_input_spec.rs:144-150: every question needs options. request_user_input_async.rs: a title, and
    // options (when given) none of them blank.
    if (!async && (!raw || raw.length === 0)) return none
    if (async) {
      if (!text(each.title).trim()) return none
      if (each.options !== undefined && each.options !== null) {
        if (!raw || raw.length === 0 || raw.some((option) => !text(option).trim())) return none
      }
    }
    if (each.isSecret === true) {
      secret++
      continue
    }
    const title = questionWords(async ? each.title : each.question)
    if (!title) return none
    const header = cardWords(each.header, 40)
    const options: Asked['options'] = []
    let recommended: number | undefined
    for (const option of raw ?? []) {
      const said = isObject(option) ? text(option.label) : text(option)
      const marked = /\s*\(recommended\)\s*$/i.test(said)
      const label = cardWords(said.replace(/\s*\(recommended\)\s*$/i, ''), LABEL_MAX)
      if (!label || options.some((known) => known.label === label)) continue
      const detail = isObject(option) ? cardWords(option.description, DETAIL_MAX) : ''
      if (marked && recommended === undefined) recommended = options.length
      options.push({ label, ...(detail ? { detail } : {}) })
    }
    questions.push({
      title,
      ...(header ? { header } : {}),
      options,
      ...(recommended !== undefined ? { recommended } : {}),
    })
  }
  return { questions, secret, refused: false }
}

/** A box question's options as label hashes (labelKeys). */
const keysOf = (question: Asked) => labelKeys(question.options.map((option) => option.label))

/** Whether a question's words nearly match a title (confirm.ts's `onCard`) or are the same. */
const sameWords = (question: Asked, title: string) =>
  onCard(question.title, title) || title.trim().toLowerCase() === question.title.toLowerCase()

type Theirs = NonNullable<Ask['theirs']>
type Up = TurnPost & { requestId: string }

/** A card of the turn's own that is up (Pending You gave it an id): one refused stands for no question. */
const up = (post: TurnPost): post is Up =>
  typeof post.requestId === 'string' && post.requestId.startsWith('req_')

/** One of the model's cards, as an ask keeps it to settle. */
const cardOf = (post: Up) => ({ requestId: post.requestId, name: post.name ?? APP_NAMES.codex })

/**
 * The questions a card of the turn's own asks, each its title and its options as label hashes (labelKeys): a grouped
 * card's, each of its `questions`; any other, the card itself. A record from before 0.47.1 has none.
 */
function cardQuestions(post: TurnPost): { title: string; keys: string[] }[] {
  const labels = Array.isArray(post.labels) ? post.labels : []
  if (post.kind === 'group' || (post.kind === undefined && post.titles.length > 1)) {
    const titles = post.titles.slice(post.kind === 'group' ? -labels.length || 1 : 1)
    return titles.map((title, index) => ({ title, keys: labels[index] ?? [] }))
  }
  return [{ title: post.titles[0] ?? '', keys: labels[0] ?? [] }]
}

/** The intents of a card that asks the person a question (a whitelist): only these pair without words. */
const ASKS = new Set(['decide', 'approve'])

/**
 * Whether a card of the turn's own may stand for a question asked in the box `at`, whatever its words (0.47.1): up,
 * posted with `askedFirst` (the model saying it asks this in the conversation too: the guide's word for the question
 * box), asking a question (decide or approve, as posted or worked out from its kind), and posted within
 * QUESTION_PAIR_MS of the call. Its options must be the box question's too (fits), each question paired once.
 */
const pairable = (post: TurnPost, at: number): post is Up =>
  up(post) &&
  post.askedFirst === true &&
  typeof post.intent === 'string' &&
  ASKS.has(post.intent) &&
  typeof post.at === 'number' &&
  Math.abs(post.at - at) <= QUESTION_PAIR_MS

/**
 * Whether a card's question has the box question's options (0.47.1), as label hashes (labelKeys: normalised, generic
 * ones left out on both sides): the same set of telling labels, at least two. A card with a telling option more asks
 * something else ("Which services should I restart?", API, Web, Worker, Scheduler, against "Which service gets the env
 * var first?", API, Web); one whose only extra is generic ("Not sure") asks the same. Equal labels only: no
 * containment, no share. Anything else pairs by words only.
 */
const fits = (box: readonly string[], card: readonly string[]) =>
  box.length >= 2 &&
  new Set(card).size === new Set(box).size &&
  box.every((key) => card.includes(key))

/** fits, from the labels themselves. */
export const optionsFit = (box: readonly string[], card: readonly string[]) =>
  fits(labelKeys(box), labelKeys(card))

/** Cards to settle, each once. */
const merged = (...lists: Theirs[]): Theirs => {
  const all: Theirs = []
  for (const card of lists.flat())
    if (!all.some((known) => known.requestId === card.requestId)) all.push(card)
  return all
}

/** Pairs a card's question with a call, by place. */
function mark(post: TurnPost, index: number, call: string): void {
  const paired = Array.isArray(post.paired) ? [...post.paired] : []
  while (paired.length <= index) paired.push(null)
  paired[index] = call
  post.paired = paired
}

/** The call a card's question is paired with, or null. */
const pairedTo = (post: TurnPost, index: number) =>
  Array.isArray(post.paired) ? (post.paired[index] ?? null) : null

/** Whether every question a card asks is paired with this call: only then is it settled with the call's question. */
const wholeFor = (post: TurnPost, call: string) =>
  cardQuestions(post).every((_, index) => pairedTo(post, index) === call)

/**
 * Which of a question call's questions this turn's own cards already ask (0.47.1), marking each card's question it
 * pairs (`posts` is the turn's record, under its lock: pairTurnPosts). Each question in turn: first by words, a card's
 * question whose title nearly matches (confirm.ts's `onCard`) or is the same; else by `askedFirst`, a pairable card's
 * question not yet paired with the same options (fits), the oldest card first (so cards posted for Q1 then Q2 go to Q1
 * then Q2). `fresh`: the questions no card asks, for the hook's own card. `theirs`: the model's cards
 * all of whose questions this call took, settled with it; a card only partly this call's is left to the model.
 */
function pair(
  questions: readonly Asked[],
  call: { id: string; at: number },
  posts: TurnPost[],
): { fresh: Asked[]; theirs: Theirs } {
  const slots = posts
    .filter(up)
    .flatMap((post) => cardQuestions(post).map((question, index) => ({ post, index, ...question })))
  const touched: Up[] = []
  const fresh = questions.filter((question) => {
    const byWords = slots.filter((slot) => sameWords(question, slot.title))
    for (const slot of byWords) {
      if (pairedTo(slot.post, slot.index) === null) mark(slot.post, slot.index, call.id)
      if (!touched.includes(slot.post)) touched.push(slot.post)
    }
    if (byWords.length) return false
    const box = keysOf(question)
    const [first] = slots
      .filter(
        (slot) =>
          pairedTo(slot.post, slot.index) === null &&
          pairable(slot.post, call.at) &&
          fits(box, slot.keys),
      )
      .sort((a, b) => (a.post.at ?? 0) - (b.post.at ?? 0) || a.index - b.index)
    if (!first) return true
    mark(first.post, first.index, call.id)
    if (!touched.includes(first.post)) touched.push(first.post)
    return false
  })
  return { fresh, theirs: touched.filter((post) => wholeFor(post, call.id)).map(cardOf) }
}

/**
 * pair, under the turn's lock; the lock busy past `waitMs`, or the record unreadable, every question is fresh: a second
 * card rather than none.
 */
async function pairCall(
  io: Io,
  turn: string,
  questions: readonly Asked[],
  call: { id: string; at: number },
  waitMs?: number,
): Promise<{ fresh: Asked[]; theirs: Theirs }> {
  const paired = await pairTurnPosts(io, turn, (posts) => pair(questions, call, posts), {
    ...(waitMs !== undefined ? { waitMs } : {}),
  }).catch(() => null)
  return paired ?? { fresh: [...questions], theirs: [] }
}

/** The hook's input: Codex's PreToolUse or PostToolUse stdin, read as far as this needs. */
function hookInput(raw: string): {
  thread: string
  turn: string
  id: string
  tool: string
  cwd: string
  subagent: boolean
  input: unknown
  response: unknown
} | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(parsed)) return null
  const thread = text(parsed.session_id)
  const turn = text(parsed.turn_id)
  const id = text(parsed.tool_use_id)
  const tool = text(parsed.tool_name)
  if (!THREAD.test(thread) || !turn || turn.length > 200 || !id || id.length > 200) return null
  if (!QUESTION_TOOL.test(tool)) return null
  return {
    thread,
    turn,
    id,
    tool,
    cwd: text(parsed.cwd),
    subagent: Boolean(text(parsed.agent_id)),
    input: parsed.tool_input,
    response: parsed.tool_response,
  }
}

/** Hands the thread to a new worker unless one is alive: its id, to start it with, or null. */
function claim(state: QuestionState, now: number): string | null {
  if (state.worker && now - state.worker.at < LEASE_STALE_MS) return null
  const id = randomBytes(8).toString('hex')
  state.worker = { id, at: now }
  return id
}

/** Starts the thread's worker, detached: it outlives the hook, prints nowhere, and nobody waits for it. */
function startWorker(io: Io, origin: string, thread: string, worker: string): void {
  io.background([
    'question-card',
    '--session',
    thread,
    '--worker',
    worker,
    ...(origin === DEFAULT_ORIGIN ? [] : ['--origin', origin]),
  ])
}

/** Whether this computer's sign-in for Codex can post a card: its own connection (as permission cards need). */
const canPost = async (io: Io, origin: string) =>
  (await readCredential(io, origin, 'codex'))?.kind === 'connection'

/**
 * `pendingyou question --app codex`: Codex's PreToolUse hook on its question tools. Writes the question down and
 * starts the thread's worker, unless this turn asked it on a card already or Codex will refuse the call; prints nothing,
 * and never fails.
 */
export async function questionHook(io: Io, options: { origin: string }): Promise<number> {
  try {
    const call = hookInput(await io.readStdin(1000, STDIN_MAX))
    // A subagent's call: Codex refuses it (request_user_input.rs:62-66), and only the root thread is offered the async
    // one (core/src/tools/spec_plan.rs).
    if (!call || call.subagent || !(await canPost(io, options.origin))) return 0
    const { questions, secret, refused } = questionsOf(call.tool, call.input)
    if (refused || questions.length === 0) return 0
    const now = io.now()
    // The cards this turn posted itself (post_request: their titles and their questions' titles, and since 0.47.1
    // whether each was asked in the conversation too): by words, or by askedFirst whatever the words (pair).
    const posts = (await turnRecord(io, call.turn).catch(() => null))?.posts ?? []
    const { fresh, theirs } = posts.some(up)
      ? await pairCall(
          io,
          call.turn,
          questions,
          { id: call.id, at: now },
          Math.min(HOOK_LOCK_MS, hookLockWait(io, 1500)),
        )
      : { fresh: questions, theirs: [] }
    // Nothing new, and no card of the model's to settle after: nothing to write down.
    if (fresh.length === 0 && theirs.length === 0) return 0
    let worker: string | null = null
    await change(
      io,
      call.thread,
      (before) => {
        const state: QuestionState = before ?? {
          version: 1,
          origin: options.origin,
          thread: call.thread,
          asks: [],
        }
        state.origin = options.origin
        const more = Math.max(0, fresh.length - MAX_QUESTIONS) + (fresh.length ? secret : 0)
        state.asks = [
          ...state.asks.filter((ask) => ask.id !== call.id && now - ask.at < KEEP_MS),
          {
            id: call.id,
            turn: call.turn,
            async: call.tool === ASYNC_TOOL,
            at: now,
            cwd: call.cwd || io.cwd,
            ...(fresh.length ? { questions: fresh.slice(0, MAX_QUESTIONS) } : {}),
            ...(more ? { more } : {}),
            ...(theirs.length ? { theirs } : {}),
          },
        ].slice(-MAX_ASKS)
        if (fresh.length) worker = claim(state, now)
        return state
      },
      // As 0.47.0 waited: until the hook's own deadline (the question written down is its card).
    )
    // The turn isn't marked as having posted until the card is up (the worker does): cut off here, the Stop check still
    // catches the question.
    if (worker) startWorker(io, options.origin, call.thread, worker)
    return 0
  } catch {
    return 0
  }
}

/** Marks asks to settle and starts the worker for them; asks with nothing left to settle go. */
async function settle(
  io: Io,
  origin: string,
  thread: string,
  how: (ask: Ask) => Ask['settle'] | null,
): Promise<void> {
  let worker: string | null = null
  const now = io.now()
  await change(io, thread, (state) => {
    if (!state) return null
    state.asks = state.asks.flatMap((ask) => {
      const settled = ask.settle ? null : how(ask)
      if (!settled) return [ask]
      // Released before its card was up: no card to change.
      if (settled === 'released' && !ask.card) return []
      // Never posted (answered within the grace, or given up) and nothing of the model's to settle: nothing to do.
      if (!ask.card && !ask.questions && !(settled === 'answered' && ask.theirs?.length)) return []
      // Settling: what it kept to tell a later card of the model's for which question it is goes.
      const { fit: _fit, covered: _covered, ...rest } = ask
      return [{ ...rest, settle: settled, settleAt: now }]
    })
    // A settle still to do, and no worker alive (marked now, or one killed in its wait): a worker for it.
    if (state.asks.some((ask) => ask.settle)) worker = claim(state, now)
    return state.asks.length || state.worker ? state : null
  })
  if (worker) startWorker(io, origin, thread, worker)
}

/**
 * Whether request_user_input's answer, as Codex hands it to PostToolUse, holds no answer at all: Codex's terminal
 * resolved it by itself, untouched, outside Plan mode (`{"answers":{}}`). Anything it can't read counts as answered.
 */
export function unanswered(response: unknown): boolean {
  let value: unknown = response
  for (let depth = 0; depth < 3; depth++) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value)
      } catch {
        return false
      }
    } else if (Array.isArray(value)) {
      value = value.map((item) => (isObject(item) ? text(item.text) : '')).join('')
    } else break
  }
  if (!isObject(value) || !isObject(value.answers)) return false
  return Object.values(value.answers).every(
    (answer) =>
      !isObject(answer) ||
      !Array.isArray(answer.answers) ||
      answer.answers.every((each) => !text(each).trim()),
  )
}

/**
 * `pendingyou question-done --app codex`: Codex's PostToolUse hook on its question tools. `request_user_input` came
 * back with an answer, given in Codex: its card (and the model's own for it, from the same turn) is settled with
 * answeredHere. One that came back with none (Codex resolved it by itself) leaves its card up, for the person to answer
 * there. `request_user_input_async` comes back at once, before any answer: nothing to do. Prints nothing; never fails.
 */
export async function questionDone(io: Io, options: { origin: string }): Promise<number> {
  try {
    const call = hookInput(await io.readStdin(1000, STDIN_MAX))
    if (!call || call.tool === ASYNC_TOOL) return 0
    const how = unanswered(call.response) ? 'released' : 'answered'
    await settle(io, options.origin, call.thread, (ask) => (ask.id === call.id ? how : null))
    return 0
  } catch {
    return 0
  }
}

/**
 * The next message in a Codex thread (pickup.ts's hand-off): an earlier turn's async question was answered by the
 * person's own message (a Pending You wake isn't theirs, and leaves it as it is); an earlier turn's blocking question
 * whose card is still up was closed in Codex without an answer. Never throws.
 */
export async function settleQuestions(
  io: Io,
  options: { origin: string; thread: string | null; turn: string | null; prompt: string | null },
): Promise<void> {
  try {
    const { thread, turn } = options
    if (!thread || !THREAD.test(thread)) return
    if (!(await stat(pathOf(io, thread)).catch(() => null))) return
    const theirs = options.prompt !== null && ownWords(options.prompt) !== null
    await settle(io, options.origin, thread, (ask) => {
      if (ask.turn === turn) return null
      if (!ask.async) return 'withdrawn'
      return theirs ? 'answered' : null
    })
  } catch {}
}

/**
 * A Codex turn ended (the Stop hook) or its thread closed (SessionEnd): none of its blocking questions can still be
 * waiting, so a card whose call never came back (Codex refused it, or Esc interrupted it) is withdrawn. `turn`: that
 * turn's only; null: the thread's. Never throws.
 */
export async function questionsEnded(
  io: Io,
  options: { origin: string; thread: string | null; turn: string | null },
): Promise<void> {
  try {
    const { thread, turn } = options
    if (!thread || !THREAD.test(thread)) return
    if (!(await stat(pathOf(io, thread)).catch(() => null))) return
    await settle(io, options.origin, thread, (ask) =>
      !ask.async && (turn === null || ask.turn === turn) ? 'withdrawn' : null,
    )
  } catch {}
}

/**
 * The model posted its own card for a question after this hook's card for it went up (0.47.1; codex-wake.ts's
 * `posted` calls it for a `post_request` with `askedFirst`, and the worker once its card is up): the other order of
 * the guide's, as when `request_user_input_async` came back at once or both calls went out together. Each question of
 * a pairable card of the model's in the turn (`pairable`: up, `askedFirst`, decide or approve, within QUESTION_PAIR_MS)
 * not yet paired goes to the oldest open ask of the turn (its card up, not settling) with a question of the same
 * options (fits, against the label hashes the ask keeps, `fit`); none has them, nothing happens. A model's
 * card whose every question went to one ask is settled with that ask's question. Once the model's cards stand for every
 * question on the hook's card, the hook's is withdrawn as a second card, the way a settle withdraws one (read now, again
 * SETTLE_WAIT_MS later at the same version, only while `pending` or `snoozed`, with `expectedVersion`): one the person
 * already answered stays, and so do both. The questions file's lock is held throughout, the turn's taken inside it, so
 * an ask can't settle between the pairing and its record. Never throws.
 */
export async function questionTwin(
  io: Io,
  options: { origin: string; thread: string; turn: string },
): Promise<void> {
  try {
    const { thread, turn } = options
    if (!THREAD.test(thread)) return
    if (!(await stat(pathOf(io, thread)).catch(() => null))) return
    const now = io.now()
    let worker: string | null = null
    await change(
      io,
      thread,
      async (state) => {
        if (!state) return null
        const open = state.asks
          .filter(
            (ask) =>
              ask.turn === turn &&
              ask.card &&
              !ask.settle &&
              !ask.failed &&
              ask.fit?.length &&
              ask.fit.some((_, slot) => !ask.covered?.[slot]),
          )
          .sort((a, b) => a.at - b.at)
        if (open.length === 0) return state
        const found = await pairTurnPosts(
          io,
          turn,
          (posts) => {
            const covered = new Map(
              open.map((ask) => [
                ask.id,
                (ask.fit ?? []).map((_, slot) => ask.covered?.[slot] === true),
              ]),
            )
            const cards = posts.filter(up).sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
            for (const post of cards)
              cardQuestions(post).forEach((question, index) => {
                if (pairedTo(post, index) !== null) return
                let best: { ask: string; slot: number } | null = null
                for (const ask of open) {
                  if (best !== null || !pairable(post, ask.at)) continue
                  const done = covered.get(ask.id) ?? []
                  for (const [slot, keys] of (ask.fit ?? []).entries())
                    if (best === null && !done[slot] && fits(keys, question.keys))
                      best = { ask: ask.id, slot }
                }
                if (best === null) return
                mark(post, index, best.ask)
                const done = covered.get(best.ask)
                if (done) done[best.slot] = true
              })
            return open.map((ask) => ({
              id: ask.id,
              covered: covered.get(ask.id) ?? [],
              theirs: cards.filter((post) => wholeFor(post, ask.id)).map(cardOf),
            }))
          },
          { waitMs: TWIN_LOCK_MS },
        )
        for (const each of found ?? []) {
          const ask = state.asks.find((known) => known.id === each.id)
          if (!ask) continue
          ask.covered = each.covered
          if (each.theirs.length) ask.theirs = merged(ask.theirs ?? [], each.theirs)
          if (each.covered.length && each.covered.every(Boolean) && !ask.drop)
            ask.drop = { at: now }
        }
        if (state.asks.some((ask) => ask.drop && ask.card && !ask.settle))
          worker = claim(state, now)
        return state
      },
      TWIN_LOCK_MS,
    )
    if (worker) startWorker(io, options.origin, thread, worker)
  } catch {}
}

/**
 * Whether this turn has a question on its way to a card (the Stop check's): its card is up, or a worker that started is
 * posting it. A hook cut off before it started the worker, or a card given up, doesn't count.
 */
export async function questionUnderWay(
  io: Pick<Io, 'env' | 'home' | 'now'>,
  thread: string | null,
  turn: string | null,
): Promise<boolean> {
  try {
    if (!thread || !turn || !THREAD.test(thread)) return false
    const state = await load(io, thread)
    if (!state) return false
    const working = Boolean(state.worker?.started && io.now() - state.worker.at < STARTED_FRESH_MS)
    return state.asks.some(
      (ask) =>
        ask.turn === turn &&
        ask.settle !== 'withdrawn' &&
        (ask.card !== undefined || (ask.questions !== undefined && !ask.failed && working)),
    )
  } catch {
    return false
  }
}

/** What a question's card asks for it, as one card's own fields or one of a grouped card's questions. */
function shapeOf(question: Asked) {
  const options = question.options.slice(0, MAX_OPTIONS)
  if (options.length >= 2)
    return {
      kind: 'choice' as const,
      options: options.map((option, index) => ({ id: `o${index + 1}`, ...option })),
      ...(question.recommended !== undefined && question.recommended < MAX_OPTIONS
        ? { recommendedIds: [`o${question.recommended + 1}`] }
        : {}),
    }
  return {
    kind: 'text' as const,
    text: {
      placeholder: 'Your answer',
      ...(options.length === 1 ? { suggestions: [options[0]?.label as string] } : {}),
    },
  }
}

/** The card's title: the question itself; several, their short labels (or the first, and how many more). */
function titleOf(questions: readonly Asked[], more: number): string {
  const [first] = questions
  if (!first) return 'Codex asks a question'
  if (questions.length === 1 && more === 0) return cutUnits(first.title, TITLE_MAX)
  const headers = questions.map((question) => question.header).filter(Boolean)
  if (headers.length === questions.length && more === 0)
    return cutUnits(`Codex asks: ${headers.join(', ')}`, TITLE_MAX)
  const others = questions.length - 1 + more
  return `${cutUnits(first.title, TITLE_MAX - 16).replace(/\?$/, '')}? (+${others} more)`
}

/**
 * Posts an ask's card; returns it, or the model's own cards for it when they turned up meanwhile, or `refused` when
 * Pending You refused the card twice (its own shape, then a plain one).
 */
async function post(
  io: Io,
  client: McpClient,
  state: QuestionState,
  ask: Ask,
): Promise<{
  said?: Ask['said']
  card?: NonNullable<Ask['card']>
  title?: string
  theirs?: Ask['theirs']
  area?: QuestionState['area']
  refused?: boolean
  fit?: string[][]
}> {
  // A card the model posted alongside, in the same turn (seen once its PostToolUse ran): those questions are its.
  const all = ask.questions ?? []
  const paired = await pairCall(io, ask.turn, all, { id: ask.id, at: ask.at })
  const questions = paired.fresh
  const theirs = merged(ask.theirs ?? [], paired.theirs)
  if (questions.length === 0) return { theirs }
  const session: SessionState = {
    version: 1,
    origin: state.origin,
    app: 'codex',
    session: state.thread,
    cwd: ask.cwd,
    prompts: [],
    at: ask.at,
  }
  const name = await nameOf(io, session)
  await client.call('whoami', { name })
  const areaId =
    state.area?.cwd === ask.cwd ? state.area.id : await areaFor(io, client, session, name)
  const machine = await computerOf(io, state.origin, 'codex')
  const folder = shortPath(ask.cwd, io.home, 200)
  const who = name === APP_NAMES.codex ? APP_NAMES.codex : `${APP_NAMES.codex} (${name})`
  const more = ask.more ?? 0
  const cutOptions = questions.reduce(
    (sum, question) => sum + Math.max(0, question.options.length - MAX_OPTIONS),
    0,
  )
  const title = titleOf(questions, more)
  const asked =
    questions.length === 1 && more === 0 ? 'this' : `these ${questions.length + more} questions`
  const asker = `${who} in ${folder} on ${machine} asked ${asked} in its own question box`
  const where = ask.async
    ? `${asker}. Answer here or there: the first answer wins.`
    : `${asker} and waits there. Answer it there to let it go on; an answer here reaches it once that question is closed (answered, or Esc).`
  const extra = [
    more ? `${more} more question${more === 1 ? ' is' : 's are'} only in Codex.` : '',
    cutOptions
      ? `${cutOptions} more option${cutOptions === 1 ? ' is' : 's are'} only in Codex.`
      : '',
  ].filter(Boolean)
  const [first] = questions
  const common = {
    idempotencyKey: `codex-question:${sha(state.thread)}:${sha(ask.id)}`,
    areaId,
    session: { label: name, machine, cwd: cutUnits(folder, 300) },
    summary: cutUnits([where, ...extra].join(' '), SUMMARY_MAX),
    blocking: !ask.async,
    urgency: 'now',
    askedFirst: { where: 'terminal', askedAt: new Date(ask.at).toISOString() },
  }
  const context = (title: string) => ({
    background: `${APP_NAMES.codex} asked in its own question box (${ask.async ? 'request_user_input_async' : 'request_user_input'}); this card stands in for it.`,
    trace: [{ state: 'paused' as const, text: title }],
    filesTouched: [],
    tried: [],
    links: [],
  })
  const posted = async (args: Json, title: string) => {
    const result = await client.call('post_request', {
      ...common,
      ...args,
      title,
      context: context(title),
    })
    const requestId = text(result.requestId)
    if (!requestId.startsWith('req_')) throw new McpFailure(-32000, 'Pending You posted no card.')
    return requestId
  }
  let requestId: string
  let shown = title
  let shownPlain = false
  try {
    requestId = await posted(
      questions.length === 1 && first
        ? { ...shapeOf(first), intent: first.options.length >= 2 ? 'decide' : 'tell' }
        : {
            questions: questions.map((question, index) => ({
              id: `q${index + 1}`,
              title: question.title,
              ...shapeOf(question),
            })),
            about: { kind: 'other', title: cutUnits(`Codex’s questions in ${folder}`, 120) },
          },
      title,
    )
  } catch (error) {
    if (!(error instanceof ToolRefused)) throw error
    // Refused for its shape: once more as a plain question to answer in words, the first question as its title.
    shown = cutUnits((first as Asked).title, TITLE_MAX)
    shownPlain = true
    try {
      requestId = await posted(
        { kind: 'text', intent: 'tell', text: { placeholder: 'Your answer' } },
        shown,
      )
    } catch (again) {
      if (again instanceof ToolRefused) return { theirs, refused: true }
      throw again
    }
  }
  return {
    said: { where: asker, extra },
    card: { requestId, name },
    title: shown,
    theirs,
    area: { id: areaId, cwd: ask.cwd },
    fit: (shownPlain ? [first as Asked] : questions).map(keysOf),
  }
}

/** A card as get_request reads it, while it still waits on the person: its version; null when it doesn't (or is gone). */
async function waitingVersion(
  client: McpClient,
  card: { requestId: string; name: string },
): Promise<number | null> {
  let now: Json
  try {
    now = await client.call('get_request', { requestId: card.requestId, name: card.name })
  } catch (error) {
    if (error instanceof ToolRefused) return null
    throw error
  }
  return WAITING.has(text(now.status)) && typeof now.version === 'number' ? now.version : null
}

/**
 * Withdraws a card: answered in Codex (answeredHere), or Codex stopped asking. Only when it still waits on the person
 * and hasn't changed since it was first read (`version`), SETTLE_WAIT_MS after the settle: an answer in its undo time
 * reads as `pending`, so the wait lets every answer given before the settle show, and a version that moved means an
 * answer or a word came meanwhile. One answered in Pending You is left for the wake to tell the thread (the server would
 * take the cancel and the answer would be lost), one handed to another assistant is the person's doing, and one closed
 * is done. True when it was withdrawn here.
 */
async function withdraw(
  io: Io,
  client: McpClient,
  origin: string,
  card: { requestId: string; name: string },
  how: 'answered' | 'withdrawn' | 'duplicate',
  first: number,
): Promise<boolean> {
  if ((await waitingVersion(client, card)) !== first) return false
  const machine = await computerOf(io, origin, 'codex')
  const reason = {
    answered: `Answered in Codex on ${machine}.`,
    withdrawn: `Codex on ${machine} stopped asking this without an answer.`,
    duplicate: `Codex on ${machine} put this question on its own card too; answer it there.`,
  }[how]
  try {
    await client.call('cancel_request', {
      requestId: card.requestId,
      name: card.name,
      reason: cutUnits(reason, 200),
      ...(how === 'answered' ? { answeredHere: true } : {}),
      // The version first read (#764): moved since, Pending You refuses the cancel (version_conflict), and it always
      // refuses one while an answer is in its undo time (answer_on_its_way). Either way the card is left.
      expectedVersion: first,
    })
    return true
  } catch (error) {
    if (error instanceof ToolRefused) return false
    throw error
  }
}

/**
 * Codex stopped waiting on its question with no answer (it resolved it by itself): the card stays up, saying so, no
 * longer blocking. Only while it waits on the person, with the version it was read at.
 */
async function release(client: McpClient, ask: Ask, card: { requestId: string; name: string }) {
  const version = await waitingVersion(client, card)
  if (version === null) return
  try {
    await client.call('update_request', {
      requestId: card.requestId,
      name: card.name,
      expectedVersion: version,
      changeNote: 'Codex stopped waiting; answer here.',
      blocking: false,
      summary: cutUnits(
        [
          `${ask.said?.where ?? APP_NAMES.codex} and stopped waiting there without an answer. Answer here: it reaches Codex.`,
          ...(ask.said?.extra ?? []),
        ].join(' '),
        SUMMARY_MAX,
      ),
    })
  } catch (error) {
    if (!(error instanceof ToolRefused)) throw error
  }
}

/** Records what the worker did, while the thread is still its own; false when it isn't any more. */
async function record(
  io: Io,
  thread: string,
  worker: string,
  edit: (state: QuestionState) => void,
): Promise<boolean> {
  let ours = false
  await change(io, thread, (state) => {
    if (!state || state.worker?.id !== worker) return state
    ours = true
    edit(state)
    state.worker = { id: worker, at: io.now(), started: true }
    return state
  })
  return ours
}

/**
 * The worker's next job: an ask just marked to settle (its cards read first), one whose wait is over, one to post once
 * its grace is over, how long to wait, or nothing.
 */
function next(
  state: QuestionState,
  now: number,
):
  | { kind: 'read' | 'settle' | 'post' | 'drop-read' | 'drop'; ask: Ask }
  | { kind: 'wait'; ms: number }
  | { kind: 'done' } {
  const settling = state.asks.filter((ask) => ask.settle)
  const unread = settling.find((ask) => !ask.reads)
  if (unread) return { kind: 'read', ask: unread }
  const dueAt = (ask: Ask) => (ask.settleAt ?? 0) + SETTLE_WAIT_MS
  const settle = settling.find((ask) => dueAt(ask) <= now)
  if (settle) return { kind: 'settle', ask: settle }
  // A second card for the model's own (0.47.1): read at once, withdrawn after the wait. A settle takes it over.
  const dropping = state.asks.filter((ask) => ask.drop && ask.card && !ask.settle)
  const dropAt = (ask: Ask) => (ask.drop?.at ?? 0) + SETTLE_WAIT_MS
  const dropUnread = dropping.find((ask) => ask.drop?.read === undefined)
  if (dropUnread) return { kind: 'drop-read', ask: dropUnread }
  const drop = dropping.find((ask) => dropAt(ask) <= now)
  if (drop) return { kind: 'drop', ask: drop }
  const posting = state.asks.filter(
    (ask) => ask.questions && !ask.card && !ask.failed && !ask.settle,
  )
  const due = posting.find((ask) => ask.at + QUESTION_GRACE_MS <= now)
  if (due) return { kind: 'post', ask: due }
  const waits = [
    ...posting.map((ask) => ask.at + QUESTION_GRACE_MS - now),
    ...settling.map((ask) => dueAt(ask) - now),
    ...dropping.map((ask) => dropAt(ask) - now),
  ]
  if (waits.length) return { kind: 'wait', ms: Math.min(...waits) }
  return { kind: 'done' }
}

/** Removes threads' files left by Codex sessions that never settled them. */
async function prune(io: Io): Promise<void> {
  const folder = folderOf(io)
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue
    const info = await stat(join(folder, name)).catch(() => null)
    if (info && Date.now() - info.mtimeMs > KEEP_MS) await rm(join(folder, name), { force: true })
  }
}

/**
 * `pendingyou question-card --session <thread> --worker <id>`: the thread's worker, detached and quiet. Posts each
 * question's card once its grace is over, and settles each as its hooks mark it, then lets the thread go.
 */
export async function questionWorker(
  io: Io,
  options: { origin: string; session: string; worker: string },
): Promise<number> {
  const { session: thread, worker } = options
  if (!THREAD.test(thread)) return 0
  const started = io.now()
  let client: McpClient | null = null
  let failures = 0
  try {
    while (!io.signal.aborted && io.now() - started < WORKER_MS) {
      const state = await load(io, thread)
      if (!state || state.worker?.id !== worker) return 0
      const job = next(state, io.now())
      if (job.kind === 'done') {
        let done = true
        await change(io, thread, (now) => {
          if (!now || now.worker?.id !== worker) return now
          if (next(now, io.now()).kind !== 'done') {
            done = false
            return now
          }
          delete now.worker
          // What's kept: asks whose card is up, or whose model's card waits, until they're settled.
          now.asks = now.asks.filter((each) => each.card || each.theirs?.length)
          return now.asks.length ? now : null
        })
        if (done) {
          await prune(io).catch(() => {})
          return 0
        }
        continue
      }
      if (!(await record(io, thread, worker, () => {}))) return 0
      if (job.kind === 'wait') {
        await io.sleep(Math.max(50, Math.min(job.ms, 1000)), io.signal)
        continue
      }
      const { ask } = job
      try {
        client ??= await mcpClient(io, state.origin, 'codex', CALL_MS)
        if (job.kind === 'post') {
          const made = await post(io, client, state, ask)
          await record(io, thread, worker, (now) => {
            const mine = now.asks.find((each) => each.id === ask.id)
            if (!mine) return
            delete mine.questions
            if (made.card) mine.card = made.card
            if (made.said) mine.said = made.said
            if (made.refused) mine.failed = true
            if (made.theirs?.length) mine.theirs = made.theirs
            // What a later card of the model's is fitted to, while it's open (0.47.1).
            if (made.card && made.fit) mine.fit = made.fit
            if (made.area) now.area = made.area
            if (!mine.card && !mine.theirs?.length)
              now.asks = now.asks.filter((each) => each.id !== ask.id)
          })
          // Up now: the thread waits on it (an answer here wakes it, even if what we wrote down went meanwhile), and the
          // turn counts as having put it on a card.
          if (made.card) {
            await rememberCard(io, state.origin, thread, made.card.requestId, {
              name: made.card.name,
              title: made.title ?? '',
              blocking: !ask.async,
              cwd: ask.cwd,
            })
            await noteTurnCard(io, ask.turn, `${MARK}${ask.id}\n${made.title ?? ''}`)
            // The model's own card for it that came while this one was being posted (0.47.1): this one goes.
            await questionTwin(io, { origin: state.origin, thread, turn: ask.turn })
          }
        } else if (job.kind === 'drop-read') {
          // Right after the model's own card came: still waiting on the person, and its version. Anything else (answered,
          // handed on, closed) leaves both cards as they are.
          const version = ask.card ? await waitingVersion(client, ask.card) : null
          await record(io, thread, worker, (now) => {
            const mine = now.asks.find((each) => each.id === ask.id)
            if (!mine?.drop) return
            if (version === null) delete mine.drop
            else mine.drop = { ...mine.drop, read: version }
          })
        } else if (job.kind === 'drop') {
          // Its wait is over: withdrawn only if it still waits on the person, unchanged since that first read.
          const card = ask.card as NonNullable<Ask['card']>
          const first = ask.drop?.read as number
          const gone = await withdraw(io, client, state.origin, card, 'duplicate', first)
          if (gone) await forgetCard(io, thread, card.requestId)
          await record(io, thread, worker, (now) => {
            const mine = now.asks.find((each) => each.id === ask.id)
            if (!mine) return
            delete mine.drop
            if (gone && mine.card?.requestId === card.requestId) {
              delete mine.card
              delete mine.fit
              delete mine.covered
            }
          })
        } else if (job.kind === 'read') {
          // Right after the settle: each card still waiting on the person, and its version. Released: changed at once
          // (a change, never a cancel, and only at the version it was read at).
          const reads: Record<string, number> = {}
          if (ask.settle === 'released') {
            if (ask.card) await release(client, ask, ask.card)
          } else {
            const cards = [
              ...(ask.card ? [ask.card] : []),
              ...(ask.settle === 'answered' ? (ask.theirs ?? []) : []),
            ]
            for (const card of cards) {
              const version = await waitingVersion(client, card)
              if (version !== null) reads[card.requestId] = version
            }
          }
          await record(io, thread, worker, (now) => {
            now.asks = now.asks.flatMap((each) => {
              if (each.id !== ask.id) return [each]
              // Nothing left to withdraw (answered in Pending You, closed, or a release done): it's the wake's now.
              if (ask.settle === 'released' || Object.keys(reads).length === 0) return []
              return [{ ...each, reads }]
            })
          })
        } else {
          // Its wait is over: each card withdrawn only if it still waits on the person, unchanged since that first read.
          const how = ask.settle as 'answered' | 'withdrawn'
          const cards = [
            ...(ask.card ? [ask.card] : []),
            ...(how === 'answered' ? (ask.theirs ?? []) : []),
          ]
          for (const card of cards) {
            const first = ask.reads?.[card.requestId]
            if (first === undefined) continue
            if (await withdraw(io, client, state.origin, card, how, first))
              await forgetCard(io, thread, card.requestId)
          }
          await record(io, thread, worker, (now) => {
            now.asks = now.asks.filter((each) => each.id !== ask.id)
          })
        }
        failures = 0
      } catch (error) {
        client = null
        // The sign-in has ended: nothing here can reach Pending You until init runs again.
        if (error instanceof McpFailure && error.code === SIGN_IN_ERROR) {
          await change(io, thread, (now) => (now?.worker?.id === worker ? null : now))
          return 0
        }
        if (failures >= BACKOFF_MS.length) {
          failures = 0
          await record(io, thread, worker, (now) => {
            if (job.kind === 'post')
              now.asks = now.asks.map((each) =>
                each.id === ask.id ? { ...each, failed: true, questions: undefined } : each,
              )
            // A second card it couldn't withdraw stays up (the safe side); the question is still settled as before.
            else if (job.kind === 'drop-read' || job.kind === 'drop')
              now.asks = now.asks.map((each) => {
                if (each.id !== ask.id) return each
                const { drop: _, ...rest } = each
                return rest
              })
            else now.asks = now.asks.filter((each) => each.id !== ask.id)
          })
          continue
        }
        await io.sleep(BACKOFF_MS[failures++] as number, io.signal)
      }
    }
    return 0
  } finally {
    await client?.close().catch(() => {})
  }
}

/** What uninstall takes away: every thread's questions. */
export const removeQuestionFiles = (io: Pick<Io, 'env' | 'home'>) =>
  rm(folderOf(io), { recursive: true, force: true })
