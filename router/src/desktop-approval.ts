import path from 'node:path';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export interface DesktopApprovalObservation {
  threadId: string;
  turnId: string;
  userMessageRef: string;
  provenance: 'observed_local_runtime_storage';
  source: 'desktop_thread_history';
}

/** Match a complete user reply in local Desktop history without returning its text.
 * Local storage is evidence of a persisted runtime item, not cryptographic identity.
 */
export function observeDesktopApproval(
  codexHome: string,
  threadId: string,
  phrase: string,
): DesktopApprovalObservation | null {
  const expected = phrase.trim();
  if (!threadId || !expected || expected.length > 2000) return null;
  const databasePath = path.join(codexHome, 'thread_history_1.sqlite');
  if (!existsSync(databasePath)) return null;
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = database.prepare(`
      SELECT turn_id, item_id, item_json
      FROM thread_items
      WHERE thread_id = ? AND item_type = 'userMessage'
      ORDER BY rollout_ordinal DESC
      LIMIT 20
    `).all(threadId) as Array<{turn_id: string; item_id: string; item_json: string}>;
    for (const row of rows) {
      let item: {type?: unknown; id?: unknown; content?: unknown};
      try { item = JSON.parse(row.item_json); } catch { continue; }
      if (item.type !== 'userMessage' || item.id !== row.item_id || !Array.isArray(item.content)) continue;
      const parts = item.content as Array<{type?: unknown; text?: unknown}>;
      // Mixed image/attachment messages and non-text parts require explicit inspection.
      if (!parts.length || parts.some(part => part.type !== 'text' || typeof part.text !== 'string')) continue;
      const text = parts.map(part => part.text as string).join('\n').trim();
      if (text === expected) {
        return {
          threadId,
          turnId: row.turn_id,
          userMessageRef: row.item_id,
          provenance: 'observed_local_runtime_storage',
          source: 'desktop_thread_history',
        };
      }
    }
    return null;
  } finally {
    database.close();
  }
}
