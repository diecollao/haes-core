import { createReadStream } from 'node:fs';
import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { observeDesktopApproval } from './desktop-approval.js';

export const nativeThreadId = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function openNativeRollout(home: string, threadId: string, limit: number, requireComplete = false) {
  if (!nativeThreadId.test(threadId)) return;
  const timestamp = Number.parseInt(threadId.replaceAll('-', '').slice(0, 12), 16);
  const paths: string[] = [];
  for (const offset of [-1, 0, 1]) {
    const date = new Date(timestamp + offset * 86400000).toISOString().slice(0, 10).split('-');
    const folder = join(home, 'sessions', ...date);
    const files = await readdir(folder, {withFileTypes:true}).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files) {
      if ((requireComplete || file.isFile()) && file.name.startsWith('rollout-') && file.name.endsWith(`-${threadId}.jsonl`)) paths.push(join(folder,file.name));
    }
  }
  if (!paths.length) return;
  if (paths.length !== 1) {
    if (requireComplete) throw new Error('Multiple transcripts for the native thread.');
    return;
  }
  const file = paths[0]!;
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || !stat.size || stat.size > limit) {
    if (requireComplete) throw new Error('The native transcript is unreadable or outside the evidence budget.');
    return;
  }
  return createReadStream(file, {encoding:'utf8',end:stat.size - 1});
}

export type ApprovalObservation = {
  source: 'local_transcript' | 'desktop_thread_history';
  threadId: string;
  itemLine?: number;
  messageId?: string;
  turnId?: string;
};

/** Observes a user-role event in local Codex evidence. The host filesystem is trusted. */
export async function observeApproval(home: string, reference: string, phrase: string): Promise<ApprovalObservation | undefined> {
  const threadId = reference.startsWith('native:') ? reference.slice(7) : '';
  if (!nativeThreadId.test(threadId)) return;
  const desktop=observeDesktopApproval(home,threadId,phrase);
  if(desktop)return {source:desktop.source,threadId:desktop.threadId,turnId:desktop.turnId,messageId:desktop.userMessageRef};
  const stream = await openNativeRollout(home,threadId,512 * 1024 * 1024);
  if (!stream) return;
  const lines = createInterface({input:stream,crlfDelay:Infinity});
  let itemLine = 0;
  let observedTurn: string | undefined;
  let confirmedThread = false;
  let match: ApprovalObservation | undefined;
  try {
    for await (const line of lines) {
      itemLine++;
      // Avoid parsing tool output and code when they cannot affect approval.
      if (!line.includes('session_meta') && !line.includes('task_started') && !line.includes(phrase)) continue;
      let entry;
      try { entry=JSON.parse(line); } catch { continue; } // Concurrent append may leave a partial tail.
      const item=entry.payload;
      if (entry.type==='session_meta') {
        confirmedThread=item?.id===threadId;
        if (!confirmedThread) return;
      }
      if (entry.type==='event_msg' && item?.type==='task_started' && typeof item.turn_id==='string') observedTurn=item.turn_id;
      if (!confirmedThread || entry.type!=='response_item' || item?.role!=='user' || !Array.isArray(item.content)) continue;
      const input=item.content.filter((part:{type?:string})=>part?.type==='input_text');
      if (input.length!==1 || typeof input[0].text!=='string' || input[0].text.trim()!==phrase) continue;
      match={source:'local_transcript',threadId,itemLine,...(observedTurn?{turnId:observedTurn}:{})};
    }
    return match;
  } finally {
    lines.close();
    stream.destroy();
  }
}
