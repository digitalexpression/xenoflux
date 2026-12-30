# Xenoflux product intent

<!-- impeccable:product-schema 1 -->

**Compare your AI coding setups on real work. Understand how they behave.
Improve the way you build software.**

This is the product definition. The [user guide](docs/GUIDE.md) describes
what works today and the [contracts](docs/CONTRACTS.md) define the guarantees
the implementation must preserve.

## Platform

web

Xenoflux is a local browser app for coding clients on the same Mac. Preserve
that journey as the product evolves toward a desktop app. See
[supported clients and known limits](docs/GUIDE.md#supported-clients-and-known-limits).

## Users

Developers want to know whether a change to their AI coding setup improves work
in their own repositories. They need enough evidence to judge a result themselves
or ask an AI reviewer, without writing configuration files for the comparison,
assembling reports or reading raw logs.

## Product purpose

Xenoflux helps developers evaluate and improve their coding harness. A harness
includes the settings, instructions, tools, skills and workflows around a model
in a coding client.

Each comparison should help the developer make two independent decisions.

- **Which implementation should I use?** Inspect what each agent changed,
  whether it solved the task and what still needs work.
- **Which setup should I keep or try next?** Understand how the agents worked,
  what consumed time and tokens, and which differences deserve another look.

A better patch on one task is useful evidence. It cannot establish that one
setting caused the improvement or that a setup will consistently perform better.

## Core jobs

**One repository, one coding task, two setups, one autonomous attempt each.**

1. **Choose the work.** Start with a current task or revisit a past task at
   an earlier commit. Offer help drafting optional acceptance criteria and
   finding relevant project checks. Let the developer review the commands and
   their effects before starting. **Save task** keeps the repository, pinned
   commit, task, criteria and checks together for reuse.
2. **Choose the setups.** Start from existing profiles or make temporary
   changes for this comparison. Use the same flow for all six comparisons
   below. Show intended differences, unresolved settings and any persistent
   effects before Start.
3. **Run independently.** Use separate copies of the same committed source,
   the same task and acceptance criteria, and the same approved checks.
   Keep the source checkout intact. Each agent works without human guidance
   under its allowed permissions. If it cannot proceed, preserve the reason
   and partial evidence. Never silently retry or widen permissions.
4. **Compare and review.** Present the result, explain differences in behavior
   and let the developer inspect the supporting records. AI review is a core
   capability. The developer can also decide directly from the evidence.
5. **Act separately on code and setup.** Inspect the resulting workspace,
   export a patch or adopt changes on a new branch. Inspect configuration
   differences, apply selected improvements or save a temporary setup as a
   reusable profile. Preview changes and require explicit action before adoption.

### What developers can vary

Prioritize settings, complete harnesses, clients and instructions. Keep model
and workflow comparisons just as simple.

| Comparison | Example |
| --- | --- |
| Individual setting | Enable or disable a code search tool |
| Complete harness | Compare a default profile with a personalized one |
| Coding client | Run Codex and Claude Code on the same task |
| Instructions | Try two versions of `AGENTS.md` |
| Model | Change the model while keeping other settings as close as possible |
| Workflow | Compare one agent with a lead agent that delegates |

Managing Codex, Claude Code and Copilot profiles, inspecting one session and
comparing existing sessions remain useful independently. Reading saved evidence
requires no new model task. Keep historical comparisons distinct from a controlled run.

## What the report should show

1. **Decision summary.** Lead with completion, independent verification,
   important trade-offs and limitations. When reviewed, show separate
   recommendations for the implementation and the harness.
2. **Behavioral differences.** Show where the approaches diverged. Explain
   which instructions, skills, hooks, plugins and MCP tools were available,
   what the client recorded as used, and how the agents explored, edited and
   verified the code.
   Highlight relevant failures, repeated work, delegation and compaction.
3. **Evidence on demand.** Link findings to paired settings, session events,
   commands, results, usage, checks, final responses and code changes.
   Keep the detailed comparison accessible without making it the starting point.

## AI-assisted judgment

The developer can request one reviewer or several independent reviewers.
Preserve disagreement and link findings to evidence. Review in two stages.

1. **Judge the implementation.** Assess the task, acceptance criteria,
   relevant source, changes and checks before considering setup identity or
   resource use. Hide identifying details where practical. Correctness and
   following instructions are prerequisites for recommending a solution.
   Compare code quality, maintainability and unnecessary changes in that light.
2. **Judge the harness.** Examine configuration, observed behavior and usage.
   Relate time, token consumption and any need for human help to the quality
   of the result. Allow optional task-specific priorities. Suggest concrete
   improvements to instructions, skills, tools or workflows and label possible
   explanations as hypotheses.

Distinguish a failed requirement from missing verification. Both “neither
implementation is acceptable” and “no clear winner” are valid conclusions.
The developer makes the final decision.

## Evidence limits

Capture the most complete evidence the clients and tools make available.
Keep detailed evidence local by default, including original logs where
available. Let the developer preview what goes into an AI review or export.
Show gaps, truncation and unavailable measurements beside the affected finding.

Separate requested settings, observed use, agent claims, independent checks
and reviewer judgments. Current configuration cannot fill historical gaps.
Distinguish original command output, recorded tool results and whole-task
usage. Account for follow-up reads and owned subagents where supported.
Compare token totals only when their scopes and definitions match. Missing
data stays unknown. Token counts alone establish neither waste nor billing.
Compaction markers do not reveal the full context or hidden reasoning.

For example, compare conventional and compact command output on the same bug
fix. Did shorter results hide a useful diagnostic or prompt more log reads?
Did measured input tokens fall across the whole task, and did both fixes pass
the same checks? A smaller tool response alone answers none of these questions.

See the [evidence contract](docs/CONTRACTS.md#evidence-privacy-and-accounting).

## Scope and success

Focus on coding tasks. Keep experiment builders, statistical configuration,
benchmark datasets, multi-setup matrices, public rankings and full IDE workflows
outside the core experience. Avoid universal scores and automatic configuration
changes. Advanced automation must not complicate a single comparison.

The product succeeds when a developer can decide which code to use, explain a
meaningful difference in behavior, inspect the evidence and choose a setup
change to keep or test next. When the evidence falls short, the developer
should understand which question remains open.

[Design](DESIGN.md) owns presentation and interaction.
[Contributing](CONTRIBUTING.md) owns development checks and documentation policy.
This definition stays in the repository.
