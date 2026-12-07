export const MAX_TTL = 3600;
export const MAX_RETRIES = 3;
export function validTTL(ttl) { return ttl > 0 && ttl <= MAX_TTL; }
export function retryAllowed(attempts) { return attempts < MAX_RETRIES; }
