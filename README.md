# HAES Core

The Hierarchical Agent Engineering System (HAES) gives Codex a local workflow for scoping, delegating and independently verifying software changes. Routine work stays with the main session. A material change gets a versioned contract bound to the user's actual request, a technical owner and verification against the exact Git candidate.

[Download v1.3.0](https://github.com/diecollao/haes-core/releases/tag/v1.3.0) · [Installation](docs/INSTALL.md) · [Knowledge index](docs/INDEX.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Install and try it

You need Python 3.11+, Node.js 22.13+ and Git on your `PATH`. Native agent work also requires a compatible Codex Desktop or CLI with App Server support and access to the requested model bindings. The release ZIP includes the router's production dependencies. Installation and local MCP verification can run offline without model credentials.

Download `HAES-Core-1.3.0.zip` and `SHA256SUMS` from the release. Compare the computed SHA-256 with the matching line in `SHA256SUMS` before extracting.

```text
python -c "from hashlib import file_digest; print(file_digest(open('HAES-Core-1.3.0.zip', 'rb'), 'sha256').hexdigest())"
```

From the extracted directory, replace `PATH_TO_CODEX_HOME` with your intended Codex home, or use a disposable directory for a first trial.

```text
python install.py doctor --codex-home PATH_TO_CODEX_HOME
python install.py install --codex-home PATH_TO_CODEX_HOME
python install.py verify --codex-home PATH_TO_CODEX_HOME
```

Restart Codex after installation or an update. Open a project as usual and describe the work in your own words.

- “Fix the typo in the installation guide.” A mechanical change can be handled directly.
- “Add a `--format json` option to the report command, preserve the existing text output, and verify both modes.” This material change gets a contract bound to the request and independent candidate review. Global HAES works in a repository without project-level adoption; adoption remains an explicit separate operation.

Use the newer release's `install.py update --codex-home PATH_TO_CODEX_HOME`, then `verify`. For v1.3.0, finish active HAES tasks and restart Codex before resuming so sessions use the new ledger namespace. Use `rollback` to restore the previous verified installation or the original integration. Repository adoption is a separate, optional operation with its own read-only plan, maintenance and rollback. [Install and maintenance](docs/INSTALL.md) · [Repository adoption](docs/ADOPTION.md) · [Compatibility](docs/COMPATIBILITY.md)

## Architecture and workflow

```mermaid
flowchart TD
    User["Developer"] --> Principal["Principal in Codex"]
    Principal -->|"Routine work"| Direct["Direct implementation or bounded investigation"]
    Principal -->|"Request and contract provenance"| Scope["Bounded material scope"]
    Scope --> Lead["Engineering Lead"]
    Lead --> Explorer["Bounded exploration"]
    Explorer --> Plan["Dependency DAG and file ownership"]
    Lead --> Plan
    Plan --> Worker["Ready implementation units"]
    Worker --> Candidate["Lead integrates and verifies the candidate"]
    Candidate --> Review["Principal and required specialist review"]
    Review --> Accept["Technical acceptance"]
    Accept -.->|"distinct decision when provided"| Human["Human acceptance"]
    Principal -. "Scope, candidate checks and review" .-> Router["Local Task Router MCP"]
    Lead -. "DAG, reservations and delivery" .-> Router
    Lead -. "Read authoritative sources" .-> Knowledge["Repository docs, local graph and tests"]
```

| Role | Responsibility |
|---|---|
| Principal | Bind the actual user request to the scope, verify the submitted candidate independently and report technical acceptance. Record a separate human decision if the user provides one. |
| Engineering Lead | Explore the code and relevant knowledge, plan dependencies, assign owned paths, integrate changes and deliver checks and documentation evidence. |
| Explorer and Worker | Investigate a bounded question or implement and verify a scoped unit. Independent units may run in parallel when their write scopes are disjoint. |
| Review specialists | Inspect the stable candidate for the contract's required review domains. Their effective permissions come from the runtime. |

Codex runs models and manages native threads and permissions. The local Task Router records contracts, user-message provenance, native references, reservations, DAG state, candidate digests, checks and review decisions. The portable catalog describes expected bindings, such as Sol 6.2/xhigh for the Lead and Luna for bounded work. Verify actual availability in the client and account. Native Codex sandbox and approval controls remain authoritative; router workflow does not grant permissions. [Architecture](docs/ARCHITECTURE.md) · [Operating specification](docs/SPECIFICATION.md) · [Router source](router/README.md)

### Scoped context and knowledge

Start with repository instructions and `docs/INDEX.md` or the project's existing map. Follow a bounded set of links to the architecture, decisions, contracts and tests that govern the task. The local knowledge graph walks index-linked Markdown and optional metadata to surface relevant paths and evidence. Documents, code and tests remain authoritative. Installation leaves knowledge and task state local, and an authorized bootstrap can create a missing index from reviewed sources. [Knowledge index](docs/INDEX.md) · [Knowledge graph CLI](router/scripts/knowledge-graph.mjs) · [Adoption and bootstrap](docs/ADOPTION.md)

### Dependencies, candidate review and cleanup

- The dependency DAG records prerequisites, file ownership and verification for each unit. The router checks for cycles and overlapping parallel writes. For a report change, an output-schema decision can unlock separate formatter and documentation work. Integration and verification then depend on both. [DAG implementation and checks](router/test/dag.test.mjs)
- The Lead binds delivery evidence to an exact Git candidate digest. The Principal checks the actual files, test results and durable documentation independently. Changed bytes invalidate that review. Technical acceptance is the workflow result; a distinct human acceptance remains optional. [Acceptance checks](router/test/haes.test.mjs)
- The Lead reserves capacity before native spawn and binds the observed thread to its record. The portable policy caps child slots at six including the Lead. A slot is released on matching terminal evidence with confirmed slot release. Unknown activity stays accounted for. [Reservation checks](router/test/lifecycle.test.mjs)
- Managed worktrees have explicit owners. A sealed worktree is retired from assignment. Following an authorized push, cleanup verifies the configured remote and ref, publication evidence and candidate ancestry, owned paths, clean contents and activity. Ambiguous cases are retained. Cleanup is a delivery step that must be invoked. [Worktree checks](router/test/worktree-lifecycle.test.mjs)

## Current coverage and roadmap

| Status | Scope |
|---|---|
| Implemented | Versioned install, verify, update and rollback, optional repository adoption, local knowledge graph, user-message-bound contract authorization, independent candidate review, DAG validation, thread reservations and managed worktree lifecycle. See the [operating specification](docs/SPECIFICATION.md). |
| Experimental | Synthetic A/B/C/D topology and knowledge pilots compare controlled fixture outcomes. Logical ticks are scheduler steps. Comparative production quality, latency, token usage and cost are unmeasured by these pilots. See the [evaluation protocol](router/docs/evaluation.md). |
| Planned evaluation | Repeat matched native Codex trials with pinned prompts, workspaces, budgets and independent acceptance checks before promoting routing changes. This is evaluation work in the [protocol](router/docs/evaluation.md). |

Workflow selection depends on Codex following instructions. Router gates apply to actions submitted through the router. A review role alone grants no OS-level read-only enforcement. Windows, Linux and macOS CI cover the portable package and local MCP. Native model execution depends on the client and account, and live worktree process-handle checks are Windows-specific. A fresh install does not add a remote memory connector or enable paid external routing. [Compatibility and boundaries](docs/COMPATIBILITY.md) · [Hook and memory policy](docs/HOOKS.md)

## Related research

These sources inform design choices. Each reports evidence from its own system and setting.

- SWE-agent studies how agent-specific tools shape repository navigation, editing and test execution. [Yang et al., 2024](https://arxiv.org/abs/2405.15793)
- Agentless evaluates a staged localization, repair and patch-validation workflow and motivates a simple baseline for engineering tasks. [Xia et al., 2024](https://arxiv.org/abs/2407.01489)
- Anthropic describes when composable workflows, parallelization and evaluator loops are worth their coordination cost. [Building effective agents, 2024](https://www.anthropic.com/research/building-effective-agents)
- Anthropic's Research system describes scoped parallel delegation, evaluation and reliability trade-offs in a deployed research setting. [Multi-agent research system, 2025](https://www.anthropic.com/research/multi-agent-research-system)

Build the versioned ZIP from source with `python -B build_package.py`. HAES Core v1.3.0 carries the MIT license in the release ZIP and installed router runtime. Bundled dependencies carry their own notices. [Release and provenance details](docs/RELEASES.md) · [MIT license](LICENSE)
