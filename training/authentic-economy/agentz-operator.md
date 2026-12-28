# AgentZ Operator Track

## Learning objectives

- Explain AgentZ's role as an execution and operations layer.
- Distinguish dry-run, confirmation, and automatic execution modes.
- Identify authorization and credential boundaries.
- Describe scheduling, recovery, and operational evidence.

## Learning path

1. Read [AgentZ README](../../agentz/README.md).
2. Inspect workflow definitions and capability policy.
3. Trace the action gate and execution path for a harmless workflow.
4. Identify the credential scope required by each operation.
5. Review logs and evidence produced by the workflow.

## Operating modes

- **Dry-run:** prepare or inspect an action without carrying out the protected side effect.
- **Confirm:** require an explicit approval step before execution.
- **Auto:** execute only within the policy and permissions that actually authorize the operation.

These labels do not override repository operating policy, owner gates, or external service permissions.

## Operational controls

Study workflow registration, dependency resolution, leases, replay prevention, durable scheduling, recovery, audit records, and fail-closed behavior in the current source.

## Two-rail boundary

AgentZ performs bounded execution. AuthiChain supplies trust and verification capabilities. AgentZ must not claim that an action is authorized merely because it can technically invoke a tool.

## Exercise specification

Select a non-destructive workflow. Record its declared mode, inputs, capability requirements, authorization checks, expected side effects, and evidence outputs. Do not run workflows that contact prospects, spend funds, alter production state, or execute purchases as part of this exercise.
