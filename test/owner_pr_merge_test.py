import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch
from scripts.ci import owner_pr_merge as merge


class ReviewedMerge(unittest.TestCase):
    def test_scope_and_latest_owner_receipt(self):
        self.assertFalse(merge.ordinary("scripts/ci/publish-approved.mjs", "added"))
        receipt = dict(
            id=1,
            author_association="OWNER",
            user={"id": 1},
            created_at="t",
            updated_at="t",
            body="/merge-reviewed abc",
        )
        self.assertTrue(merge.comment_ready([receipt], "abc", 1))
        self.assertFalse(
            merge.comment_ready(
                [receipt, dict(receipt, id=2, body="/hold-merge abc")], "abc", 1
            )
        )

    def test_release_and_main_are_not_ordinary_integration_targets(self):
        self.assertTrue(merge.development_branch("develop/2.4"))
        self.assertTrue(merge.development_branch("develop/3.0"))
        for ref in ("main", "release/2.3.3", "develop/02.4", "develop/2.4.1", "develop/next", "develop/2.4/extra", None):
            with self.subTest(ref=ref):
                self.assertFalse(merge.development_branch(ref))
        head = "b" * 40
        pr = dict(number=4, state="open", draft=False, user={"id": 1},
                  base={"ref": "main", "repo": {"id": 5}},
                  head={"ref": "topic", "repo": {"id": 5}, "sha": head})
        for ref in ("main", "release/2.3.3"):
            with self.subTest(ref=ref):
                pr["base"]["ref"] = ref
                with self.assertRaisesRegex(ValueError, "not internal ordinary PR"):
                    merge.scope(pr, 4, head, 5, 1)
        pr["base"]["ref"] = "develop/2.4"
        for ref in ("develop/2.5", "release/2.3.3", "publish-intent/2.4.0", "merge-back/v2.3.3"):
            with self.subTest(ref=ref):
                pr["head"]["ref"] = ref
                with self.assertRaisesRegex(ValueError, "not internal ordinary PR"):
                    merge.scope(pr, 4, head, 5, 1)

    def test_stale_ci_is_no_action_but_review_commands_remain_exact(self):
        old, head = "a" * 40, "b" * 40
        pr = dict(
            number=4, state="open", draft=False, user={"id": 1},
            base={"ref": "develop/2.4", "repo": {"id": 5}},
            head={"ref": "topic", "repo": {"id": 5}, "sha": head},
        )
        for event in ("workflow_dispatch", "issue_comment", "workflow_run"):
            with self.subTest(event=event):
                self.assertTrue(merge.scope(pr, 4, head, 5, 1, event=event))
                if event != "workflow_run":
                    with self.assertRaisesRegex(ValueError, "reviewed head changed"):
                        merge.scope(pr, 4, old, 5, 1, event=event)
        with contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertFalse(merge.scope(pr, 4, old, 5, 1, event="workflow_run"))
        self.assertIn("no merge", output.getvalue())

        # A stale event cannot turn an external/fork/held PR into a green candidate.
        for changed, error in [
            ({"user": {"id": 999}}, "not internal ordinary PR"),
            ({"head": {**pr["head"], "repo": {"id": 999}}}, "not internal ordinary PR"),
            ({"labels": [{"name": "do-not-merge"}]}, "hold label"),
        ]:
            with self.subTest(changed=changed):
                with self.assertRaisesRegex(ValueError, error):
                    merge.scope({**pr, **changed}, 4, old, 5, 1, event="workflow_run")

    def test_verified_draft_and_closed_automatic_events_are_noop(self):
        old, head = "a" * 40, "b" * 40
        pr = dict(
            number=4, state="open", draft=True, user={"id": 1},
            base={"ref": "develop/2.4", "repo": {"id": 5}},
            head={"ref": "topic", "repo": {"id": 5}, "sha": head},
        )
        for candidate in (pr, {**pr, "draft": False, "state": "closed"}):
            for sha in (head, old):
                with self.subTest(candidate=candidate, sha=sha):
                    with contextlib.redirect_stdout(io.StringIO()) as output:
                        self.assertFalse(merge.scope(candidate, 4, sha, 5, 1, event="workflow_run"))
                    self.assertIn("no merge", output.getvalue())
            for event in ("workflow_dispatch", "issue_comment"):
                with self.subTest(event=event):
                    with self.assertRaisesRegex(ValueError, "not internal ordinary PR"):
                        merge.scope(candidate, 4, head, 5, 1, event=event)

    def test_draft_noop_does_not_mask_unknown_or_untrusted_scope(self):
        head = "b" * 40
        pr = dict(
            number=4, state="open", draft=True, user={"id": 1},
            base={"ref": "develop/2.4", "repo": {"id": 5}},
            head={"ref": "topic", "repo": {"id": 5}, "sha": head},
        )
        for changed, error in [
            ({"number": 99}, "not internal ordinary PR"),
            ({"user": {"id": 999}}, "not internal ordinary PR"),
            ({"base": {"ref": "other", "repo": {"id": 5}}}, "not internal ordinary PR"),
            ({"base": {"ref": "develop/2.4", "repo": {"id": 9}}}, "not internal ordinary PR"),
            ({"head": {**pr["head"], "repo": {"id": 9}}}, "not internal ordinary PR"),
            ({"head": {**pr["head"], "ref": "release/2.3.0"}}, "not internal ordinary PR"),
            ({"head": {**pr["head"], "sha": "unknown"}}, "not internal ordinary PR"),
            ({"draft": None}, "not internal ordinary PR"),
            ({"state": "unknown"}, "not internal ordinary PR"),
            ({"labels": [{"name": "do-not-merge"}]}, "hold label"),
        ]:
            with self.subTest(changed=changed):
                with self.assertRaisesRegex(ValueError, error):
                    merge.scope({**pr, **changed}, 4, head, 5, 1, event="workflow_run")

    def test_workflow_entry_draft_reads_pr_once_without_any_mutation(self):
        head = "b" * 40
        event = {
            "repository": {"id": 5, "owner": {"id": 1}, "full_name": "hpoenixf/fundlix"},
            "workflow_run": {
                "event": "pull_request", "head_sha": head, "head_branch": "topic",
                "head_repository": {"id": 5},
                "pull_requests": [{"number": 4, "base": {"ref": "develop/2.4"}}],
            },
        }
        pr = dict(
            number=4, state="open", draft=True, mergeable_state="unknown",
            user={"id": 1}, base={"ref": "develop/2.4", "repo": {"id": 5}},
            head={"ref": "topic", "repo": {"id": 5}, "sha": head},
        )
        calls = []

        class Opener:
            @contextlib.contextmanager
            def open(self, request, timeout):
                calls.append((request.full_url, request.get_method()))
                # Every other read/any write is a failure in this fixture.
                self_url = "https://api.github.com/repos/hpoenixf/fundlix/pulls/4"
                if request.full_url != self_url or request.get_method() != "GET":
                    raise AssertionError("unexpected evaluator API request")
                yield io.BytesIO(json.dumps(pr).encode())

        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            payload = Path(directory) / "event.json"
            payload.write_text(json.dumps(event))
            with (
                patch.dict(os.environ, {
                    "GITHUB_EVENT_PATH": str(payload), "GITHUB_EVENT_NAME": "workflow_run",
                    "GITHUB_REF": "refs/heads/main", "GH_TOKEN": "synthetic-fixture",
                }),
                patch("urllib.request.build_opener", return_value=Opener()),
                patch("time.sleep") as sleep,
                contextlib.redirect_stdout(io.StringIO()) as output,
                self.assertRaises(SystemExit) as exit_result,
            ):
                runpy.run_path(merge.__file__, run_name="__main__")
        self.assertIsNone(exit_result.exception.code)
        self.assertIn("no merge", output.getvalue())
        self.assertEqual(calls, [("https://api.github.com/repos/hpoenixf/fundlix/pulls/4", "GET")])
        sleep.assert_not_called()

    def test_required_pr_jobs(self):
        paths = ["docs-site/viewport-evidence.py"]
        verify = dict(on={"pull_request": {}}, jobs={"test": {}})
        viewport = dict(on={"pull_request": {"paths": paths}}, jobs={"evidence": {}})
        configs = {
            ".github/workflows/verify.yml": (1, verify),
            ".github/workflows/product-viewport-evidence.yml": (2, viewport),
        }
        runs = [
            dict(
                workflow_id=wid,
                path=path,
                id=wid,
                run_attempt=1,
                event="pull_request",
                head_sha="abc",
                head_repository={"id": 5},
                head_branch="topic",
                pull_requests=[{"number": 4, "base": {"ref": "develop/2.4"}}],
                status="completed",
                conclusion="success",
                jobs=[
                    dict(
                        name=next(iter(flow["jobs"])),
                        status="completed",
                        conclusion="success",
                    )
                ],
            )
            for path, (wid, flow) in configs.items()
        ]
        self.assertEqual(merge.check_ci(paths, configs, runs, 4, "abc", 5, "topic", "develop/2.4"), 2)
        # A green run against the former base cannot approve a re-targeted PR.
        runs[0]["pull_requests"] = [{"number": 4, "base": {"ref": "main"}}]
        with self.assertRaisesRegex(ValueError, "missing/stale"):
            merge.check_ci(paths, configs, runs, 4, "abc", 5, "topic", "develop/2.4")
        runs[0]["pull_requests"] = [{"number": 4, "base": {"ref": "develop/2.4"}}]
        for status in ["skipped", "failure"]:
            runs[-1]["jobs"][0]["conclusion"] = status
            with self.assertRaises(ValueError):
                merge.check_ci(paths, configs, runs, 4, "abc", 5, "topic", "develop/2.4")
        with self.assertRaises(ValueError):
            merge.check_ci(paths, configs, runs[:1], 4, "abc", 5, "topic", "develop/2.4")

    def test_cli_delta_requires_pr_evidence_even_when_release_only_jobs_skip(self):
        path = ".github/workflows/cli-release-delta.yml"
        flow = dict(
            on={"pull_request": {}},
            jobs={
                "evidence": {},
                "build": {"if": "github.event_name == 'workflow_run'"},
                "compare": {"needs": ["evidence", "build"]},
            },
        )
        verify = ".github/workflows/verify.yml"
        configs = {
            verify: (1, dict(on={"pull_request": {}}, jobs={"verify": {}})),
            path: (2, flow),
        }

        def job(name, conclusion):
            return dict(name=name, status="completed", conclusion=conclusion)

        run = dict(
            id=1,
            run_attempt=1,
            event="pull_request",
            head_sha="s",
            head_repository={"id": 5},
            head_branch="b",
            pull_requests=[{"number": 4, "base": {"ref": "develop/2.4"}}],
            status="completed",
            conclusion="success",
        )
        runs = [
            dict(run, path=verify, workflow_id=1, jobs=[job("verify", "success")]),
            dict(
                run,
                path=path,
                workflow_id=2,
                jobs=[
                    job("evidence", "success"),
                    job("build", "skipped"),
                    job("compare", "skipped"),
                ],
            ),
        ]
        self.assertEqual(merge.check_ci([], configs, runs, 4, "s", 5, "b", "develop/2.4"), 2)
        runs[1]["jobs"][0]["conclusion"] = "skipped"
        with self.assertRaises(ValueError):
            merge.check_ci([], configs, runs, 4, "s", 5, "b", "develop/2.4")
