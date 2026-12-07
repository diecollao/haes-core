export type ReservationPhase = 'reserved' | 'spawn_pending' | 'registered' | 'quarantined' | 'released';
export type RuntimeStatus = 'running' | 'terminal' | 'not_found' | 'unknown';
export interface LifecycleObservation {
  status: RuntimeStatus;
  source: 'runtime_observed' | 'caller_report';
  evidenceRef: string;
  at: string;
  nativeRef?: string;
  slotReleased?: boolean;
}
export interface Reservation {
  id: string;
  taskId: string;
  agentId: string;
  parentAgentId?: string;
  nativeRef?: string;
  phase: ReservationPhase;
  createdAt: string;
  updatedAt: string;
  heartbeatAt?: string;
  history: Array<{ at: string; action: string; evidenceRef?: string; source?: LifecycleObservation['source'] }>;
}
export interface ReservationRequest {
  id: string;
  taskId: string;
  agentId: string;
  parentAgentId?: string;
  at: string;
}

function timestamp(value: string): void {
  if (!Number.isFinite(Date.parse(value))) throw new Error('INVALID_TIMESTAMP');
}
function update(records: Reservation[], id: string, fn: (record: Reservation) => void): Reservation[] {
  const result = structuredClone(records);
  const record = result.find(value => value.id === id);
  if (!record) throw new Error('RESERVATION_NOT_FOUND');
  fn(record);
  return result;
}
function append(record: Reservation, at: string, action: string, observation?: LifecycleObservation): void {
  timestamp(at);
  if (Date.parse(at) < Date.parse(record.updatedAt)) throw new Error('STALE_OBSERVATION');
  if (record.history.length >= 500) throw new Error('RESERVATION_HISTORY_LIMIT');
  record.updatedAt = at;
  record.history.push({ at, action, ...(observation ? { evidenceRef: observation.evidenceRef, source: observation.source } : {}) });
}

/** Call only within the same persistent transaction that commits the returned ledger. */
export function reserveCapacity(records: Reservation[], request: ReservationRequest, limit = 6, legacyActiveCount = 0): Reservation[] {
  timestamp(request.at);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 6 || !Number.isSafeInteger(legacyActiveCount) || legacyActiveCount < 0) throw new Error('INVALID_CAPACITY');
  for (const value of [request.id, request.taskId, request.agentId]) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value)) throw new Error('INVALID_RESERVATION_ID');
  }
  const previous = records.find(record => record.id === request.id);
  if (previous) {
    if (previous.taskId !== request.taskId || previous.agentId !== request.agentId || previous.parentAgentId !== request.parentAgentId) throw new Error('RESERVATION_CONFLICT');
    return structuredClone(records);
  }
  if (records.some(record => record.agentId === request.agentId && record.phase !== 'released')) throw new Error('AGENT_ALREADY_RESERVED');
  if (records.filter(record => record.phase !== 'released').length + legacyActiveCount >= limit) throw new Error('CAPACITY_EXHAUSTED');
  if (request.parentAgentId && !records.some(record => record.agentId === request.parentAgentId && record.phase === 'registered')) throw new Error('PARENT_NOT_REGISTERED');
  return [...structuredClone(records), {
    id: request.id, taskId: request.taskId, agentId: request.agentId,
    ...(request.parentAgentId ? { parentAgentId: request.parentAgentId } : {}),
    phase: 'reserved', createdAt: request.at, updatedAt: request.at,
    history: [{ at: request.at, action: 'reserve' }],
  }];
}

/** Commit before invoking native spawn. A crash after this step keeps capacity reserved. */
export function markSpawnAttempt(records: Reservation[], id: string, at: string): Reservation[] {
  return update(records, id, record => {
    if (record.phase === 'spawn_pending') return;
    if (record.phase !== 'reserved') throw new Error('INVALID_RESERVATION_PHASE');
    append(record, at, 'spawn_attempt');
    record.phase = 'spawn_pending';
  });
}

export function registerNative(records: Reservation[], id: string, observation: LifecycleObservation): Reservation[] {
  return update(records, id, record => {
    if (!observation.nativeRef || !observation.evidenceRef || observation.status !== 'running') throw new Error('NATIVE_REFERENCE_REQUIRED');
    if (record.nativeRef && record.nativeRef !== observation.nativeRef) throw new Error('NATIVE_REFERENCE_CONFLICT');
    if (record.phase === 'released') throw new Error('RESERVATION_RELEASED');
    if (records.some(other => other.id !== id && other.nativeRef === observation.nativeRef)) throw new Error('NATIVE_REFERENCE_DUPLICATE');
    append(record, observation.at, 'register_native', observation);
    record.nativeRef = observation.nativeRef;
    record.phase = 'registered';
  });
}

export function heartbeatReservation(records: Reservation[], id: string, at: string): Reservation[] {
  return update(records, id, record => {
    if (record.phase === 'released') throw new Error('RESERVATION_RELEASED');
    timestamp(at);
    if (Date.parse(at) < Date.parse(record.updatedAt)) throw new Error('STALE_OBSERVATION');
    record.updatedAt = at;
    record.heartbeatAt = at;
  });
}

/** Missing runtime records and elapsed leases never prove termination. */
export function reconcileReservation(records: Reservation[], id: string, observation: LifecycleObservation): Reservation[] {
  return update(records, id, record => {
    if (record.phase === 'released') return;
    if (!observation.evidenceRef) throw new Error('EVIDENCE_REQUIRED');
    if (record.nativeRef && observation.nativeRef !== record.nativeRef) throw new Error('NATIVE_REFERENCE_CONFLICT');
    if (observation.status === 'running' && !record.nativeRef) throw new Error('REGISTER_NATIVE_FIRST');
    const terminal = observation.status === 'terminal' && observation.slotReleased === true && observation.source === 'runtime_observed' && !!record.nativeRef;
    if (terminal && records.some(child => child.parentAgentId === record.agentId && child.phase !== 'released')) throw new Error('ACTIVE_CHILDREN');
    append(record, observation.at, terminal ? 'release_terminal' : 'reconcile', observation);
    record.phase = terminal ? 'released' : observation.status === 'running' ? 'registered' : 'quarantined';
  });
}

/** Safe cancellation exists only before spawn_attempt was durably recorded. */
export function cancelUnspawned(records: Reservation[], id: string, at: string, evidenceRef: string): Reservation[] {
  return update(records, id, record => {
    if (record.phase === 'released') return;
    if (record.phase !== 'reserved' || !evidenceRef) throw new Error('SPAWN_OUTCOME_REQUIRED');
    append(record, at, 'cancel_before_spawn', { at, evidenceRef, status: 'unknown', source: 'caller_report' });
    record.phase = 'released';
  });
}
