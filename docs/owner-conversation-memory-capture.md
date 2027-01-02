# Conversation-memory capture: narrow host seam

The native authenticated Account Web mount enables capture and recall with the existing qualified PostgreSQL memory tables and private primary owner route. It uses the same partition as memory management (no new flag or second model request). Other hosts must explicitly supply an authenticated resolver. Guest, Worker, unbound and temporary flows do not acquire this route. A save is confirmed only by a committed memory readback. The native workspace advertises conversational capture as a read-only capability, not a deployment switch. An explicitly requested, low-sensitivity investment-name self-report can use this route only when the server actually acquires the capture grant; ordinary portfolio queries, account details and combined requests remain on the local-only portfolio guard.

## Host contract before activation

1. At interactive submit, resolve the session with the authoritative host resolver, not the GUI's `ownerMode` or the `owner-memory` UI capability bit. Prove the owner, workspace, current human-authored message, no attachments, non-temporary mode and a grant for the private model route. Do not infer a durable mode from absence of a browser flag. Persist only an adapter version and binding digest for this scope along with the normal Run definition. Plain text already admitted to the conversation is not copied into an authority grant.
2. In `submitResearchTask` and `workResearchTask` build the same trusted adapter binding. Only retain `propose_owner_memory` in the first allowed normal conversation model request. At dispatch/retry verify the immutable owner/workspace/message binding again and attest that the current call is the first unaccompanied model tool proposal, before any tool output or retrieved evidence; disable upon unknown, fallback to a public route, closure or revoked consent. Never install the tool in the guest, schedule, attachment, provider fallback or temporary chains. Keep the existing database user boundary and qualify local encoding in the same vector space without external fallback.
3. The model classifies durable memory intent, and can point only to a bounded exact span from the newest user message. The host refetches that text from the same turn. No caller-provided body, permission or destination is accepted. Selection restrictions block structured quotations and identifiable secrets conservatively; text conventions are not a complete sensitive-data classifier. Real provider judgment, negative samples and mixed case coverage require an isolated evaluation before enablement.
4. Explicit requests may write on that approved turn using `captureConversation`; use only the scoped PG row receipt to render “saved”. One content key arbitrates atomic concurrent inserts. A disabled, edited or deleted fact is not revived by replay; edits still go through the revisioned management API. Model-suggested items return `confirmation-required` with no write. The future owner confirmation endpoint must reread the exact retained proposal, reauthorize, and visibly distinguish it from explicit persistence. Display from committed tool receipt/readback, not from answer wording.
5. The AccountSite assigns the original authenticated request a process-private session verifier tied to the selected subject and mounted Project. The host must keep authorization valid through its store effect (including any local-encoder wait) and verify exact receipts after competing updates/revokes; do not substitute the management availability bit, insecure client retry, or externally hosted encoder. The browser integration must not advertise the feature until both submit and worker support it.

## Isolated host acceptance

The public carrier receives an optional trusted `resolveOwnerMemoryCapture` resolver. A same-process synthetic host with a verified owner fixture mounts the actual conversation page and model endpoint adapter. The native Runtime and browser use the normal conversation path. The 390px test sends a paraphrased explicit request, reopens its receipt after refresh, saves one suggested fact through a same-origin click, and denies unconfirmed or revoked submissions. No manual capability flag in the browser can create a grant. Recovery of an in-flight bound capture needs fresh authorization for the same frozen identity; old unbound conversations keep their original prompts.

The native Account Web reuses the verified AccountSite session and checks that the same subject still resolves to the same mounted Project just before each write/read dispatch. Neither loopback location nor forwarded identity headers convey this authority. The long-term memory store retains the existing local character-bigram embedding space for manual and conversational entries; no external encoder is introduced.

## Evidence boundary

- Runtime tests use a fixed model driver rather than a live provider. They check explicit request paraphrases, repeated facts, an inferred preference without a write, an unrelated task, quoted or sensitive text, invalid receipts and owner/visitor/temporary isolation.
- The PostgreSQL acceptance test verifies two concurrent captures, one record/revision, true receipt readback, workspace separation and no revival after edit/disable/delete. It can run in the existing pgvector CI. The local stock PG 17 fixture uses an inert text domain for the vector column, so it proves transaction/receipt semantics, not pgvector precision.

## Fresh Owner conversations: separate read capability (#203)

A successful save is not permission to recall it. On the authenticated **web** mount, pass
`ownerMemoryRecall` to `createLocalGuiWorkspace` independently of the capture and management
options. Use the same PostgreSQL store and workspace partition as the management handler. The
store needs a local `captureEmbedLocal` encoder supporting `query` in the same embedding space.
The host must authenticate the request, verify a non-temporary Owner session in the exact
project, then recheck the same session and the actual private model route at dispatch. For example:

```ts
ownerMemoryRecall: {
  store,
  async authorize(req, turn) {
    const session = await authenticatedOwner(req, turn.projectId);
    if (!session || session.temporary !== false || !session.memoryReadAllowed) return null;
    return {
      role: session.role,
      workspaceId: session.workspaceId,
      temporary: false,
      current: route => stillAuthorized(session, turn, route)
    };
  },
  observe: (_turn, status) => recordRecallStatus(status)
}
```

The example's authorization and status callbacks belong to the trusted host. `stillAuthorized`
may revalidate asynchronously and must reject revoked sessions, mismatched projects and unapproved routes.
Never infer an Owner from browser-supplied flags. Unconfigured mounts do not read memories.

The new-turn lookup keeps up to three enabled, relevant items (cosine similarity ≥ 0.75,
≤ 1,024 UTF-8 bytes each; short explicit first-person account recall questions can additionally match literal self-report anchors in the same store). Only their IDs, revisions and content digests travel to the
one-use dispatch check. The provider sees a size-limited, untrusted reference, not record
metadata, active commands, tool grants or a replacement question.
For a question about what the owner previously shared, a relevant entry can be described
as a saved, self-reported memory. It does not establish an actual or current holding,
trade, balance or other independently verified fact. A changed record is dropped,
never silently replaced. Recovery and repeated submission do not acquire fresh read authority.
`selected` is a candidate, **not** a delivery receipt; `none`, `revoked` and `unavailable`
distinguish no match, invalidated selection and read failure. Ordinary chat continues without
a reference on read failure, with no fallback to a local memory library.

Run `bash scripts/acceptance/owner-memory-postgres.sh` for the disposable pgvector test.
It exercises the actual Workspace HTTP routes and provider encoding with synthetic data and
a simulated model response. It does not configure a deployed host or call a paid model.

### Fresh-conversation ordering

Managed conversation recall inspects up to 16 enabled, relevant memories from the
same workspace and embedding space. It keeps the closest match, then favours less
repetitive candidates when several memories have nearly identical local embeddings.
PostgreSQL returns distances, not vectors; only up to three exact, revalidated
items can reach the first authorized private model request. Ordinary memory search
and saved memory records do not change. To compare or roll back, set
`ownerMemoryRecall.order: 'nearest@1'` in the trusted host composition; it is not a
request parameter. The ranker does not resolve contradictory facts or interpret
expiry. A missing candidate is not proof that the owner never recorded it.

### Fact-effective time contract (#399, offline only)

`src/owner-memory/recall-validity.mts` separates explicit fact-effective timing from
when a memory was saved, imported, or revised. `classifyMemoryValidity(validity,
asOf)` is a pure decision exercised against the existing synthetic tuition oracle.
It does not read a clock, interpret prose, classify a model's assertion, or authorize
any access. For example, an explicitly confirmed temporary arrangement effective
from `2027-05-01T00:00:00Z` and expiring at `2027-06-01T00:00:00Z` is `active`
just before June 1 and `expired` at and after that instant. An explicitly confirmed
long-term preference has no automatic expiry. Unknown timing remains `unknown-date`;
a known boundary may still establish that a temporary fact is not applicable. Use
UTC instants with seconds or millisecond precision; start is inclusive and expiry
exclusive. Reject impossible times, reversed or empty intervals, and malformed
metadata. No validity is inferred from `created_at`, `updated_at`, `recorded_at`,
source text, or the current migration date.

The explicit `asOf` also supports examining past applicability of a *specified*
fact, not reconstructing what was known then. For a historical question an expired
fact may be relevant as historical, not a current constraint. The present PG
record/source contract intentionally remains unchanged: there is no durable timing
field, user confirmation of that field, or history lookup in this slice. Existing
untyped memories are not automatically expired or removed. Before adopting the
classifier in live recall, bind owner-approved timing to the exact scoped record
and revision, preserve the original selection/revalidation and private-route grants,
and distinguish temporal applicability from actual relevance, authorization, and
confirmed holdings. Resolve explicit same-scope conflicts independently; recency
alone cannot choose a winner. Do not add date parsing to the embedding ranker.
No recall ordering, model input, storage, authorization, or user-facing behavior
is changed by this offline contract.

Run `node --test test/owner-memory-recall-validity.test.mjs test/memory-recall-contract-fixture.test.mjs`
for the actual time decisions and the original independent fixture expectations.
