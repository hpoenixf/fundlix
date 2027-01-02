"""A trusted-base, read-only release identity check with one GitHub status output."""
import json
import os
import re
import urllib.error
import urllib.request

REPOSITORY = "hpoenixf/fundlix"
REPOSITORY_ID = 1434437757
CONTEXT = "release-backmerge/source"
SHA = re.compile(r"[0-9a-f]{40}")
VERSION = re.compile(r"release/((?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5}))")


def candidate(event):
    """Return release version and head only for a same-repository main promotion."""
    pr = event.get("pull_request") or {}
    base, head = pr.get("base") or {}, pr.get("head") or {}
    if (
        (event.get("repository") or {}).get("id") != REPOSITORY_ID
        or (base.get("repo") or {}).get("id") != REPOSITORY_ID
        or base.get("ref") != "main"
        or (head.get("repo") or {}).get("id") != REPOSITORY_ID
    ):
        return None
    ref, sha = head.get("ref"), head.get("sha")
    match = VERSION.fullmatch(ref) if isinstance(ref, str) else None
    if not match or not isinstance(sha, str) or not SHA.fullmatch(sha):
        return None
    return match.group(1), sha


def published(version, head, tag, release):
    """Only the exact published lightweight release tag can enter main."""
    obj = tag.get("object") or {}
    return (
        tag.get("ref") == "refs/tags/v" + version
        and obj.get("type") == "commit"
        and obj.get("sha") == head
        and release.get("tag_name") == "v" + version
        and release.get("draft") is False
        and release.get("prerelease") is False
        and bool(release.get("published_at"))
    )


class RefuseRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "API redirect refused", headers, fp)


def run_association(run, rows):
    """Find one exact current same-repository main PR for a trusted Verify event."""
    if (
        run.get("event") != "pull_request"
        or run.get("path") != ".github/workflows/verify.yml"
        or run.get("status") != "completed"
        or run.get("conclusion") != "success"
        or (run.get("head_repository") or {}).get("id") != REPOSITORY_ID
        or not isinstance(run.get("head_sha"), str)
        or not SHA.fullmatch(run["head_sha"])
        or not isinstance(run.get("head_branch"), str)
    ):
        return None
    matches = []
    for pr in rows:
        base, head = pr.get("base") or {}, pr.get("head") or {}
        if (
            (base.get("repo") or {}).get("id") == REPOSITORY_ID
            and base.get("ref") == "main"
            and (head.get("repo") or {}).get("id") == REPOSITORY_ID
            and head.get("ref") == run["head_branch"]
            and head.get("sha") == run["head_sha"]
            and type(pr.get("number")) is int
            and pr["number"] > 0
            and type(pr.get("id")) is int
        ):
            matches.append(pr)
    return matches[0] if len(matches) == 1 else None


def run():
    with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
        event = json.load(f)
    if (
        os.environ.get("GITHUB_REPOSITORY") != REPOSITORY
        or os.environ.get("GITHUB_EVENT_NAME") != "workflow_run"
        or os.environ.get("GITHUB_REF") != "refs/heads/main"
        or (event.get("repository") or {}).get("id") != REPOSITORY_ID
    ):
        raise ValueError("unexpected repository")
    if event.get("action") != "completed":
        raise ValueError("unexpected workflow event")
    upstream = event.get("workflow_run") or {}
    token = os.environ["GH_TOKEN"]
    opener = urllib.request.build_opener(RefuseRedirects())

    def api(path, body=None):
        req = urllib.request.Request(
            "https://api.github.com/repos/" + REPOSITORY + path,
            data=None if body is None else json.dumps(body).encode(),
            headers={
                "Authorization": "Bearer " + token,
                "Accept": "application/vnd.github+json",
                "Content-Type": "application/json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        with opener.open(req, timeout=15) as response:
            return json.load(response)

    # Use the trusted run metadata and re-read the exact PR. Never consume
    # PR artifacts, checkout PR code, or trust a title/comment as authorization.
    rows = upstream.get("pull_requests")
    if not isinstance(rows, list):
        raise ValueError("invalid Verify association")
    link = run_association(upstream, rows)
    if link is None:
        print("No unique same-repository main PR for this successful Verify; no status written")
        return 0
    pr = api("/pulls/" + str(link["number"]))
    current = run_association(upstream, [pr])
    if current is None or current["id"] != link["id"] or pr.get("state") != "open":
        print("PR changed or closed; no status written")
        return 0
    head = upstream["head_sha"]
    event = {"repository": event["repository"], "pull_request": pr}
    state, description = "failure", "Only the published release branch may enter main"
    item = candidate(event)
    if item:
        version, sha = item
        try:
            tag = api("/git/ref/tags/v" + version)
            release = api("/releases/tags/v" + version)
            if published(version, sha, tag, release):
                state, description = "success", "Exact published release tag matches PR head"
        except urllib.error.HTTPError as exc:
            print("Release read not verified:", exc.code)
    receipt = api("/statuses/" + head, {"state": state, "context": CONTEXT, "description": description})
    if receipt.get("state") != state or receipt.get("context") != CONTEXT:
        raise ValueError("status write unverified")
    print(description)
    return 0 if state == "success" else 1


if __name__ == "__main__":
    raise SystemExit(run())
