# AWS operator workflow

Use the hosted simulator for the public what-if explorer and live policy summary, and a loopback-only operator for IAM-signed review, publication, itinerary confirmation, and inbox reads. The proxy uses the existing `breakgraph` profile in `ap-southeast-2`. When its temporary session expires, refresh it with `aws login --profile breakgraph --region ap-southeast-2`. The browser bundle does not receive AWS credentials. [API Gateway IAM authorization](https://docs.aws.amazon.com/apigateway/latest/developerguide/permissions.html) · [AWS CLI login credentials](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)

The operator only needs `execute-api:Invoke` on these resources. Substitute the approved account and API IDs outside the repository. Creating the stack, reading CloudWatch logs, and inspecting CloudFormation outputs are separate roles or permissions. [API Gateway execution ARN format](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-control-access-using-iam-policies-to-invoke-api.html)

| Method | Resource suffix under `arn:aws:execute-api:ap-southeast-2:<account-id>:<api-id>/demo` |
| --- | --- |
| POST | `/POST/api/review` |
| POST | `/POST/api/publish` |
| POST | `/POST/api/confirm-alternative` |
| GET | `/GET/api/updates` |

## Open the loopback operator

With the repository virtual environment active, build the frontend with `VITE_API_BASE` unset. Pass the approved CloudFormation `FrontendApiBase` output, including `/demo/api`, to the proxy.

```sh
npm --prefix frontend run build
PYTHONPATH=backend python scripts/operator_proxy.py --api-base "$BREAKGRAPH_API_BASE"
```

Open [the AWS operator](http://127.0.0.1:8766/) on the same machine. The proxy serves the built UI and accepts only the exact loopback Host. Writes require the matching browser Origin. It signs only the existing simulator, review, publication, confirmation, and inbox routes at the specified Sydney API. Signed requests never follow redirects. AWS credentials stay in the local SDK session. Stop the proxy when the demo ends.

## Demonstrate without resetting AWS

The what-if explorer at the top of the page is served by the API Lambda's public, read-only `GET /api/simulation?view=explore` route. It always starts from the fictional Dec 24 baseline and never reads or writes DynamoDB, so it looks the same whatever the live policy is. The **Live policy** panel below it shows what is actually stored: the published closure, policy and itinerary versions, and whether Student C's stay is confirmed. The explorer's **Assume confirmed** toggle changes only the what-if.

## Repeatable live publication

Every publish creates the next policy version through the existing IAM-signed review and publish routes. Nothing is reset or reused, so a take can be repeated as often as needed. After the Dec 19 deployment check the live stack holds policy v3 (Dec 24), itinerary v2, with Student C's stay confirmed, so the off-camera Dec 24 step below is already done for the next take. With that itinerary, Dec 22, Dec 23 and Dec 24 each leave no known gaps, so each publication targets exactly one fictional student: Student F, whose dates are missing.

| Step | Proposed closure | Expected result |
| --- | --- | --- |
| Before recording (off camera) | Dec 24 | Policy v*n*+1. One update for Student F. The live panel now matches the explorer's existing date. |
| On camera | Dec 22 | Policy v*n*+2. Review lists one update for Student F. Delivery reaches 1 of 1. |
| Retake | Dec 24, then Dec 22 again | Two more versions. Earlier versions and receipts stay in DynamoDB. |

Each publication is a real change to the fictional demo stack and needs ritwik's explicit approval before it runs. Avoid Dec 20 and Dec 21 for the repeatable take. With Student C confirmed, Dec 20 targets Students A, B, C and F, and Dec 21 targets Students B, C and F, which complicates the story.

1. Refresh the session: `aws login --profile breakgraph --region ap-southeast-2`.
2. In a second terminal, follow the notification Lambda's log group: `aws logs tail /breakgraph/<stack-name>/notifications --follow --since 5m --profile breakgraph --region ap-southeast-2`. CloudWatch Live Tail in the console shows the same lines.
3. In the operator, set **Proposed closure to publish**, select **Review policy**, check the recipients, confirm, and publish.
4. The terminal shows `policy_version=<new> itinerary_version=2 targets=1`. Select **Updates**, then **Student F** under **Student inbox preview**, to show the delivered message in the phone-style inbox.
5. If the API rejects a stale version, refresh and repeat the review. If a publish response is lost, check the live panel and inbox before retrying.

The hosted Amplify site remains public and read-only.
