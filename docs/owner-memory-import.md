# Import preferences into an Owner workspace

Open **记忆管理 → 导入记忆**. Edit the request and choose the scope before sending. Copy the resulting prompt into an assistant of your choice. Remove private data from its reply before pasting it into the same panel. Review the proposed additions and supplements. Rewrite uncertain entries with a precise scope or date, preview the edits, then save the selected entries.

The receipt lists saved, pending, unsuccessful and skipped items separately. Only verified writes appear in the summary. If the connection fails, refresh and compare the batch prefix before doing anything else. **撤销迁移** removes unchanged entries from future retrieval. Edits and disabled entries with later versions survive undo. Earlier answers stay intact.

## Local verification

Run these commands from the repository root with the pinned Node version and locked dependencies.

```sh
npm run build
node --test test/owner-memory-import.test.mjs
node scripts/acceptance/preview-owner-workspace.mjs 8786 --memory-only
```

Open the printed loopback link in a private window. This preview uses an in-memory fixture and a deterministic tool selection. The memory-only option skips daily scheduling and requires no scheduling database. Use synthetic text only. Stop the preview with Ctrl+C.

For an automated UI check with local Chrome and a separately installed Playwright, set `GUI_MEMORY_PLAYWRIGHT` to its absolute ESM entry path and run `node --test test/owner-memory-import-browser.test.mjs`. The test checks the network request, clipboard, editing, receipt, reload and undo at two widths.

Run `bash scripts/acceptance/owner-memory-postgres.sh` with Docker for the disposable pgvector qualification. It uses the actual Workspace HTTP, storage and dispatch paths. A synthetic encoder and simulated model make the same question reproducible before preview, after preview, after confirmation and after undo. This verifies the supplied references and recorded answers. Model quality and external assistant behavior require separate evaluation.

## Native Account workbench

The authenticated Account workspace enables import automatically when the existing Owner memory tables qualify. It uses the same restricted Workspace transaction, local character-bigram encoder and memory records as manual memory and ordinary conversation recall. No new credential or database migration is needed. During private Account conversation recall, the existing strict vector and explicit-self-report admission is preserved. A bounded local copy of confirmed import records can supplement it on exact, distinctive multi-word topic evidence, including reformulations with the same topic terms. At most one validated pure communication preference is included independently, only if it is the uniquely confirmed preference or a specific original match. This is deliberately not a general semantic search and it never sends the local candidate pool to a model. New selections remain subject to the original version/hash re-read and private Account authorization. An explicit management action selects the fixed local prompt template without a model call; the preview never invokes an external assistant. The Account session is revalidated against the server-selected workspace, including each confirmation or undo. Temporary sessions and callers lacking the original Account session cannot enable import. An actual SQL failure rolls back the native transaction before any success receipt.

## Host integration

The following adapter is for custom hosts, not another required setup step for the native Account workbench.

Mount one long-lived handler per trusted origin. Return the authenticated owner's workspace ID and explicit `temporary: false` from the server session resolver. Configure the existing [Owner recall path](owner-conversation-memory-capture.md) separately, in the same embedding space.

```ts
const memoryImport = postgresMemoryImport({
  pool, dimensions, embeddingSpace, localEmbed, chooseTool
})
const handle = createOwnerMemoryHandler({
  trustedOrigin, resolveSession, store, memoryImport
})
```

Import the adapter from `src/owner-memory/import-postgres.mts` and the handler from `src/owner-memory/http.mts`. Use the same Owner database and a local document encoder. The host supplies a local assistant callback `chooseTool({intent, scopes, tool})`. Expose only the named prompt tool and return its name only on an explicit tool call. The handler validates the selection and builds the prompt from the approved scopes. The callback never receives the paste or stored memories. Without this binding the import control stays hidden.

The preview accepts up to 8 KiB and 32 items. Its Chinese and English rules are conservative heuristics. Use one fact per line. Prefix a relative date with its known original month, for example `原话日期 2026年12月：海棠备用金用于明年9月学费`. The parser resolves this narrow case. Check the displayed result against the original source. A second date in the same claim leaves the relative deadline unresolved. Verify the original wording and rewrite the deadline with an absolute date. Review classifications manually, especially when a sentence mixes topics.

An inference label such as **推断** applies to the statements below it, including nested headings. Review the underlying evidence before rewriting them as confirmed preferences. When two limits might apply to the same money, the preview withholds the checkboxes. Combine related statements into one clear entry or review the saved record first. A separately scoped limit may supplement a general portfolio preference.

Keep request bodies out of host logs and analytics. Tickets and filtered candidates expire ten minutes after prompt generation and live in one handler process. Route a review to that process throughout. A restart requires a fresh preview. The standalone PostgreSQL adapter serializes imports per workspace and isolates failed entries with savepoints; the native Account adapter instead retains its existing scoped transaction and rolls back on SQL errors. Batch references, source label and position survive in the normal Owner records. The management list exposes up to 200 current entries and importing stops when this limit is reached. Undo uses the visible batch and the existing version-checked deletion path.
