export interface WorkUnit {
  task_id: string;
  objective: string;
  dependencies: string[];
  owned_files: string[];
  read_scope: string[];
  write_scope: string[];
  context_refs: string[];
  interface_contract: string;
  invariants: string[];
  acceptance_criteria: string[];
  verification: string[];
  assigned_model: string;
  reasoning_effort: string;
  execution_status: 'pending' | 'running' | 'completed' | 'failed' | 'blocked';
  escalation_policy: string;
  estimated_duration_ms?: number;
}
export interface PlanAnalysis {
  topologicalOrder: string[];
  ready: string[];
  criticalPath: string[];
  criticalPathWeight: number;
  weightUnit: 'milliseconds' | 'tasks';
}
function normalizedScope(value: string): string {
  const path = value.replaceAll('\\', '/').replace(/\/$/, '');
  if (!path || path.startsWith('/') || path.includes(':') || path.split('/').some(part => part === '..' || part === '' || part === '.' || /[. ]$/.test(part))) throw new Error('INVALID_WRITE_SCOPE');
  if (/[*?\[\]{}]/.test(path)) throw new Error('EXPLICIT_WRITE_SCOPE_REQUIRED');
  return path.toLowerCase();
}
function overlaps(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}
export function analyzePlan(tasks: WorkUnit[]): PlanAnalysis {
  if (!tasks.length || tasks.length > 100) throw new Error('INVALID_PLAN_SIZE');
  const byId = new Map(tasks.map(task => [task.task_id, task]));
  if (byId.size !== tasks.length) throw new Error('DUPLICATE_TASK');
  const hasDurations = tasks.every(task => task.estimated_duration_ms !== undefined);
  const scopes = new Map<string, string[]>();
  for (const task of tasks) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(task.task_id) || !task.objective || !task.interface_contract || !task.assigned_model || !task.reasoning_effort || !task.escalation_policy || !task.acceptance_criteria.length || !task.verification.length) throw new Error('INCOMPLETE_WORK_UNIT');
    if (new Set(task.dependencies).size !== task.dependencies.length || task.dependencies.some(id => !byId.has(id))) throw new Error('INVALID_DEPENDENCY');
    if (task.estimated_duration_ms !== undefined && (!Number.isFinite(task.estimated_duration_ms) || task.estimated_duration_ms < 0)) throw new Error('INVALID_DURATION');
    const writes = task.write_scope.map(normalizedScope);
    if (task.owned_files.some(file => !writes.some(scope => normalizedScope(file) === scope || normalizedScope(file).startsWith(`${scope}/`)))) throw new Error('OWNERSHIP_OUTSIDE_WRITE_SCOPE');
    scopes.set(task.task_id, writes);
  }
  const order: string[] = [];
  const visiting = new Set<string>();
  const ancestors = new Map<string, Set<string>>();
  function visit(task: WorkUnit): Set<string> {
    const known = ancestors.get(task.task_id);
    if (known) return known;
    if (visiting.has(task.task_id)) throw new Error('DEPENDENCY_CYCLE');
    visiting.add(task.task_id);
    const prior = new Set<string>();
    for (const id of task.dependencies) {
      prior.add(id);
      for (const ancestor of visit(byId.get(id)!)) prior.add(ancestor);
    }
    visiting.delete(task.task_id);
    ancestors.set(task.task_id, prior);
    order.push(task.task_id);
    return prior;
  }
  for (const task of tasks) visit(task);
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const left = tasks[i]!;
      const right = tasks[j]!;
      if (ancestors.get(left.task_id)!.has(right.task_id) || ancestors.get(right.task_id)!.has(left.task_id)) continue;
      if (scopes.get(left.task_id)!.some(a => scopes.get(right.task_id)!.some(b => overlaps(a, b)))) throw new Error(`CONCURRENT_WRITE_CONFLICT:${left.task_id}:${right.task_id}`);
    }
  }
  const paths = new Map<string, { weight: number; path: string[] }>();
  let critical = { weight: 0, path: [] as string[] };
  for (const id of order) {
    const task = byId.get(id)!;
    let predecessor = { weight: 0, path: [] as string[] };
    for (const dependency of task.dependencies) {
      const candidate = paths.get(dependency)!;
      if (candidate.weight >= predecessor.weight) predecessor = candidate;
    }
    const current = { weight: predecessor.weight + (hasDurations ? task.estimated_duration_ms! : 1), path: [...predecessor.path, id] };
    paths.set(id, current);
    if (current.weight >= critical.weight) critical = current;
  }
  return {
    topologicalOrder: order,
    ready: tasks.filter(task => task.execution_status === 'pending' && task.dependencies.every(id => byId.get(id)!.execution_status === 'completed')).map(task => task.task_id),
    criticalPath: critical.path, criticalPathWeight: critical.weight,
    weightUnit: hasDurations ? 'milliseconds' : 'tasks',
  };
}
