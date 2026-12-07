# Cache policy

Verified cache rules: TTL must be positive. TTL must not exceed MAX_TTL. Retries are bounded. The upper TTL boundary has a regression test.

```haes-knowledge
{
  "id": "cache-policy",
  "title": "Cache policy",
  "kind": "domain",
  "status": "verified",
  "domains": ["cache"],
  "sources": [{"path": "src/cache.js"}],
  "tests": [{"path": "test/cache.test.js"}],
  "relationships": [{"type": "decided_by", "target": "cache-decision"}]
}
```
