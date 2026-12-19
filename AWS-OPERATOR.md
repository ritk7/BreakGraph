# AWS operator workflow

Use the hosted simulator for public, fictional scenarios and an IAM-signed terminal session for review, publication, itinerary confirmation, and inbox reads. The terminal uses the existing `breakgraph` profile in `ap-southeast-2`. When its temporary session expires, refresh it with `aws login --profile breakgraph --region ap-southeast-2`. The browser bundle does not receive AWS credentials. [API Gateway IAM authorization](https://docs.aws.amazon.com/apigateway/latest/developerguide/permissions.html) · [AWS CLI login credentials](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)

The operator only needs `execute-api:Invoke` on these resources. Substitute the approved account and API IDs outside the repository. Creating the stack, reading CloudWatch logs, and inspecting CloudFormation outputs are separate roles or permissions. [API Gateway execution ARN format](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-control-access-using-iam-policies-to-invoke-api.html)

| Method | Resource suffix under `arn:aws:execute-api:ap-southeast-2:<account-id>:<api-id>/demo` |
| --- | --- |
| POST | `/POST/api/review` |
| POST | `/POST/api/publish` |
| POST | `/POST/api/confirm-alternative` |
| GET | `/GET/api/updates` |

## Rehearse after an approved deployment

For a repeatable demonstration on a stack that has already been exercised, use only the reads `snapshot = call("/simulation", signed=False)` and `inbox = call("/updates?student_id=F")`. Match the policy and itinerary versions in both responses to the notification Lambda’s CloudWatch entry. The existing verified demo stack has policy v2 and itinerary v2. Start the timeline’s **Replay demo** from a local build until the refined release is approved for deployment. That replay uses the shared engine and fictional fixture, so it can be restarted without resetting DynamoDB or delivering more updates.

Use the `FrontendApiBase` output from the approved stack, including `/demo/api`. Start with a fresh fictional stack state for the demonstration sequence. On later runs, use the returned versions and choose a closure different from the active policy.

First check that an unsigned GET to `/simulation` succeeds and unsigned requests to all four restricted routes return HTTP 403. For the three POST checks, send an empty JSON object, which cannot authorize a write even if a route is misconfigured. Repeat the restricted-route checks with a signed identity that lacks operator permissions and expect HTTP 403. Stop if any restricted route is public. The SAM template applies `AWS_IAM` by default, with an explicit public override only for simulation.

Then open Python with the repository virtual environment active and set the approved output as `BREAKGRAPH_API_BASE`. This helper signs the exact application request using the existing Boto3 and Botocore dependencies. It disables redirects, takes the profile credentials from the SDK provider chain, and keeps signing headers out of the terminal output.

```python
import json
import os
import re
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


region = "ap-southeast-2"
base = os.environ["BREAKGRAPH_API_BASE"].rstrip("/")
if not re.fullmatch(r"https://[a-z0-9]+\.execute-api\.ap-southeast-2\.amazonaws\.com/demo/api", base):
    raise ValueError("Use the approved BreakGraph API output for ap-southeast-2.")

session = boto3.Session(profile_name="breakgraph", region_name=region)
opener = build_opener(NoRedirect())


def call(path, payload=None, *, signed=True):
    method = "GET" if payload is None else "POST"
    body = None if payload is None else json.dumps(payload).encode()
    headers = {} if body is None else {"Content-Type": "application/json"}
    request = AWSRequest(method=method, url=base + path, data=body, headers=headers)
    if signed:
        credentials = session.get_credentials().get_frozen_credentials()
        SigV4Auth(credentials, "execute-api", region).add_auth(request)
    prepared = request.prepare()
    wire = Request(prepared.url, data=prepared.body, headers=dict(prepared.headers), method=method)
    try:
        with opener.open(wire, timeout=10) as response:
            return json.load(response)
    except HTTPError as error:
        raise RuntimeError(f"{method} {path} returned HTTP {error.code}") from None
```

1. Read the scenario with `snapshot = call("/simulation", signed=False)`. Build `draft = {key: snapshot[key] for key in ("policy_version", "itinerary_version")}` and set `draft["closure"] = "2026-12-22"`.
2. On a fresh fixture, run `draft.update(call("/confirm-alternative", draft))` to use the new itinerary version. Run `review = call("/review", draft)` and inspect `review["notices"]`. The remaining recipient should be fictional Student F.
3. After human approval, run `published = call("/publish", {**draft, "token": review["token"], "approved": True})`. Confirm the response advanced the policy version. HTTP 409 means the snapshot changed. Fetch current versions and review again. If the response is lost, read the current policy and inbox before deciding whether to retry.
4. Run `inbox = call("/updates")` and compare its policy and itinerary versions to `published`. Repeat at intervals while the same version is pending or partial, up to an operator timeout. `delivered` and `none` are terminal states for that revision. `delivery` reports the plan-wide count of stored in-app updates. `call("/updates?student_id=F")` filters messages while keeping the same plan-wide status.
5. If progress stops, use an existing authorized logging role to check the stream mapping and the `/breakgraph/<stack-name>/notifications` CloudWatch log group. A pending or partial status shows only the receipts currently stored. It cannot establish whether an unprocessed event is still retrying or has expired.

The runbook uses existing IAM routes and requires no new public mutation endpoint. Live authorization, delivery, and the profile’s effective privileges must be checked against the approved deployment.
