import unittest
from scripts.ci.release_backmerge_guard import candidate, published, REPOSITORY_ID


class ReleaseBackmergeGuardTest(unittest.TestCase):
    def fixture(self):
        return {"repository": {"id": REPOSITORY_ID}, "pull_request": {
            "base": {"ref": "main", "repo": {"id": REPOSITORY_ID}},
            "head": {"ref": "release/2.4.0", "repo": {"id": REPOSITORY_ID}, "sha": "a" * 40}}}

    def test_exact_version_and_repository_are_required(self):
        self.assertEqual(candidate(self.fixture()), ("2.4.0", "a" * 40))
        for ref in ["develop/2.4", "main", "release/2.4", "release/02.4.0", "release/2.4.0-extra"]:
            event = self.fixture()
            event["pull_request"]["head"]["ref"] = ref
            self.assertIsNone(candidate(event))
        for side in ["head", "base"]:
            event = self.fixture()
            event["pull_request"][side]["repo"]["id"] = 123
            self.assertIsNone(candidate(event))
        event = self.fixture()
        event["pull_request"]["base"]["ref"] = "develop/2.4"
        self.assertIsNone(candidate(event))

    def test_exact_stable_tag_and_release_are_required(self):
        tag = {"ref": "refs/tags/v2.4.0", "object": {"type": "commit", "sha": "a" * 40}}
        release = {"tag_name": "v2.4.0", "draft": False, "prerelease": False, "published_at": "t"}
        self.assertTrue(published("2.4.0", "a" * 40, tag, release))
        self.assertFalse(published("2.4.0", "b" * 40, tag, release))
        for patch in [{"draft": True}, {"prerelease": True}, {"published_at": None}, {"tag_name": "v2.3.3"}]:
            self.assertFalse(published("2.4.0", "a" * 40, tag, {**release, **patch}))
        self.assertFalse(published("2.4.0", "a" * 40, {**tag, "object": {"type": "tag", "sha": "a" * 40}}, release))
