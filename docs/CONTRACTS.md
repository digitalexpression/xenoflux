# Implementation contracts

[Product intent](../PRODUCT.md) owns purpose and priorities. These contracts own
implementation invariants. [The guide](GUIDE.md) owns user-facing journeys and
support limits; [contributing](../CONTRIBUTING.md) owns checks and source entry points.

## Identity and selected installations

Discovery is read-only and separates installation observations, profile
structure and operational eligibility. Inspect bounded known locations without
native client execution, account checks, Desktop reconciliation or registry writes.
An inspection-only registry projection may describe unsupported records. Operational
profile reads and mutations retain strict registry validation. Missing client
attribution on a supported older Codex record does not require migration. An unbound
record is not proof of an obsolete format. Discovery never authorizes creation,
copying or launch.

Automatic discovery reads are serialized and reject superseded responses. Current
filesystem metadata invalidates cached installation and profile observations;
failed refreshes cannot turn previous findings into fresh or empty evidence.
Cached discovery never replaces an operation's current identity validation.

Each prepared operation binds client, surface, profile/root mode, canonical roots,
selected executable/SDK identity, workspace/settings fingerprint and job/side owner.
Client identity is independent of model vendor. Implicit Default and explicit roots
remain distinct even for identical paths. Native IDs are bounded client/job-qualified
opaque values; missing IDs stay null rather than becoming invented local identities.

Profiles are never pinned to CLI/Desktop versions. Resolve the current selected
installation and capabilities for each fresh operation. Revalidate identity across
preview/launch, invalidate changed catalogs and refuse replacements during a prepared
action. Versions describe provenance; an unfamiliar version alone is not rejection.
Protocol shape, supported fields, ownership and capabilities determine admission.
SDK dependencies remain locked by package metadata.

Sign-in belongs to the unmodified native client. Record shared/per-root account scope;
separate roots do not prove separate accounts. A signed-out per-root profile cannot
borrow another login. Do not collect/copy credentials or use credential hashes as
identity. Refuse unsupported ambient token/provider/root overrides, including empty
values where the native override contract treats them as present. Native HOME/USER/
LOGNAME must stay consistent; use client-qualified configuration roots explicitly.
Custom endpoints, BYOK and SSH/cloud execution are outside
the supported boundary. Claude and Copilot Desktop admission covers local selected-root
startup/storage only; authenticated sessions, model operation and account
independence are not qualified by that admission.

An explicit UI sign-in starts only the selected native login command. The server
owns its bounded process lifetime across browser navigation, cancellation and
shutdown. Expose only recognized vendor authorization URLs and device user codes;
never expose raw login output or accept credentials or OAuth callback codes.
Native exit success alone does not establish sign-in. Revalidate the selected
installation and roots, then verify through the existing native account check
before reporting success. Preserve reservations when process shutdown is uncertain.
Managed Copilot uses the selected native CLI account and a profile-local GitHub
CLI configuration path to exclude the stock fallback. The Desktop app keeps its
own sign-in. Default Copilot can use its existing stock GitHub CLI account.
On a Profiles visit, background CLI account checks use the existing native
verification and ownership guards. A check refused before it obtains the profile
reservation preserves the previous account observation. Account labels are
display metadata for the authenticated local Profiles page. Keep them in memory
and omit them from reports and raw probe logs. Codex account checks do not
refresh credentials. Report the surface that provides the identity.
Profile cards may retain an expired account observation as **last checked** while
its executable and roots still match. Displaying that observation never renews
account qualification or permits task admission.
A named Codex account check may share a reservation with its verified Desktop
instance. The check uses a disposable native home and reads the selected
profile's saved sign-in and configuration through write-protected links.
An interrupted check retains its own reservation. Recover it only for the
matching local profile or Default after verifying a stopped owner, unchanged
recorded roots, and quiescent resources apart from the exact verified Desktop
peer, if present.

## Profile creation, copying and Undo

Empty creation copies no setup beyond required management files. Selected-parts
creation and later copying use one same-client planner. Preparation, copying,
sign-in and opening remain separate; later failure cannot erase prior successful
steps. Default is a source only. Profiles evolve independently, not by synchronization.

Preview binds source/destination/root mode and selected before/after bytes/modes,
showing additions, changes, removals, kept items, origin, conflicts and unknowns.
Recheck under the copy lock and refuse active/unresolved owners. Preview/cancel
creates nothing and closes no client. Identical/empty changes create no transaction.
Preserve unselected and source-absent destination state across every entry point.

Keeping a setup binds the preview to the original local comparison, saved choice
revision, client, source and destination. Use the same planner and Undo for
selected items from the current profile. New profiles may also carry editable
comparison defaults verified against the private request and recorded side.
Allow only supported model, effort, route, instructions, workflow guidance and
command output mode. Never inherit permission or approval choices, project
trust, credentials, history or unsupported integrations.

Standalone skill replacement is exact, including supported resources/scripts,
obsolete package members, directory shape and modes. Explicit conflicts support
keep/skip/replace. Refuse unsafe paths, ambiguous ownership, unsupported content/type
transitions or insufficient owner permissions before mutation; never partially overlay.
An owned same-name link from a Default client's native skill directory into
`~/.agents/skills` can supply a standalone package. Codex also supports such
links within its managed profile roots. Copy the verified package as files,
recheck the source on apply and leave the source link intact. Present a verified
link and its shared package once per source inventory.
For Codex, Claude and Copilot agent and skill definitions, preview the copy with
MCP bindings and tool pre-approvals removed. Preserve supported local restrictions
when dropping MCP tools from an allowlist, including Copilot's explicit empty
allowlist. Drop a Claude plan-mode override only when the remaining allowlist
is limited to Read, Grep and Glob. Preserve Codex skill invocation policy while
omitting tool dependencies from `agents/openai.yaml`. Omit Graphify's install
version marker. Referenced Markdown can document manual integration setup.
For a stock native source, check holders of the selected files and packages.
Keep the idle-root requirement for managed destinations.
Project, plugin and built-in resources retain their ownership. Discovery can be wider
than copying, without making visible unknown configuration freely copyable.

Copy eligibility/field types are owned by the production planners and tests. Only
allowlisted standalone content enters transactions. Selected native `settings.json`
keys preserve all other bytes; malformed/duplicate fields, JSONC or unsupported selected
values are refused. Account stores, including Claude account/credential files and
Copilot `config.json`, are not settings sources. Preserve authentication/storage routing.
No transfer of credentials, granted permissions/trust, conversations, generated memory,
databases, caches, runtime state or cross-profile links. Supported rule definitions
are not migrated authorization grants.

Plugins/hooks/MCP receive selected conditional native/manual guidance only, never
automatic install/enable/connect/trust/config migration. Keep plugin components with
their parent. Cache/version metadata is not proof of installed state; avoid redundant
instructions and duplicate definitions. Manual setup has no persistent checklist and
is outside Undo. External file/script dependencies are not installed or rewritten.

Journal selected writes/deletions/modes, define field ownership before mutation and
compensate exact before-state on failure. Failed compensation retains an uncertain
journal and conflicting reservations. Undo refuses intervening edits and preserves
original recovery records. Current v3 copy journals are supported; older unsupported
formats remain unchanged. Copy success does not prove native loading or adherence.

## Execution, approvals and ownership

Temporary instructions and solo or delegation guidance append to one side's task
after setup. Bind the shared task and each variation separately. Retain the
instruction fingerprint in comparison conditions and keep the editable text
in private inputs. Distinguish prompt submission, a matching Claude result prompt
ID and a native turn acknowledgment. None establishes adherence or child activity. Count replies submitted through Xenoflux independently from native
acceptance, client denials and activity outside the app. A missing count is unknown.
Limit command output overrides to the Codex agent shell and the two supported
modes. Revalidate profile support before execution.

The coordinator owns admission/lifecycle/durable publication; adapters own client
protocol/account/event interpretation. Reuse capture, report projection, atomic private
metadata and `.run-lock` memberships across controllers. Independent jobs have separate
sessions, requests, workspaces and cancellation; canonical writable review workspaces
cannot overlap active/unresolved claims. Capacity defaults to eight per controller.
Profile mutations and Xenoflux sign-in remain exclusive. A named Codex profile
uses one native file credential store for CLI and Desktop within its own home.
After sign-in, an interactive CLI and managed Desktop can hold separate claims on
that home in either launch order. Admit the second client only with a verified
peer and identifiable file holders. The CLI runs without a shared daemon for
this pair. Keep sign-in and log storage preparation out of the join path. Closing
or recovering one client releases only its own claim. Comparisons and model
discovery can share a reservation with verified managed Codex Desktop and
managed Codex, Claude Code or Copilot CLI sessions. Read-only verification may
observe an ancestor process. Native actions retain their ownership checks.
Ordinary review can share a verified managed Codex Desktop reservation under its
own task admission rules.

Ordinary review uses the selected profile's normal cwd, sign-in, settings, instructions,
integrations and permissions, with explicit process-local model/effort overrides only.
Preparation reads metadata and starts no native version probe/task, edits no trust or
settings, closes no client, borrows no account and provisions no extra isolation.
Inputs use fixed private absolute paths in the exact hashed/saved effective prompt.
Embedded report instructions are evidence, not commands. Report-only reasoning is a
prompt instruction, not enforced isolation; normal native runtime/history effects apply.

Comparisons freeze one commit and separate workspaces, preserving the source worktree/
index and excluding dirty/untracked/ignored inputs. A saved project binding is optional.
Web review discloses missing saved native trust for the exact source repository. The
reviewed Start can add those entries under the profile operation gate before any task
starts. Preserve explicit distrust and refuse writes while a profile is in use. Preview
and catalog reads do not change trust. Web comparison sides run concurrently after
both are admitted. Report order follows the reviewed sides. CLI audit recipes
remain sequential unless they request parallel execution. Setup/check commands
execute outside the model sandbox and may affect external state. No
checks are auto-selected; no checks means unverified. Changed trust/cwd/native startup
or saved settings drift stops affected work without rolling back external changes.

Persist spawn intent and initialized process/session ownership before submitting once.
Checkpoint native session before turn/input release; checkpoint failure sends no turn.
Recheck PID/start/host/executable across initialization. Every callback/checkpoint/drop/
terminal cleanup needs the current owner and generation under the mutation gate.
Serialize publication/release so stale owners cannot overwrite or free another job.
Missing attached native state never creates a replacement session.

A native reply consumes the exact stored live request/action once. Wrong-task, stale,
duplicate, regenerated or terminal requests never inherit approval. Cancel, completion,
connection loss and owner changes invalidate pending replies. Show the actual proposed
action and native choices. Each side can answer its own requests independently.
Session grants require an exact native offer and apply to the owning session.
Automatic review uses each client's native reviewer. Autonomous mode applies the
client's unattended permission policy under its sandbox and managed rules. The
controller verifies explicit modes before submitting a task and preserves the
exact native reply and sandbox policy.
It never manufactures an approval or denial or retries silently. Distinguish JSON-RPC requests from
responses/notifications by shape. Keep provider-specific handle/reply codecs exact.

Catalog identity includes client/profile/root mode, installation, account/connection
generation and effective workspace settings. Ordinary reads and preview use cached
metadata. The refresh path owns bounded initialization without task submission, login
fallback, or model-policy mutation. The comparison editor requests refresh for missing
or expired catalogs by default, with a tab-scoped opt-out and disclosure of startup
hooks and state effects. Codex model probes protect saved profile settings and
use separate SQLite, log and temporary directories. Refreshes sharing a
reservation root wait for the controller's current probe to finish cleanup.
Release only the probe's own reservation after confirmed shutdown. Admit late results only for the
current scope and generation. Five-minute freshness does not survive
setup/authentication changes. Failure is unavailable, not an empty successful catalog.

Model/effort defaults inherit independently. Native IDs/effort strings are opaque;
changing model invalidates explicit effort until rechecked. Start validates explicit
advertised choices and required native confirmation without substitution/downgrade.
Keep requested, sent, confirmed and turn-reported settings separate. Catalog membership
is neither account entitlement nor execution proof. Web comparisons request
network access by default. Codex and Copilot CLI apply the reviewed network
setting in the task sandbox. Claude Code uses the profile's native sandbox and
tool network rules. These options leave saved profile policy intact.
Codex interactive user-reviewer
requests require a live handler plus native `user`/`on-request` confirmation; ordinary
reviews retain their normal native reviewer and permissions.

Codex review thread creation inherits the process cwd; verify it before a turn. Avoid
thread cwd that persists project trust, audit sandbox/config injection, no-op startup
probes, private comparison SQLite/log/TMP routes or forced policies in ordinary review.
Claude uses its public SDK custom-process route and native init/session binding; only
validated skill-sync freshness metadata is exempt from settings identity. Copilot uses
the selected CLI/public SDK root option, native cwd checks and exact owned permission
handles. SDK lifecycle/idle receipts are bookkeeping, not authority or completion by
themselves; keep their exact producer guards and regression controls in the adapters.

## Persistence, cancellation and recovery

A saved task pins the committed source and stores editable inputs privately.
Saving checks the task revision. Restoring leaves the old attempt, reviews and
evidence untouched. Report missing inputs and known drift. Suggestions have no
execution authority. Starting a new comparison requires a fresh preview and
creates its own receipt with any origin link. Losing the link to a saved task
does not invalidate restored form inputs. Exclude Codex credential refresh from
task reuse warnings while retaining runtime settings checks. After adding project
trust, update only matching setup metadata for the same saved revision.

Prepared review input IDs are UUID preview tokens; save frozen report/projection/prompt
hashes, profile/workspace identity and inclusion choice with owner-only task files.
Inputs remain authoritative after live reference/source loss. Revalidate their hashes
before dispatch/after completion. Altered/unreadable inputs or response bytes remain
explicit, never silently accepted or reconstructed from current history.

Implementation review gives the reviewer a separate, owner-readable candidate
file. Bind the private task to both task fingerprints. Include only verified
post-setup changes, completion facts, runner checks tied to the captured files
and explicitly selected check output. Keep the comparison sidecar for local
reopening. A prompt cannot enforce isolation. Identify reviewer overlap by client
and stable profile ID. A substantive recommendation requires sufficient evidence,
a complete attributed response and references to the task and both candidates
in the verified input. Reference validation cannot certify reasoning.

Harness review requires a validated implementation response for the same frozen
comparison. Check that binding at preview and submission. Preserve the earlier
judgment, bind priorities and setup evidence to a separate input, and keep each
reviewer's usage outside the compared runs. Require evidence citations, a next
change and explicit hypotheses for causal explanations. Gate setup selection on
a favorable implementation judgment and passing checks on verified task-end files.
Either setup may qualify when the implementation review explicitly accepts both.
An unclear verdict qualifies neither. Input savings require a matching measured
direction, comparable scopes and a usage citation, independent of setup selection.
Keep reviewer prose separate from verified measurements.

Independent reviewers share one frozen packet and prompt per stage, with a
separate private path and session per reviewer. A harness group uses one
selected implementation judgment. Exclude peer answers. Serialize overlapping
workspaces and preserve the ordinary reservations. Keep every pending, failed,
cancelled or completed review independently addressable. Summarize only
validated verdicts and never select a winner by voting.

Code adoption requires the saved side and verified local originals. Bind a
single-use preview to the repository, base, run, workspace and exact transfer.
Recreate the post-setup and task-end trees, verify the agent delta on the pinned
base and replay setup on that result to recover the exact task-end tree. Refuse
drift, conflicts and inexact previews. Recheck before writing a new private
patch or atomically creating a new local branch. Preserve the user's checkout,
index, existing refs and comparison evidence.

Store implementation and setup preferences together with an optional rationale,
keyed by the ordered comparison evidence. Reject stale revisions. Preferences
remain local and separate from evidence, reviews, profiles and working files.

Durable idempotency lookup precedes volatile preview/report requirements. Exclusive
staging and one Start promise prevent duplicate dispatch after clicks/retries/restart.
Corrupt/incomplete staging is preserved, never reused for another launch. Reopen the
fixed task-local frozen report through UUID/owner/hash validation, not volatile refs,
arbitrary paths or live historical recomputation. Keep the originating comparison and
other reviews unchanged; ordinary response text is not a structured rating/exported
verdict unless the exported format actually contains it.

Lifecycle is prepared → starting → running/waiting-for-user → completed, with failed,
cancelled, interrupted and uncertain alternatives. Completion needs the matching native
completed turn plus retained assistant response, not exit 0 or commentary. No usable
response stays response-unavailable even if native completion occurred. Preserve native
completion, response capture, coverage, interrupt acknowledgement and physical shutdown
as separate observations. Review defaults are uncapped duration with optional user cap,
8 MiB bounded process output and no claimed token/dollar cap; startup/shutdown stay bounded.

Tab closure leaves work and unanswered requests running. Cancel/normal server shutdown
stops only owned work. Join exposed streams, iterators, input and process close, and
inspect observed ancestry/handles. A stopped main process/group does not prove escaped
descendants stopped. Uncertain shutdown retains claims even when terminal text survives.
After crash, read identity only: stopped work becomes interrupted; live/unknown stays
uncertain. Never blindly signal saved PIDs, replay approval, reattach, resend, resume
or retry. A deliberate new attempt has a fresh preview/record.

## Desktop and native helpers

Claude and Copilot Desktop own durable profile reservations independent of the UI
server. A managed Claude or Copilot profile admits one interactive CLI and one
Desktop in either launch order. Use separate membership records and require an
exact live peer before joining. Verify allowed holders on shared resources and
scan Claude Desktop storage separately. For Copilot, require a Desktop holder
of the profile database even when the CLI also holds it. Recovery or closure
releases only the stopped owner's membership. A managed Claude or Copilot Desktop
reservation remains exclusive to that Desktop and its verified CLI peer. Xenoflux
sign-in and profile mutations require an idle profile. Before startup, bind the current signed
installation and canonical profile roots and their identities. Persist intent and
refuse conflicting reservations. Copilot Desktop refuses an existing vendor app.
Claude uses a distinct Desktop data
folder and allows other instances without controlling them. Require a new exact native process identity and
positive selected-root storage evidence before reporting profile-bound startup.
For Claude, that evidence can come from an exact owned descendant holding the
selected Desktop storage. A configuration environment variable alone is insufficient.
Do not pass prompts, authentication choices or account overrides. Readonly status
never releases the reservation. The Profiles refresh and profile actions may
reconcile confirmed-stopped ownership using the same guarded checks as explicit
recovery. The running local controller also checks registered claims in the
background. Recheck the exact stopped owner, roots and complete holder observations
before release. Uncertain startup, reused process
identities and incomplete scans retain ownership. Other Claude instances alone
do not block recovery of a confirmed-stopped profile. Claude and Copilot Desktop
remain outside shared task admission.

Open/focus/quit verifies the signed vendor app, selected profile routes and exact
PID/kernel start identity. Preserve signatures/entitlements; never re-sign vendor
executables/helpers. Stock opening sends no prompt or account/surface selection and
establishes no managed isolation or historical session identity. Refuse control from
the target's own invocation ancestry or mismatched/unrelated processes.

A Default CLI open from Profiles dispatches the current vendor executable in
Terminal with the existing standard home and no prompt. The action establishes
no Xenoflux ownership or managed runtime. Stock Desktop activity alone does not
gate this dispatch. Named profile admission retains its existing ownership,
sign-in, and storage checks.

Profiles can request CLI shutdown for a verified, exact interactive run. The
browser supplies the recorded run ID and the controller publishes a bounded
request beside that run’s private report. Only the launcher for that run acts
on the request through its own process-group cleanup. Repeated requests target
the same run. Verify shutdown and release only the CLI reservation, preserving
any Desktop peer. Stock CLI sessions and earlier launches without support
continue to exit in Terminal.

Managed Claude's `/app` starts the same profile's Desktop if needed, using the
normal admission checks. It may release only a verified stopped Desktop claim
before starting a replacement. Send the session ID once to the verified PID.
Require fresh, matching session evidence from the selected Desktop storage
after delivery. An unverifiable target, rejected delivery or missing session
confirmation keeps Terminal open. Never fall back to the stock app or transfer
either client's sign-in. Verify CLI shutdown before releasing only its reservation.

Ship the prebuilt universal helper with source/binary identities and private binary-keyed
caches. No install/pack compilation or fallback; damaged helpers need a corrected package.
Running instances retain pinned helpers. Desktop keeps account HOME for keychain access;
CLI isolates user-home. Do not reset/create keychains or change search lists. Filesystem
routes do not isolate every account/group resource.

Graceful quit waits for owned/new/reparented descendants and profile handles; zombies
may count as stopped. Timeouts, reused identities and incomplete handle scans preserve
records. Managed Codex Desktop journals bind profile directories by volume UUID and
inode across remounts. A legacy device-number change permits recovery only when the
directory inodes match and the kernel boot time and launch receipt establish that the
run ended before this boot. Recovery still requires exact ownership and complete
holder checks. A recycled PID never gives the old record authority over the new process.
Observed listing, review Start and open can reconcile confirmed normal quits;
other execution participants retain their own reservations. Recovery changes only exact
stopped owned metadata without launching/quitting apps. Plugin-cache cwd or a mapping
of the verified executable alone need not block idle checks; descriptors, other mappings
and database/WAL/SHM handles still do. Warnings/incomplete observation remain refusals.

## Evidence, privacy and accounting

Store observations with client-qualified actor/turn/source ownership, references,
coverage and omissions. Discovery, installed/enabled/available, selected, loaded,
invoked, successful read and adherence are distinct. Hashes/paths/publishers do not
resolve ambiguous ownership or establish identical loaded bytes. Current catalogs/files
never fill historical gaps. Same-task declarations/titles do not override conflicting
recorded inputs. Imports freeze a new derivation; originals remain unchanged.

Single-profile inspection and mixed-client inventories share one bounded source
projection. Category alignment provides navigation, not semantic equivalence or
cross-client copy eligibility. Static inspection of known safe roots requires no
native executable or sign-in. Repository scope is validated before discovery and
belongs in snapshot cache identity; an invalid scope cannot silently become global.
Explicit refresh rereads current sources without upgrading them to historical or
effective harness evidence.

Replay retains each side's independent order, stable references and owned child links,
with explicit absent clocks/content/children. Do not invent synchronized matches or
reconstruct private chain-of-thought. Attribute agent commands, runner checks, external
checks and reviewer claims separately. Hook/MCP/plugin readiness is not use. Native
failures remain failures despite successful outer transport; reclassification creates
a new import. Exact receipt identity supports idempotent journal replay, not unique
or exhaustive execution counts. Acknowledge telemetry only after the required synced,
hash-bound journal checkpoint; storage failure latches rejection. Recovery replays
committed prefixes; interrupted tails remain uncertain. Durability and sender
acknowledgement are different facts.

Use the same completion facts in progress, reports, exports and implementation
review. Separate the main turn, delegated work, owned process shutdown, snapshot
boundary, selected checks and coverage. Absence of a child terminal event leaves
completion unconfirmed. Absence of visibility means unknown. A passing check
establishes neither child completion nor an exact task-end boundary.

Single-session inspection uses the same retained run, replay and accounting owners
as comparison. It never creates a second session to fill a comparison. Native
turn controls are joined only to matching owned actors and turns in the verified
workspace, then frozen with their source references before finalization. Ordinary
reopen does not reread native history. An explicit new derivation can reinterpret
the exact retained source bytes when the original report, actor and source hashes
match; it preserves original receipts and deliberate content omissions.
Native compaction markers and explicit summary text retain their source references and
content limits; replacement history and hidden reasoning are not summary content.
A marker and a summary are distinct records, not an inferred compaction count or
proof of the complete effective context. Frozen single-session exports reopen
without reading current profiles or native histories.

Paired control interpretation reuses the single-session control projection and
the validated frozen comparison conditions. Requested variation is separate from
runtime observations; a model-only request covers only its listed recorded controls.
Setup input hashes can include model overrides, so their differences do not alone
establish harness changes. Native client semantics, original execution attribution,
task/baseline conflicts and unknown historical context remain explicit. Interpretation
never changes task or measurement eligibility and reads no current profile files.

Token subsets and overlapping spans are not additive. Whole-turn/workflow totals need
verified baselines, continuity, identity and accounting; missing fields, regressions,
resets, invalid subsets and incomplete lineage block affected totals. Captured-session
sums do not prove complete workflow discovery. Billing and opaque external model work
remain outside scope. Clock units/time padding establish neither precision nor ordering.
Repeated evidence retains planned/selected denominators, missing samples, contradictions
and task/rubric/recipe compatibility. One pair proves no consistency, causality or winner.
Do not invent customers, testimonials, benchmark results or native qualification.

Only compare input percentages for verified same-task Codex owned workflows
with matching starting commits, trees and accounting versions, complete input
evidence and a positive denominator. Keep individual request, main-agent and query observations scoped
when comparison is withheld. Output-mode treatments require independent validation
and suppress comparative input claims.

For command output, match wrapper receipts to unique owned native results by
operation, exit status and returned bytes. Bind originals to the task-end snapshot
and retain them privately before cleanup. A follow-up read must reference an
earlier linked original with matching bytes. Distinct reads count separately.
Revalidate native IDs, source lines, ownership and exits on reopening.
Ambiguous, missing or truncated evidence leaves links unknown. Export metadata
and hashes. A linked receipt alone cannot establish unbiased rendering, exhaustive
coverage or equal log access.

Keep Claude startup inventory separate from invocation and main-loop counters
separate from cumulative query usage. Preserve individual Copilot receipts with
their accounting identity and actor attribution where available. Never sum the
latest receipt as a task total. Bind Codex reroutes and final observed model to
owned turns. Unresolved attribution cannot supply a missing model or usage total.

Exports omit recorded bodies by default. Explicit inclusion uses bounded redaction,
never a promise that arbitrary prose/code/metadata is public-safe. Preserve evidence
bound to reviews; a disclosure change requires another packet/review rather than
silently stripping inputs. Freeze all supported evidence/limits for source-free reopen.
Preserve whole structured bodies or omit with a limit; never label truncated patches
complete. Current check output is bounded to 64 KiB per stream and text patches to
256 KiB per side. Legacy source-based patches may include setup. Derive new
implementation patches from integrity-checked post-setup and verified task-end
snapshots before checks. Omit ignored files and withhold the diff when isolation
is uncertain. Test-path flags are heuristic. Never apply the redacted display diff.

Claude imports use only the public stored-session reader in an isolated bounded helper
with credentials and write/network/subprocess effects guarded before SDK load. Raw JSONL
stays private; only public user/assistant projection enters replay. Copilot imports use
public persisted-event reads with one pinned journal generation and bounded sequential
pages, without creating/resuming/activating a session or a model/tool prompt. Changed
scope/cursors/unsupported reads fail without replacement. Both sides pass admission
before publication; rollback removes newly owned files only. Reader shutdown is not
historical task completion. Preserve projection origins and unknown account/surface/
usage rather than borrowing execution claims from historical events.

Live comparison replay freezes the owned public event projection. Claude can use
the exact native root transcript when the stopped session, workspace and submitted
prompt match. Copilot uses the owned live event stream. Replay distinguishes native
timestamps from local receipt times and preserves unknown historical timestamps.

Keep local web access on loopback with session/Host/Origin validation. Render native
content as untrusted text. No arbitrary command/configuration API or authorizing code
from embedded report instructions. Public packages use an explicit allowlist, preserve
native/dependency licenses and exact source/artifact identities. SDK schemas/limits and
route fields are owned by production code/tests, not a second prose schema.

## Evolution

Breaking changes can remove obsolete paths/formats/adapters; do not add shims or dual
readers/writers merely for retired contracts. Unsupported older data remains untouched;
preservation does not promise conversion/import/resume/Undo. Current-format integrity,
export/reopen, mutation safety and recovery remain required. Operational instructions
and old evidence grant no authority for native runs, publication or installed updates.
