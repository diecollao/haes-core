import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { nativeThreadId, openNativeRollout } from './approval.js';
export const nativeMessageId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/);
const reference = { threadId: z.string().regex(nativeThreadId), turnId: nativeMessageId, messageId: nativeMessageId };
export const nativeMessageRefSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('desktop_thread_history'), ...reference }).strict(),
  z.object({ source: z.literal('local_transcript'), ...reference, itemLine: z.number().int().positive() }).strict(),
]);
export type NativeMessageRef = z.infer<typeof nativeMessageRefSchema>;

const maximumItemLength = 64 * 1024;
const historyLimit = 24;
const visiblePhases = ['commentary', 'final_answer', 'final'];
type NativeMessage = {
  role: 'user' | 'assistant';
  ref: NativeMessageRef;
  at: number;
  text?: string;
};
type Conversation = { user: NativeMessage; preceding?: NativeMessage };

function textParts(value: unknown, expectedType: string) {
  if (!Array.isArray(value) || !value.length ||
    !value.every(part => part?.type === expectedType && typeof part.text === 'string')) return;
  const text: string = value.map(part => part.text).join('\n').trim();
  if (text && text.length <= maximumItemLength) return text;
}

function visibleAssistant(item: {phase?: unknown; channel?: unknown}, outerChannel?: unknown) {
  const visible = (value: unknown) => typeof value === 'string' && visiblePhases.includes(value);
  return visible(item.phase) && (item.channel == null || visible(item.channel)) &&
    (outerChannel == null || visible(outerChannel));
}

type DesktopItem = { turn_id: string; item_id: string; created_at_ms: number; rollout_ordinal: number;
  item_type: 'userMessage' | 'agentMessage'; content: string | null };

function desktopItem(threadId: string, row: DesktopItem): NativeMessage | undefined {
  const parsed = nativeMessageRefSchema.safeParse({
    source: 'desktop_thread_history', threadId, turnId: row.turn_id, messageId: row.item_id,
  });
  if (!parsed.success || !Number.isSafeInteger(row.created_at_ms) || row.created_at_ms <= 0) return;
  const role = row.item_type === 'userMessage' ? 'user' : 'assistant';
  let text: string | undefined;
  try {
    const item = row.content ? JSON.parse(row.content) : undefined;
    if (item?.type === row.item_type && item.id === row.item_id) {
      text = role === 'user' ? textParts(item.content, 'text') :
        visibleAssistant(item) && typeof item.text === 'string' ? item.text.trim() : undefined;
    }
  } catch { /* Invalid content cannot establish authorization. */ }
  return { role, ref: parsed.data, at: row.created_at_ms, ...(text ? {text} : {}) };
}

const desktopColumns = `turn_id, item_id, created_at_ms, rollout_ordinal, item_type,
  CASE WHEN length(item_json) <= ${maximumItemLength} THEN item_json END AS content`;

function desktopConversation(home: string, threadId: string): Conversation | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(home, 'thread_history_1.sqlite'), {readOnly:true});
    db.exec('BEGIN');
    const latest = db.prepare(`SELECT ${desktopColumns} FROM thread_items
      WHERE thread_id = ? AND item_type = 'userMessage'
      ORDER BY rollout_ordinal DESC LIMIT 1`).get(threadId) as DesktopItem | undefined;
    if (!latest) return;
    const user = desktopItem(threadId, latest);
    if (!user) return;
    const previous = db.prepare(`SELECT ${desktopColumns} FROM thread_items
      WHERE thread_id = ? AND rollout_ordinal < ? AND (item_type = 'userMessage' OR
        (item_type = 'agentMessage' AND CASE WHEN length(item_json) <= ${maximumItemLength} AND json_valid(item_json)
          THEN json_extract(item_json,'$.phase') IN (?, ?, ?) AND
            coalesce(json_extract(item_json,'$.channel'),'final') IN (?, ?, ?) END))
      ORDER BY rollout_ordinal DESC LIMIT 1`).get(threadId, latest.rollout_ordinal, ...visiblePhases, ...visiblePhases) as DesktopItem | undefined;
    return {user, preceding: previous ? desktopItem(threadId, previous) : undefined};
  } catch { /* A headless or unsupported Desktop database can have a scoped rollout. */ }
  finally { db?.close(); }
}

function isRealRolloutUser(item: any) {
  const kinds = item?.internal_chat_message_metadata_passthrough?.content_item_kinds;
  return item?.role === 'user' && Array.isArray(kinds) &&
    kinds.some(kind => typeof kind === 'string' && kind.startsWith('user.'));
}

function rolloutItem(threadId: string, item: any, itemLine: number, at: number, turnId?: string, channel?: unknown): NativeMessage | undefined {
  const metadata = item?.internal_chat_message_metadata_passthrough;
  const parsed = nativeMessageRefSchema.safeParse({
    source:'local_transcript', threadId, turnId:metadata?.turn_id ?? turnId, messageId:item?.id, itemLine,
  });
  if (!parsed.success || !Number.isSafeInteger(at) || at <= 0) return;
  if (item.role === 'user') {
    // The host persists AGENTS.md and environment context under role=user too.
    const kinds = metadata?.content_item_kinds;
    if (!isRealRolloutUser(item) || !Array.isArray(kinds)) return;
    const text = kinds.every(kind => kind === 'user.text') && kinds.length === item.content?.length
      ? textParts(item.content, 'input_text') : undefined;
    return {role:'user', ref:parsed.data, at, ...(text ? {text} : {})};
  }
  if (item.role === 'assistant' && visibleAssistant(item,channel)) {
    const text = textParts(item.content, 'output_text');
    return {role:'assistant', ref:parsed.data, at, ...(text ? {text} : {})};
  }
}

function desktopUserMessages(home: string, threadId: string) {
  const file = join(home, 'thread_history_1.sqlite');
  if (!existsSync(file)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, {readOnly:true});
    const rows = db.prepare(`SELECT ${desktopColumns} FROM thread_items
      WHERE thread_id = ? AND item_type = 'userMessage'
      ORDER BY rollout_ordinal DESC LIMIT ?`).all(threadId, historyLimit) as DesktopItem[];
    // A malformed user event must not hide a later revocation.
    const messages = rows.reverse().map(row => desktopItem(threadId, row));
    if (messages.every(message => message !== undefined)) return messages;
  } catch { /* Present but unreadable evidence cannot prove an older request current. */ }
  finally { db?.close(); }
}

async function scanRollout(home: string, threadId: string, observe: (message: NativeMessage) => void, usersOnly = false) {
  const stream = await openNativeRollout(home, threadId, 64 * 1024 * 1024, usersOnly);
  if (!stream) return;
  const lines = createInterface({input:stream,crlfDelay:Infinity});
  let scoped = false;
  let itemLine = 0;
  let turnId: string | undefined;
  try {
    for await (const line of lines) {
      itemLine++;
      if (!line.includes('"session_meta"') && !line.includes('"task_started"') &&
          !(line.includes('"response_item"') &&
            (usersOnly ? /"role"\s*:\s*"user"/ : /"role"\s*:\s*"(?:user|assistant)"/).test(line))) continue;
      if (!usersOnly && line.length > maximumItemLength) return false;
      let entry;
      try { entry = JSON.parse(line); }
      catch { if (usersOnly) return false; else continue; }
      const item = entry.payload;
      if (entry.type === 'session_meta') {
        if (item?.id !== threadId) return false;
        scoped = true;
      }
      if (!scoped) continue;
      if (entry.type === 'event_msg' && item?.type === 'task_started') turnId = item.turn_id;
      if (entry.type !== 'response_item' || item?.type !== 'message') continue;
      const message = rolloutItem(threadId, item, itemLine, Date.parse(entry.timestamp), turnId, entry.channel);
      if (message) observe(message);
      else if (usersOnly && isRealRolloutUser(item)) return false;
    }
    return scoped;
  } finally {
    lines.close();
    stream.destroy();
  }
}

async function rolloutConversation(home: string, threadId: string): Promise<Conversation | undefined> {
  let previous: NativeMessage | undefined;
  let latest: Conversation | undefined;
  const complete = await scanRollout(home, threadId, message => {
    if (message.role === 'user') latest = {user:message, preceding:previous};
    previous = message;
  });
  if (complete) return latest;
}

/** Reconcile both local stores so a newer user reply in either store can veto a request. */
export async function recentNativeUserMessages(home: string, threadId: string) {
  if (!nativeThreadId.test(threadId)) return [];
  const desktop = desktopUserMessages(home, threadId);
  if (!desktop) return [];
  const rollout: NativeMessage[] = [];
  const complete = await scanRollout(home, threadId, message => {
    if (message.role !== 'user') return;
    rollout.push(message);
    if (rollout.length > historyLimit) rollout.shift();
  }, true).catch(() => false);
  if (complete === false) return [];
  // A request before the retained suffix of either store cannot establish that
  // all later messages were checked. Preserve both native references for duplicates.
  const oldest = Math.max(desktop.length === historyLimit ? desktop[0]?.at ?? 0 : 0,
    rollout.length === historyLimit ? rollout[0]?.at ?? 0 : 0);
  return [...rollout, ...desktop].filter(message => message.at >= oldest).sort((a, b) => a.at - b.at);
}

/** Read only the registered evaluator thread. Text stays inside the authorization check. */
export async function latestNativeConversation(home: string, threadId: string): Promise<Conversation | undefined> {
  if (!nativeThreadId.test(threadId)) return;
  const desktop = desktopConversation(home, threadId);
  const rollout = await rolloutConversation(home, threadId).catch(() => undefined);
  if (!desktop || !rollout) return desktop ?? rollout;
  if (desktop.user.ref.turnId === rollout.user.ref.turnId && desktop.user.text === rollout.user.text) return desktop;
  return rollout.user.at > desktop.user.at ? rollout : desktop;
}
