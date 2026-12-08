import { createHash } from 'node:crypto';
import { z } from 'zod';
import { nativeMessageRefSchema, recentNativeUserMessages } from './native-messages.js';
import { topLevelProse } from './native-prose.js';

const day = 24 * 60 * 60 * 1000;
const futureTolerance = 60_000;
const personalProjects = '(?:all (?:of )?my personal (?:projects|repositories|repos)|(?:each|every) (?:of )?my personal (?:projects|repositories|repos)|tod[oa]s mis (?:proyectos|repositorios|repos) personales)';
const personalScope = new RegExp('^' + personalProjects + '$', 'u');
const adoptedContext = '(?:(?:y )?como (?:hace poco |ya )?(?:implemente|instale|configure) (?:tambien )?ha(?:es|as),? )?';
const personalOutcome = new RegExp('^' + adoptedContext + '(?:(?:quiero|necesito) )?que ' + personalProjects +
  ' queden (?:usando|utilizando) haes,? (?:queden|esten) inicializad[oa]s[.!]*$', 'u');
const ensurePersonal = new RegExp('^(?:ensure|make sure) ' + personalProjects + ' (?:use|are using|are initialized (?:with|for)) haes[.!?]*$', 'u');
const focus = /^(?:only|just|solo|solamente)\s+/u;
const requestIntroduction = /^(?:(?:please|por favor)[,\s]+|(?:quiero que|necesito que|puedes|podrias|can you|could you|i want you to)\s+)*/u;
const initialize = /^(?:init(?:ialize|ialise)?|iniciali(?:z(?:a|ar|as|aras|alos)|c(?:e|es)))\b/u;
const update = /^(?:update|upgrade|actuali(?:z(?:a|ar|as|alos)|c(?:e|es)))\b/u;
const pairedUpdate = /^\s+(?:and|or|y|o)\s+(?:update|upgrade|actuali(?:z(?:a|ar)|c(?:e|es)))\b/u;
const pairedInit = /^\s+(?:and|or|y|o)\s+(?:init(?:ialize|ialise)?|iniciali(?:z(?:a|ar)|c(?:e|es)))\b/u;
const stop = /^(?:no|(?:stop|wait)(?: now| here)?|hold off|cancel(?: this| that| it| all| the task|a|ar|alo|a todo)?|deten(?:te|lo)?|pausa(?:lo)?|espera(?: ahora)?)[.!?]*$/u;
const limitation = /\b(?:except|excluding|exclude|skip|excepto|salvo|a excepcion de|exclu(?:ir|ye|yas)|omite|deja fuera|leave out)\b/u;
const planningOnly = /\b(?:(?:only|just) (?:plan|explain|review|list|inspect)|(?:solo|solamente) (?:planifica|analiza|explica|revisa|lista|inspecciona)|plan only|read-only|solo lectura|sin (?:hacer cambios|aplicar|escribir)|without (?:writing|applying|making changes))\b/u;
const adoptionAction = '(?:init(?:ialize|ialise)?|adopt|update|upgrade|apply|install|iniciali[zc]\\p{L}*|adopt\\p{L}*|actuali[zc]\\p{L}*|apli[qc]\\p{L}*|instal\\p{L}*)';
const withdrawal = new RegExp('\\b(?:(?:do not|don\\x27t|never)(?: (?:want|need)(?: you)?(?: to)?)?|' +
  'no(?: (?:quiero|necesito|autorizo)(?: que)?)?(?: (?:lo|la|los|las))?) ' + adoptionAction + '\\b', 'u');
const revoked = /\b(?:(?:do not|don't|never) (?:proceed|continue|do it|make changes)|no (?:procedas|continues|sigas|hagas cambios|lo hagas|toques)|(?:cancel(?:a|ar)?|pause|pausa|deten|detente|revert|revierte|deshaz|rollback) (?:la |el |the )?(?:haes|adopcion|inicializacion|adoption|initialization|update|upgrade|actualizacion)|hold off)\b/u;
const conditional = /\b(?:only if|provided that|unless|solo si|a condicion de|siempre y cuando|cuando te (?:avise|confirme)|when i confirm)\b/u;

type Operation = 'init' | 'update';
export type RepositoryRequestTarget = { names: string[]; personal: boolean };
export const repositoryRequestEvidenceSchema = z.object({
  observed: nativeMessageRefSchema,
  messageDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  scope: z.enum(['named-repository', 'personal-projects']),
}).strict();

function scopeForTargets(clause: string, target: RepositoryRequestTarget) {
  // Only a list of direct objects can name destinations. Names in later
  // publication instructions, side comments or examples do not extend it.
  const direct = clause.trim().replace(/[.!?]+$/u, '');
  if (personalScope.test(direct)) return target.personal ? 'personal-projects' : undefined;
  const names = direct.split(/\s*,\s*|\s+(?:and|y)\s+/u).map(name => name
    .replace(/^(?:(?:and|y|the|el|la)\s+)*(?:repository|repo|project|repositorio|proyecto)\s+/u, '')
    .replace(/^[\s\x60"“‘']+|[\s\x60"”’'.?!]+$/gu, ''));
  if (!names.length || !names.every(name => /^[\p{L}\p{N}_.\/-]+$/u.test(name))) return;
  if (names.some(name => target.names.includes(name))) return 'named-repository';
}

function disposition(text: string, operation: Operation, target: RepositoryRequestTarget) {
  // An inline quotation may supply an individual name. Its words cannot supply
  // the command or the broad scope category.
  const clauses = topLevelProse(text);
  const unquoted = clauses.map(clause => clause.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|\x60[^\x60]*\x60/gu, ''));
  const instructions = unquoted.map(clause => clause.replace(requestIntroduction, ''));
  const commands = instructions.map(clause => clause.replace(focus, ''));
  if (text.length > 16000 || instructions.some(clause => stop.test(clause) || limitation.test(clause) ||
      planningOnly.test(clause) || revoked.test(clause) || withdrawal.test(clause) || conditional.test(clause) ||
      /^(?:ya )?no (?:quiero|necesito|autorizo) que\b.*\bhaes\b/u.test(clause))) return 'block';
  // A focused follow-up can replace a broader request. An incomplete
  // restriction cannot leave the earlier permission available.
  let relevant = instructions.some(clause => focus.test(clause));
  for (const [index, command] of commands.entries()) {
    if (!/\bhaes\b/u.test(command)) continue;
    if (personalOutcome.test(unquoted[index]!) || ensurePersonal.test(command)) {
      if (target.personal) return 'personal-projects';
      relevant = true;
      continue;
    }
    const init = initialize.exec(command);
    const upgrade = update.exec(command);
    if (!init && !upgrade) continue;
    const action = init ?? upgrade!;
    const paired = (init ? pairedUpdate : pairedInit).exec(command.slice(action[0].length));
    if (!(operation === 'init' ? init || paired : upgrade || paired)) continue;
    relevant = true;
    const tail = clauses[index]!.replace(requestIntroduction, '').replace(focus, '').slice(action[0].length + (paired?.[0].length ?? 0)).trim();
    const targets = /^(?:haes\s+(?:in|on|for|en|para|dentro de)\s+(.+)|(.+?)\s+(?:with|using|con|usando)\s+haes[.!?]*)$/u.exec(tail);
    if (!targets) continue;
    const direct = targets[1] ?? targets[2];
    if (!direct) continue;
    const scope = scopeForTargets(direct, target);
    if (scope) return scope;
  }
  if (relevant) return 'block';
}

export async function observeRepositoryRequest(
  home: string, threadId: string, operation: Operation, target: RepositoryRequestTarget,
  messageId?: string, after = 0,
) {
  const now = Date.now();
  const messages = await recentNativeUserMessages(home, threadId);
  for (let index = messages.length - 1; index >= 0; index--) {
    const user = messages[index]!;
    if (!user.text || user.at > now + futureTolerance) return;
    if (user.at < now - day || user.at <= after) return;
    const scope = disposition(user.text, operation, target);
    if (!scope) continue;
    if (scope === 'block') return;
    const selected = messageId ? messages.find(item => item.ref.messageId === messageId &&
      item.ref.turnId === user.ref.turnId && item.text === user.text) : user;
    if (!selected || messages.some(item => item.text !== user.text &&
        (item.ref.messageId === selected.ref.messageId || item.at === user.at))) return;
    return {
      observed: selected.ref, messageDigest: createHash('sha256').update(user.text).digest('hex'), scope,
    };
  }
}
