import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { latestNativeConversation, nativeMessageRefSchema, type NativeMessageRef } from './native-messages.js';
import { hash, type Contract } from './schema.js';

export const naturalScopeKind = z.enum(['request', 'confirmation']);
const proof = {
  observed: nativeMessageRefSchema,
  recordedAt: z.string(),
};
export const naturalApprovalSchema = z.object({
  kind: naturalScopeKind,
  ...proof,
  hash,
  contractVersion: z.number().int().positive(),
  proposal: nativeMessageRefSchema.optional(),
}).strict().superRefine((approval, context) => {
  if (Boolean(approval.proposal) !== (approval.kind === 'confirmation') ||
    (approval.proposal && approval.proposal.threadId !== approval.observed.threadId)) {
    context.addIssue({code:'custom',message:'invalid proposal evidence'});
  }
});
export const naturalDecisionSchema = z.object({
  ...proof,
  kind: z.literal('natural'),
  decision: z.enum(['accepted', 'rejected']),
  candidateDigest: hash,
  deliveryId: z.string(),
  invitation: nativeMessageRefSchema,
}).strict().refine(value => value.invitation.threadId === value.observed.threadId, 'invalid invitation evidence');

// The proposal includes the objective and every in/out scope entry the user is authorizing.
// Keep the exact version binding in a Markdown comment rather than a user-entered code.
export function scopeProposal(taskId: string, contract: Contract, contractHash: string) {
  const list = (entries: string[]) => entries.map(entry => `- ${entry}`).join('\n');
  return [
    `**Proposed work**\n\n${contract.objective}`,
    `**Included**\n\n${list(contract.scope.in)}`,
    ...(contract.scope.out.length ? [`**Excluded**\n\n${list(contract.scope.out)}`] : []),
    'Is this the scope you want me to implement?',
    `<!-- haes-scope ${taskId} v${contract.version} ${contractHash} -->`,
  ].join('\n\n');
}

export function deliveryInvitation(taskId: string, contract: Contract, deliveryId: string, candidateDigest: string) {
  return [
    `**Delivery for review**\n\n${contract.objective}`,
    'Do you accept this delivery?',
    `<!-- haes-delivery ${taskId} v${contract.version} ${deliveryId} ${candidateDigest} -->`,
  ].join('\n\n');
}

const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('’', "'").toLowerCase();
const affirmative = new Set([
  'si', 'dale', 'hazlo', 'implementa', 'implementalo', 'procede', 'eso quiero', 'arreglalo', 'continua',
  'encargate tu', 'adelante', 'de acuerdo', 'correcto', 'yes', 'go ahead', 'do it', 'proceed', 'please proceed',
  'that is what i want', "that's what i want", 'fix it', 'continue', 'take care of it', 'approved',
]);
const accepted = new Set([...affirmative, 'acepto', 'lo acepto', 'aprobado', 'accept', 'i accept', 'looks good']);
const rejected = new Set(['no', 'rechazo', 'no lo acepto', 'no acepto', 'reject', 'i reject', 'do not accept']);
const answer = (text: string) => normalize(text.trim()).replace(/[.!¡¿?]+$/u, '').replace(/^[¡¿]+/u, '').trim().replace(/\s+/gu, ' ');

const politeness = /^(?:(?:please|por favor|ok|okay|si|yes|dale)[,\s]+)*/u;
const requestPrefix = /^(?:can you|could you|would you|i want you to|i would like you to|i'd like you to|quiero que|me gustaria que|puedes|podrias|necesito que)\s+/u;
const sequence = /^(?:then|next|luego|despues|a continuacion)[,\s]+/u;
const actions = new Set([
  'implement','add','build','create','fix','update','change','modify','edit','replace','remove','refactor',
  'write','repair','correct','make','complete','finish',
  'implementa','implementar','implementes','habilita','habilitar','habilites','agrega','agregar','agregues',
  'anade','anadir','anadas','crea','crear','crees','construye','construir','construyas','corrige','corregir',
  'corrijas','arregla','arreglar','arregles','actualiza','actualizar','actualices','cambia','cambiar','cambies',
  'modifica','modificar','modifiques','edita','editar','edites','reemplaza','reemplazar','reemplaces',
  'elimina','eliminar','elimines','refactoriza','refactorizar','refactorices','escribe','escribir','escribas',
  'haz','hagas','termina','terminar','termines','completa','completar','completes',
  'implemente','habilite','agregue','anada','cree','construya','corrija','arregle','actualice','cambie',
  'modifique','edite','reemplace','elimine','refactorice','escriba','haga','gestione','funcione','tenga',
]);
const generic = new Set([...actions,'feature','behavior','scope','with','from','this','that','what','please','into',
  'need','work','file','files','task','the','and','you','our','for','new','only','code','would','could','going',
  'para','sobre','como','quiero','puedes','este','esta','esto','cambio','hacer','una','con','del','que','por','los',
  'las','sin','solo','nuevo','nueva','trabajo','tarea','archivo','archivos','codigo','necesito']);

function tokens(text: string) {
  return (normalize(text).match(/[\p{L}\p{N}_-]{3,}/gu) ?? []).filter(token => !generic.has(token));
}

function topLevelProse(text: string) {
  const clauses: string[] = [];
  let fence: string | undefined;
  let example = false;
  let exampleBody = false;
  for (const line of text.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line.trim() === marker) fence = undefined;
      continue;
    }
    if (fence || /^(?: {4}|\t|\s*>|\s*["“‘]|\s*<!--)/u.test(line)) continue;
    const plain = normalize(line.trim()).replace(/^(?:#{1,6}|[-*+]|\d+[.)])\s+/u,'').replace(/^\[.\]\s+/u,'')
      .replace(/\*\*|__/gu,'');
    if (!plain) {
      if (exampleBody) example = exampleBody = false;
      continue;
    }
    if (/^(?:for example|example|quoted text|hypothetical|por ejemplo|ejemplo|texto citado|supongamos)\b/u.test(plain)) {
      example = true;
      exampleBody = false;
      continue;
    }
    if (example) {
      exampleBody = true;
      continue;
    }
    clauses.push(...plain.split(/(?<=[.!?;])\s+/u));
  }
  return clauses;
}

/** A lexical guard only. The Principal interprets intent and owns the precise contract. */
function explicitImplementation(text: string, contract: Contract) {
  if (text.length > 16000) return false;
  const inScope = new Set(tokens([contract.objective, ...contract.scope.in].join(' ')));
  const clauses = topLevelProse(text);
  const planningOnly = /^(?:for now[,\s]+|por ahora[,\s]+)?(?:(?:only|just) (?:plan|discuss|explain|review|analyze)|(?:do not|don't) (?:implement anything|make (?:any )?changes|change anything|execute anything)|solo (?:planifica|analiza|explica|describe|revisa)|no (?:hagas cambios|cambies nada|implementes nada|ejecutes nada|(?:cambies|modifiques|edites) los archivos))\b/u;
  const stop = /^(?:(?:do not|don't) (?:proceed|implement|execute)|hold off|wait|no (?:procedas|implementes|ejecutes)|espera)[.!?]*$/u;
  const instructions = clauses.map(clause=>clause.replace(politeness,'').replace(sequence,'').replace(politeness,''));
  if (instructions.some(instruction => planningOnly.test(instruction) || stop.test(instruction))) return false;
  return instructions.some(instruction => {
    const direct = instruction.replace(requestPrefix,'');
    const [first, second, ...rest] = direct.split(/\s+/u);
    if (!first || !second) return false;
    if (actions.has(first)) return tokens([second,...rest].join(' ')).some(token => inScope.has(token));
    // Explicit desiderative can address a named system, for example "Quiero que HAES gestione ...".
    return direct!==instruction && inScope.has(first) && actions.has(second) && tokens(rest.join(' ')).some(token => inScope.has(token));
  });
}

function anchored(text: string | undefined, expected: string, marker: string) {
  return Boolean(text?.endsWith(expected) && text.indexOf(marker) === text.lastIndexOf(marker));
}

export async function inspectNativeAuthorization(home: string, threadId: string) {
  const conversation = await latestNativeConversation(home, threadId);
  return conversation?.user.ref;
}

type Challenge =
  | {kind:'request'; contract:Contract; after:number}
  | {kind:'confirmation'; proposal:string; after:number}
  | {kind:'decision'; invitation:string; decision:'accepted'|'rejected'; after:number};

export async function observeNaturalAuthorization(home: string, threadId: string, reference: NativeMessageRef, challenge: Challenge) {
  if (reference.threadId !== threadId) return;
  const conversation = await latestNativeConversation(home, threadId);
  const user = conversation?.user;
  // Freshness is also checked relative to any earlier scope version or delivery invitation.
  const now = Date.now();
  if (!user?.text || !isDeepStrictEqual(user.ref, reference) || user.at < now - 24 * 60 * 60 * 1000 ||
      user.at > now + 60_000 || user.at <= challenge.after) return;
  if (challenge.kind === 'request') {
    if (explicitImplementation(user.text, challenge.contract)) return {observed:user.ref};
    return;
  }
  const preceding = conversation?.preceding;
  if (preceding?.role !== 'assistant' || preceding.at < challenge.after || preceding.at > user.at) return;
  const normalized = answer(user.text);
  if (challenge.kind === 'confirmation') {
    if (affirmative.has(normalized) && anchored(preceding.text, challenge.proposal, '<!-- haes-scope ')) {
      return {observed:user.ref, predecessor:preceding.ref};
    }
    return;
  }
  if ((challenge.decision === 'accepted' ? accepted : rejected).has(normalized) &&
      anchored(preceding.text, challenge.invitation, '<!-- haes-delivery ')) {
    return {observed:user.ref, predecessor:preceding.ref};
  }
}
