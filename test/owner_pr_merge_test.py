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
        self.assertFalse(merge.ordinary(".github/dependabot.yml", "modified"))
        receipt = dict(
            id=1,
            author_association="OWNER",
            user={"id": 1},
            created_at="t",
            updated_at="t",
            body="/merge-reviewed abc develop/2.4.1",
        )
        self.assertTrue(merge.comment_ready([receipt], "abc", 1, "develop/2.4.1"))
        self.assertFalse(
            merge.comment_ready(
                [receipt, dict(receipt, id=2, body="/hold-merge abc")], "abc", 1, "develop/2.4.1"
            )
        )

    def test_release_and_main_are_not_ordinary_integration_targets(self):
        self.assertTrue(merge.development_branch("develop/2.4.1"))
        self.assertFalse(merge.development_branch("develop/3.0"))
        for ref in ("main", "release/2.3.3", "develop/02.4", "develop/2.4", "develop/next", "develop/2.4/extra", None):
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
        pr["base"]["ref"] = "develop/2.4.1"
        for ref in ("develop/2.5", "release/2.3.3", "publish-intent/2.4.0", "merge-back/v2.3.3"):
            with self.subTest(ref=ref):
                pr["head"]["ref"] = ref
                with self.assertRaisesRegex(ValueError, "not internal ordinary PR"):
                    merge.scope(pr, 4, head, 5, 1)

    def test_stale_ci_is_no_action_but_review_commands_remain_exact(self):
        old, head = "a" * 40, "b" * 40
        pr = dict(
            number=4, state="open", draft=False, user={"id": 1},
            base={"ref": "develop/2.4.1", "repo": {"id": 5}},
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
            base={"ref": "develop/2.4.1", "repo": {"id": 5}},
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
            base={"ref": "develop/2.4.1", "repo": {"id": 5}},
            head={"ref": "topic", "repo": {"id": 5}, "sha": head},
        )
        for changed, error in [
            ({"number": 99}, "not internal ordinary PR"),
            ({"user": {"id": 999}}, "not internal ordinary PR"),
            ({"base": {"ref": "other", "repo": {"id": 5}}}, "not internal ordinary PR"),
            ({"base": {"ref": "develop/2.4.1", "repo": {"id": 9}}}, "not internal ordinary PR"),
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
                "pull_requests": [{"number": 4, "base": {"ref": "develop/2.4.1"}}],
            },
        }
        pr = dict(
            number=4, state="open", draft=True, mergeable_state="unknown",
            user={"id": 1}, base={"ref": "develop/2.4.1", "repo": {"id": 5}},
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

    def test_live_dispatch_cannot_reuse_old_target_receipt(self):
        head, target = "b" * 40, "develop/2.4.1"
        event = {
            "repository": {"id": 5, "owner": {"id": 1}, "full_name": "hpoenixf/fundlix"},
            "sender": {"id": 1},
            "inputs": {"pr": "4", "sha": head, "target": target, "apply": "true"},
        }
        pr = dict(number=4, state="open", draft=False, mergeable=True,
                  mergeable_state="clean", user={"id": 1},
                  base={"ref": target, "repo": {"id": 5}},
                  head={"ref": "topic", "repo": {"id": 5}, "sha": head})
        old_receipt = dict(id=1, author_association="OWNER", user={"id": 1},
                           created_at="2027-01-02T01:00:00Z",
                           updated_at="2027-01-02T01:00:00Z",
                           body="/merge-reviewed " + head + " " + target)
        epoch = dict(id="r", previousRefName="develop/2.4", currentRefName=target,
                     createdAt="2027-01-02T02:00:00Z")
        calls = []

        class Opener:
            @contextlib.contextmanager
            def open(self, request, timeout):
                path, method = request.full_url, request.get_method()
                calls.append((path, method))
                if path.endswith("/pulls/4") and method == "GET":
                    value = pr
                elif path.endswith("/graphql") and method == "POST":
                    self_query = json.loads(request.data)["query"]
                    if "BASE_REF_CHANGED_EVENT" not in self_query:
                        raise AssertionError("unexpected GraphQL operation")
                    value = {"data": {"repository": {"pullRequest": {
                        "baseRefName": target,
                        "timelineItems": {"nodes": [epoch],
                                          "pageInfo": {"hasNextPage": False}}
                    }}}}
                elif "/issues/4/comments?" in path and method == "GET":
                    value = [old_receipt]
                else:
                    raise AssertionError("unexpected evaluator API request")
                yield io.BytesIO(json.dumps(value).encode())

        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            payload = Path(directory) / "event.json"
            payload.write_text(json.dumps(event))
            with (
                patch.dict(os.environ, {
                    "GITHUB_EVENT_PATH": str(payload), "GITHUB_EVENT_NAME": "workflow_dispatch",
                    "GITHUB_REF": "refs/heads/main", "GH_TOKEN": "synthetic-fixture",
                }),
                patch("urllib.request.build_opener", return_value=Opener()),
                patch("time.sleep"),
                contextlib.redirect_stdout(io.StringIO()) as output,
                self.assertRaises(SystemExit) as exit_result,
            ):
                runpy.run_path(merge.__file__, run_name="__main__")
        self.assertIsNone(exit_result.exception.code)
        self.assertIn("no current owner review receipt; no write", output.getvalue())
        self.assertEqual(len(calls), 3)
        self.assertNotIn("PUT", [method for _, method in calls])

    def test_full_mocked_epoch_and_native_review(self):
        import base64, copy
        import yaml
        head, base, target = 'b'*40, 'a'*40, 'develop/2.4.1'
        stale, when, fresh = ('2027-01-02T01:00:00Z', '2027-01-02T02:00:00Z', '2027-01-02T02:01:00Z')
        flow = '.github/workflows/verify.yml'
        event = {'repository': {'id':5,'owner':{'id':1},'full_name':'hpoenixf/fundlix'},'sender':{'id':1},'inputs':{'pr':'4','sha':head,'target':target,'apply':'false'}}
        pr = dict(number=4,state='open',draft=False,user={'id':1},base={'ref':target,'repo':{'id':5}},head={'sha':head,'repo':{'id':5},'ref':'topic'},changed_files=1,mergeable=True,mergeable_state='clean')
        epoch = dict(id='e2',previousRefName='develop/2.4',currentRefName=target,createdAt=when)
        earlier = dict(id='e1',previousRefName='develop/2.3',currentRefName='develop/2.4',createdAt=stale)
        receipt = dict(id=1,author_association='OWNER',user={'id':1},created_at=fresh,updated_at=fresh,body='/merge-reviewed '+head+' '+target)
        run = dict(id=6,run_attempt=1,workflow_id=7,path=flow,event='pull_request',head_sha=head,head_repository={'id':5},head_branch='topic',pull_requests=[{'number':4,'base':{'ref':target}}],created_at=fresh,status='completed',conclusion='success')
        for case, live, expected in [('normal',False,None),('two_pages',False,None),('bad_cursor',False,'invalid base pagination'),('bad_page',False,'invalid base pagination'),('stale_native_time',False,'re-review current target'),('stale_native_head',False,'re-review current target'),('final_epoch_change',True,'base changed; recheck'),('target_change',True,'not internal ordinary PR')]:
            with self.subTest(case=case):
                payload = copy.deepcopy(event)
                payload['inputs']['apply'] = str(live).lower()
                counts = {'pr':0,'epoch':0}
                calls = []
                class MockOpener:
                    @contextlib.contextmanager
                    def open(self, request, timeout):
                        url, method = request.full_url, request.get_method()
                        calls.append((method,url))
                        assert method == 'GET' or (method == 'POST' and url.endswith('/graphql')), 'unexpected mutation request'
                        route = url.split('https://api.github.com',1)[1].replace('/repos/hpoenixf/fundlix','',1)
                        if route == '/pulls/4':
                            counts['pr'] += 1
                            value = copy.deepcopy(pr)
                            if case == 'target_change' and counts['pr'] == 3:
                                value['base']['ref'] = 'develop/2.4'
                        elif route.startswith('/issues/4/comments?'):
                            value = [receipt]
                        elif route == '/graphql':
                            body = json.loads(request.data)
                            if 'BASE_REF_CHANGED_EVENT' in body['query']:
                                cursor = body['variables']['cursor']
                                if cursor is None: counts['epoch'] += 1
                                nodes, more, end = [epoch], False, None
                                if case == 'two_pages':
                                    nodes,more,end = ([earlier],True,'p2') if cursor is None else ([epoch],False,None)
                                elif case == 'bad_cursor': nodes,more,end = [],True,'repeat'
                                elif case == 'bad_page': more = 'yes'
                                elif case == 'final_epoch_change' and counts['epoch'] == 3:
                                    nodes = [epoch,dict(id='e3',previousRefName=target,currentRefName='develop/2.4',createdAt='2027-01-02T02:02:00Z'),dict(id='e4',previousRefName='develop/2.4',currentRefName=target,createdAt='2027-01-02T02:03:00Z')]
                                x = {'baseRefName':target,'timelineItems':{'nodes':nodes,'pageInfo':{'hasNextPage':more,'endCursor':end}}}
                            else:
                                assert 'reviewDecision' in body['query']
                                x={'reviewDecision':'APPROVED','reviewThreads':{'nodes':[],'pageInfo':{'hasNextPage':False}}}
                            value={'data':{'repository':{'pullRequest':x}}}
                        elif route.startswith('/pulls/4/files?'): value=[{'filename':'docs/quickstart.md','status':'modified'}]
                        elif route.startswith('/branches/'): value={'commit':{'sha':base}}
                        elif route.startswith('/actions/workflows?'): value={'workflows':[{'path':flow,'id':7,'state':'active'}]}
                        elif route.startswith('/contents/.github/workflows?'): value=[{'path':flow}]
                        elif route.startswith('/contents/'+flow+'?'):
                            value={'content':base64.b64encode(b'on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n').decode()}
                        elif route.startswith('/pulls/4/reviews?'):
                            value=[{'id':2,'user':{'id':3},'state':'APPROVED','commit_id':'c'*40 if case=='stale_native_head' else head,'submitted_at':stale if case=='stale_native_time' else fresh}]
                        elif route.startswith('/actions/runs?'): value={'workflow_runs':[run]}
                        elif route.startswith('/actions/runs/6/attempts/1/jobs?'): value={'jobs':[{'name':'test','status':'completed','conclusion':'success'}]}
                        else: raise AssertionError('unhandled mocked route '+route)
                        yield io.BytesIO(json.dumps(value).encode())
                fake_event='memory://synthetic-event'
                def open_event(path,*args,**kwargs):
                    if path != fake_event: raise AssertionError('unexpected file access')
                    return io.StringIO(json.dumps(payload))
                with (patch.dict(os.environ,{'GITHUB_EVENT_PATH':fake_event,'GITHUB_EVENT_NAME':'workflow_dispatch','GITHUB_REF':'refs/heads/main','GH_TOKEN':'synthetic-fixture'},clear=True),
                      patch('builtins.open',side_effect=open_event),
                      patch('urllib.request.build_opener',return_value=MockOpener()),
                      patch('urllib.request.urlopen',side_effect=AssertionError('network forbidden')),
                      patch('socket.create_connection',side_effect=AssertionError('network forbidden')),
                      patch('time.sleep'),contextlib.redirect_stdout(io.StringIO()) as out):
                    if expected:
                        with self.assertRaisesRegex(ValueError,expected): runpy.run_path(merge.__file__,run_name='__main__')
                    else:
                        with self.assertRaises(SystemExit) as result: runpy.run_path(merge.__file__,run_name='__main__')
                        self.assertIsNone(result.exception.code)
                        self.assertIn('eligible',out.getvalue())
                        self.assertIn('live False',out.getvalue())
                self.assertTrue(calls)
                self.assertNotIn('PUT',[method for method,_ in calls])

    def test_retarget_epoch_and_bound_receipt(self):
        target = "develop/2.4.1"
        rows = [
            dict(id="r1", previousRefName=target, currentRefName="develop/2.4",
                 createdAt="2027-01-02T01:00:00Z"),
            dict(id="r2", previousRefName="develop/2.4", currentRefName=target,
                 createdAt="2027-01-02T02:00:00Z"),
        ]
        epoch = merge.base_epoch(rows, target)
        self.assertEqual(epoch[0], "r2")

        def receipt(n, when, body):
            return dict(id=n, author_association="OWNER", user={"id": 1},
                        created_at=when, updated_at=when, body=body)

        before = receipt(1, "2027-01-02T01:59:59Z", "/merge-reviewed abc " + target)
        same = receipt(2, "2027-01-02T02:00:00Z", "/merge-reviewed abc " + target)
        after = receipt(3, "2027-01-02T02:00:01Z", "/merge-reviewed abc " + target)
        legacy = receipt(4, "2027-01-02T02:00:02Z", "/merge-reviewed abc")
        hold = receipt(5, "2027-01-02T02:00:03Z", "/hold-merge abc")
        self.assertFalse(merge.comment_ready([before, same, legacy], "abc", 1, target, epoch))
        self.assertFalse(merge.comment_ready([legacy], "abc", 1, target))
        with self.assertRaisesRegex(ValueError, "not current development target"):
            merge.comment_ready([after], "abc", 1, "develop/2.4", epoch)
        self.assertTrue(merge.comment_ready([before, after], "abc", 1, target, epoch))
        self.assertFalse(merge.comment_ready([after, hold], "abc", 1, target, epoch))
        with self.assertRaises(ValueError):
            merge.base_epoch(rows[:1], target)
        with self.assertRaisesRegex(ValueError, "invalid base history"):
            merge.base_epoch([None], target)
        with self.assertRaisesRegex(ValueError, "invalid evidence time"):
            merge.base_epoch([dict(rows[1], createdAt="unknown")], target)
        with self.assertRaisesRegex(ValueError, "discontinuous base history"):
            merge.base_epoch([rows[0], dict(rows[1], previousRefName="different")], target)
        with self.assertRaises(ValueError):
            merge.base_epoch([rows[0], rows[0]], "develop/2.4")
        with self.assertRaises(ValueError):
            merge.base_epoch([rows[0], dict(rows[1], createdAt=rows[0]["createdAt"])], target)

    def test_retarget_requires_fresh_original_ci(self):
        target = "develop/2.4.1"
        epoch = merge.base_epoch([dict(id="r", previousRefName="develop/2.4",
                                       currentRefName=target,
                                       createdAt="2027-01-02T02:00:00Z")], target)
        path = ".github/workflows/verify.yml"
        config = {path: (1, dict(on={"pull_request": {}}, jobs={"test": {}}))}
        run = dict(workflow_id=1, path=path, id=1, run_attempt=5, event="pull_request",
                   head_sha="abc", head_repository={"id": 5}, head_branch="topic",
                   pull_requests=[{"number": 4, "base": {"ref": target}}],
                   created_at="2027-01-02T01:59:00Z", status="completed",
                   conclusion="success", jobs=[dict(name="test", status="completed", conclusion="success")])
        with self.assertRaisesRegex(ValueError, "missing/stale"):
            merge.check_ci([], config, [run], 4, "abc", 5, "topic", target, epoch)
        run["created_at"] = "2027-01-02T02:00:01Z"
        self.assertEqual(merge.check_ci([], config, [run], 4, "abc", 5, "topic", target, epoch), 1)
        run["pull_requests"] = [{"number": 4, "base": {"ref": "develop/2.4"}}]
        with self.assertRaisesRegex(ValueError, "missing/stale"):
            merge.check_ci([], config, [run], 4, "abc", 5, "topic", target, epoch)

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
                pull_requests=[{"number": 4, "base": {"ref": "develop/2.4.1"}}],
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
        self.assertEqual(merge.check_ci(paths, configs, runs, 4, "abc", 5, "topic", "develop/2.4.1"), 2)
        # A green run against the former base cannot approve a re-targeted PR.
        runs[0]["pull_requests"] = [{"number": 4, "base": {"ref": "main"}}]
        with self.assertRaisesRegex(ValueError, "missing/stale"):
            merge.check_ci(paths, configs, runs, 4, "abc", 5, "topic", "develop/2.4.1")
        runs[0]["pull_requests"] = [{"number": 4, "base": {"ref": "develop/2.4.1"}}]
        for status in ["skipped", "failure"]:
            runs[-1]["jobs"][0]["conclusion"] = status
            with self.assertRaises(ValueError):
                merge.check_ci(paths, configs, runs, 4, "abc", 5, "topic", "develop/2.4.1")
        with self.assertRaises(ValueError):
            merge.check_ci(paths, configs, runs[:1], 4, "abc", 5, "topic", "develop/2.4.1")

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
            pull_requests=[{"number": 4, "base": {"ref": "develop/2.4.1"}}],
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
        self.assertEqual(merge.check_ci([], configs, runs, 4, "s", 5, "b", "develop/2.4.1"), 2)
        runs[1]["jobs"][0]["conclusion"] = "skipped"
        with self.assertRaises(ValueError):
            merge.check_ci([], configs, runs, 4, "s", 5, "b", "develop/2.4.1")
