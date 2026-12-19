# AWS operator workflow

Use the hosted simulator for public, fictional scenarios and a loopback-only operator for IAM-signed review, publication, itinerary confirmation, and inbox reads. The proxy uses the existing `breakgraph` profile in `ap-southeast-2`. When its temporary session expires, refresh it with `aws login --profile breakgraph --region ap-southeast-2`. The browser bundle does not receive AWS credentials. [API Gateway IAM authorization](https://docs.aws.amazon.com/apigateway/latest/developerguide/permissions.html) · [AWS CLI login credentials](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)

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

1. Open **Replay demo** to walk through the three engine-calculated fictional steps. The local proxy serves replay from the shared engine and fixture without writing to AWS or reading the stored itinerary.
2. Return to the simulator to load the current AWS policy. Select **Updates**, then **Student F** under **Student inbox preview**. The preview shows only receipts returned by the signed, student-filtered inbox API. On the verified stack, policy v2 and itinerary v2 have one delivered update for Student F. Student C has an empty inbox.
3. To show AWS evidence, match the policy and itinerary versions to the delivery entry in the notification Lambda’s `/breakgraph/<stack-name>/notifications` log group. Avoid publishing or resetting the existing demo just to repeat the walkthrough.

For an authorized new change, choose a different proposed closure, open **Review policy**, inspect the impacts and recipients, then explicitly confirm and publish. If the API rejects a stale version, refresh and repeat the review. If the publish response is lost, check the current policy and inbox before retrying. The hosted Amplify site remains public and read-only.
