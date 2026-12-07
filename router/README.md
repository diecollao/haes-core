# Decision task router source

This directory is the canonical TypeScript and test source used to build the HAES Core local MCP runtime. It contains no developer workspace mappings or user history.

- `npm ci --ignore-scripts` installs the public, lockfile-pinned dependencies.
- `npm test` builds with strict TypeScript settings and runs deterministic local tests.
- `npm prune --omit=dev --ignore-scripts` prepares production dependencies for the self-contained local runtime archive.
- From the parent directory, `python -B build_package.py` builds that archive and the offline-installable versioned HAES Core ZIP.

The portable catalog intentionally has an empty `projectReviewPolicies` array. An adopter may supply local policies using `{project, domain, specialistIds}` entries; those are local configuration and are not part of the portable release.
