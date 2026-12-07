import type { Catalog, Contract, DecisionHints } from './schema.js';
import { z } from 'zod';
import { binding, risk as riskSchema, complexity as complexitySchema, domain as domainSchema, role as roleSchema, id, effort } from './schema.js';

export const recommendationSchema = z.object({
  source: z.literal('deterministic_policy'),
  risk: riskSchema,
  complexity: complexitySchema,
  domain: domainSchema,
  uncertainty: z.boolean(),
  recommended: binding,
  hardFloor: binding,
  requiredReviews: z.array(z.object({
    requiredRole: id,
    specialistId: id.nullable(),
    role: roleSchema.nullable(),
    fixedBinding: z.boolean(),
    model: z.string().optional(),
    effort: effort.optional(),
    fallback: z.boolean(),
    gap: z.string().nullable(),
  }).strict()).max(15),
  blocked: z.boolean(),
  issues: z.array(z.string().max(2000)).max(30),
  execution: z.object({
    strategy: z.enum(['parallel_bounded','sequential']),
    orchestratorSlots: z.literal(1),
    maxSpecialists: z.number().int().min(0).max(5),
    recommendedImplementationSpecialists: z.number().int().min(0).max(5),
    maxConcurrentAgents: z.number().int().min(1).max(6),
    nestedAllowed: z.boolean(),
  }).strict(),
  limitations: z.array(z.string().max(2000)).max(10),
  rationale: z.array(z.string().max(2000)).max(8).optional(),
}).strict();

const ranks = {low:0,medium:1,high:2,xhigh:3,max:4,ultra:5};
const risks = {low:0,medium:1,high:2,critical:3};
const complexities = {trivial:0,standard:1,complex:2,critical:3,unknown:2};
type Binding = z.infer<typeof binding>;
export const topBinding = {model:'gpt-6.2-sol',effort:'xhigh'} as const;
const lunaModel = 'gpt-6-luna';
const terraModel = 'gpt-6.1-terra';
const routingEfforts = ['low', 'medium', 'high', 'xhigh'] as const;
const routingModels = new Set([lunaModel, terraModel, 'gpt-6.1-sol', topBinding.model]);
const effortByDepth = {
  direct: 'low',
  standard: 'medium',
  deep: 'high',
  exceptional: 'xhigh',
} as const;

export function available(catalog: Catalog, model: string, effort: string): boolean {
  return catalog.models.some(m => m.id === model && m.efforts.some(e=>e === effort));
}
export function withinRoutingLimit(candidate: Binding, catalog?: Catalog): boolean {
  if (catalog?.haesRolePolicy) return catalog.models.some(m => m.id === candidate.model && m.efforts.includes(candidate.effort));
  return routingModels.has(candidate.model) && ranks[candidate.effort] <= ranks[topBinding.effort];
}
export function meetsFloor(candidate: Binding, floor: Binding, catalog?: Catalog): boolean {
  const legacyStandardSol = floor.model === topBinding.model && ranks[floor.effort] <= ranks.medium
    && candidate.model === 'gpt-6.1-sol';
  return withinRoutingLimit(candidate,catalog) && (candidate.model === floor.model || legacyStandardSol)
    && ranks[candidate.effort] >= ranks[floor.effort];
}
function workModel(
  workType: NonNullable<Contract['routingSignals']>['workType'] | undefined,
  risk: Contract['risk'],
  complexity: Contract['complexity'],
  domain: Contract['domain'],
) {
  if (workType === 'bounded_research' && risk === 'low') {
    return {model:lunaModel, reason:'Bounded low-risk research qualifies for Luna.'};
  }
  if (workType === 'visual' || (!workType && domain === 'frontend')) {
    return {model:terraModel, reason:'Visual or frontend work qualifies for Terra at this risk and complexity.'};
  }
  if (!workType && risk === 'low' && complexity === 'trivial') {
    return {model:lunaModel, reason:'The legacy contract describes trivial low-risk work.'};
  }
  return {model:topBinding.model, reason:'Implementation or work outside the Luna and Terra routes requires Sol.'};
}

export function recommend(
  contract: Contract,
  catalog: Catalog,
  hints?: DecisionHints,
  predicates?: Array<{name:string;probability:number}>,
  registered?: Binding,
) {
  const rolePolicy=catalog.haesRolePolicy;
  const domain=(!['general','unknown'].includes(contract.domain) || !hints || hints.domain==='unknown')?contract.domain:hints.domain;
  const domains=[contract.domain,...(hints?[hints.domain]:[])];
  let risk = hints && risks[hints.risk] > risks[contract.risk] ? hints.risk : contract.risk;
  if(domains.some(d=>['security','data','money','concurrency','distributed'].includes(d)) && risks[risk]<2)risk='high';
  let complexity = hints && complexities[hints.complexity] > complexities[contract.complexity] ? hints.complexity : contract.complexity;
  const signals = contract.routingSignals;
  const expectedDomain = signals?.workType === 'bounded_research' ? 'research' : signals?.workType === 'visual' ? 'frontend' : undefined;
  const conflictingDomain = expectedDomain && (
    contract.domain !== expectedDomain || domains.some(d => d !== expectedDomain && d !== 'general')
  );
  const uncertainty = contract.complexity === 'unknown' || contract.domain === 'unknown'
    || !!conflictingDomain || (!!hints && (hints.confidence < 0.8 || hints.domain === 'unknown' || hints.complexity === 'unknown'));
  if (uncertainty && complexities[complexity] < 2) complexity = 'complex';
  if(predicates?.some(p=>p.name==='complex_reasoning' && p.probability>=0.5) && complexities[complexity]<2)complexity='complex';
  const elevated = risks[risk] >= 2 || complexities[complexity] >= 2;
  const critical = risk === 'critical' || complexity === 'critical'
    || (elevated && domains.some(d => ['concurrency','distributed','architecture'].includes(d)));
  const rationale = [
    signals
      ? `Contract signals: ${signals.workType} work, ${signals.reasoningDepth} reasoning depth.`
      : 'The contract has no structured routing signals. The baseline risk, complexity and domain policy applies.',
    `Effective risk: ${risk}. Complexity: ${complexity}. Domain: ${domain}.`,
  ];
  if (uncertainty) rationale.push('Unknown, low-confidence or conflicting signals require conservative routing.');
  const configuredBinding=critical && rolePolicy?.escalation ? rolePolicy.escalation : rolePolicy?.lead;
  const work:{model:string;reason:string} = contract.haes && rolePolicy
    ? {model:configuredBinding!.model,
      reason:critical && rolePolicy.escalation ? 'Explicit critical-risk escalation binding.' : 'Configured HAES Engineering Lead binding.'}
    : critical
    ? {model:topBinding.model, reason:'Critical risk, complexity or architecture requires Sol 6.2/xhigh.'}
    : elevated
      ? {model:topBinding.model, reason:'Elevated risk or work complexity requires Sol 6.2.'}
      : workModel(signals?.workType, risk, complexity, domain);
  const baseEffort = critical ? 'xhigh' : elevated ? 'high' : complexity === 'trivial' && risk === 'low' ? 'low' : 'medium';
  const depthEffort = signals ? effortByDepth[signals.reasoningDepth] : baseEffort;
  const hardFloor: Binding = contract.haes ? configuredBinding ?? topBinding
    : {model:work.model, effort:ranks[depthEffort] > ranks[baseEffort] ? depthEffort : baseEffort};
  if(contract.haes) rationale.push(rolePolicy
    ? `Material execution uses the configured HAES Lead binding${configuredBinding===rolePolicy.escalation ? ' after explicit critical-risk escalation' : ''}.`
    : 'Material execution requires a native Engineering Lead using Sol 6.2/xhigh.');
  else rationale.push(work.reason, `Minimum effort: ${baseEffort} from risk and work complexity, ${depthEffort} from depth or the baseline, yielding ${hardFloor.effort}.`);

  const issues: string[] = [];
  let selected = hardFloor;
  if (contract.override) {
    if (!withinRoutingLimit(contract.override,catalog)) issues.push('Approved override uses a model or effort outside the routing policy; amend and reapprove the contract.');
    else if (!meetsFloor(contract.override,hardFloor,catalog)) issues.push('Approved override violates the required model/effort floor; amend and reapprove the contract.');
    else {
      selected = contract.override;
      rationale.push('The approved override meets the routing floor.');
    }
  } else if (registered && meetsFloor(registered, hardFloor,catalog) && available(catalog, registered.model, registered.effort)) {
    selected = {model:registered.model, effort:registered.effort};
    rationale.push('The registered orchestrator meets the current floor and its binding remains available.');
  } else {
    const supportedEfforts:readonly (keyof typeof ranks)[]=rolePolicy ? ['low','medium','high','xhigh','max','ultra'] : routingEfforts;
    const supportedEffort = supportedEfforts
      .find(e => ranks[e] >= ranks[hardFloor.effort] && available(catalog, hardFloor.model, e));
    if (supportedEffort && supportedEffort !== hardFloor.effort) {
      selected = {model:hardFloor.model, effort:supportedEffort};
      rationale.push(`The catalog supports ${supportedEffort} as the lowest available effort above the ${hardFloor.effort} floor.`);
    }
  }
  if (!available(catalog,selected.model,selected.effort)) issues.push(`Required model/effort unavailable: ${selected.model}/${selected.effort}. No downgrade permitted.`);
  const requiredRoles = new Set(contract.requiredReviews);
  if(predicates?.some(p=>p.name==='specialist_review' && p.probability>=0.5))requiredRoles.add('reviewer');
  if (elevated) requiredRoles.add('reviewer');
  if (domains.some(d=>['security','money','data'].includes(d))) requiredRoles.add('security_reviewer');
  if (domains.some(d=>['architecture','concurrency','distributed'].includes(d))) requiredRoles.add('architecture_reviewer');
  if(contract.project)for(const mapping of catalog.projectReviewPolicies ?? [])
    if(mapping.project===contract.project && domains.some(d=>mapping.domain.includes(d)))
      for(const name of mapping.specialistIds)requiredRoles.add(name);
  const reviews = [...requiredRoles].map(requiredRole => {
    const knownRole=['reviewer','security_reviewer','architecture_reviewer','docs_researcher','worker','explorer','project_specialist','orchestrator'].includes(requiredRole);
    const exact = catalog.specialists.find(s => (knownRole?s.role===requiredRole:s.id===requiredRole) && (!s.project || s.project===contract.project));
    const fallback = requiredRole !== 'reviewer' && !critical ? catalog.specialists.find(s=>s.role === 'reviewer' && !s.project) : undefined;
    const found = exact ?? fallback;
    if (!exact) issues.push(`Missing required reviewer: ${requiredRole}. General fallback may investigate, but cannot fulfill this required specialty.`);
    return {requiredRole, specialistId:found?.id ?? null, role:found?.role ?? null, fixedBinding:found?.fixedBinding ?? false,
      ...(found?.model ? {model:found.model,...(found.effort?{effort:found.effort}:{})}:{}),
      fallback:!exact && !!fallback, gap:!exact ? `${requiredRole} unavailable; ${fallback ? 'bounded general review only':'blocked'}`:null};
  });
  const independent=contract.independentWorkstreams.length>1 && (contract.haes || predicates?.some(p=>p.name==='independent' && p.probability>=0.8)) && !predicates?.some(p=>p.name==='sequential' && p.probability>=0.5);
  return recommendationSchema.parse({source:'deterministic_policy' as const, risk, complexity, domain, uncertainty,
    recommended:selected, hardFloor, requiredReviews:reviews, blocked:issues.length > 0, issues, rationale,
    execution:{strategy:independent?'parallel_bounded':'sequential', orchestratorSlots:1, maxSpecialists:Math.max(0,Math.min(5,catalog.runtime.maxConcurrentAgents-1)), recommendedImplementationSpecialists:independent?Math.min(contract.independentWorkstreams.length,catalog.runtime.maxConcurrentAgents-1):0, maxConcurrentAgents:catalog.runtime.maxConcurrentAgents,
      nestedAllowed:catalog.runtime.nestedSupportVerified},
    limitations:['Recommendations do not spawn native agents. Runtime execution and identity are reported by the caller, not independently observed.','Explicit user approval is structurally recorded; this MCP server cannot authenticate the user or evidence references.']});
}
export type Recommendation = ReturnType<typeof recommend>;
