# BreakGraph

BreakGraph helps university housing administrators see who would lose overnight accommodation before they change winter-break hostel closure dates. The simulator uses 10 fictional student records.

In November 2024, Amherst College reversed a winter housing policy change after international students raised concerns about accommodation and travel. That incident motivated the project. The simulator uses its own fictional dates, hostels, and plans. [The Amherst Student’s reporting](https://amherststudent.com/article/winter-break-housing-policy-revised-over-international-student-complaints/)

## Run locally

Use Python 3.12 and Node.js 22.12+ within the Node 22 line, or Node.js 24.

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
PYTHONPATH=backend python -m breakgraph.local
```

In a second terminal:

```sh
cd frontend
npm ci
npm run dev
```

Open [the simulator](http://127.0.0.1:5173/). Both servers bind to loopback. Restart the Python server to reset the fixture, policy versions, and demo inbox.

| Scenario | Affected students | Uncovered nights | Incomplete plans |
| --- | ---: | ---: | ---: |
| Existing closure · Dec 24 | 0 | 0 | 1 |
| Proposed closure · Dec 20 | 3 | 7 | 1 |
| Comparison · Dec 22 | 1 | 2 | 1 |
| Dec 22 with Student C’s alternative confirmed | 0 | 0 | 1 |

Select **Use comparison date**, then **Confirm alternative** in Student C’s detail panel. **Review policy** previews messages before release. Check the review box and publish to create an in-app update for Student F, whose required stay dates are still unknown. The **Updates** inbox shows the published message and its fictional recipient.

## Architecture

Locally, Vite proxies API requests to a Python server with a thread-safe, in-memory store. The closure engine, review checks, and notification rules are shared with the Lambda adapters.

In the AWS design, Amplify Hosting serves the React build. API Gateway routes requests to a Python Lambda, which reads the fictional roster and stores versions and publications in DynamoDB. A separate Lambda consumes DynamoDB Streams and creates targeted in-app updates. CloudWatch log groups retain function logs for seven days. [AWS SAM API authorization](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-property-api-apiauth.html) · [AWS SAM DynamoDB event sources](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-property-function-dynamodb.html)

- All dates refer to campus-local calendar nights. A stay includes its start date and excludes its departure date. The closure date is the first unavailable hostel night.
- The engine subtracts the union of hostel availability, confirmed alternatives and approved exceptions from the required stay. Missing dates remain unknown and are counted separately.
- The fixture’s confirmed operating window is Dec 20–24, 2026, inclusive. Both proposed and comparison dates must fall within it.
- The review is tied to the chosen date, planned messages, policy version, and itinerary version. Publication requires human confirmation. The DynamoDB transaction checks both versions and records the policy and event together. Drafts and reviews leave the inbox empty.
- The stream consumer uses one conditional insert per policy version and student. If a batch is retried after a partial failure, already-written messages retain their original keys.
- Hosted GET `/api/simulation` is read-only and allows cross-origin access to the fictional scenario. Updates and every review or mutation route require IAM authorization in API Gateway. The hosted frontend is read-only because it has no browser identity or signing flow. An authorized operator can filter the current policy’s updates by fictional `student_id` through GET `/api/updates`.

## Verify

From the repository root with the virtual environment active:

```sh
ruff check backend tests
ruff format --check backend tests
pytest -q
cfn-lint --regions ap-southeast-2 --template template.yaml
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend run build
```

The tests cover night boundaries, overlaps, missing plans, the comparison, stale and concurrent writes, review confirmation, and notification retries. AWS adapter tests use stubbed DynamoDB requests and synthetic stream events. A headless Chrome smoke test exercised the local flow at desktop and mobile widths.

The SAM and Amplify configuration are checked in. Cloud deployment and SAM Local invocation are pending. SAM Local requires a SAM CLI installation, a running container runtime, and a DynamoDB environment for stateful requests. The loopback API supports the complete demo independently. Cloud deployment requires explicit approval after checking Free plan eligibility, the `breakgraph` profile’s IAM permissions, and estimated costs in `ap-southeast-2`. The Amplify build expects `VITE_API_BASE` from the SAM output.

## Attribution

- Project license is [MIT](LICENSE). OpenAI Codex assisted with implementation, testing, and documentation. The app has no runtime AI dependency.
- [React](https://github.com/facebook/react/blob/main/LICENSE), [Vite](https://github.com/vitejs/vite/blob/main/LICENSE), [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss/blob/main/LICENSE), [ESLint](https://github.com/eslint/eslint/blob/main/LICENSE), [typescript-eslint](https://github.com/typescript-eslint/typescript-eslint/blob/main/LICENSE), and [pytest](https://github.com/pytest-dev/pytest/blob/main/LICENSE) use MIT licenses.
- [TypeScript](https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt), and [Boto3](https://github.com/boto/boto3/blob/develop/LICENSE) use Apache-2.0. [cfn-lint](https://github.com/aws-cloudformation/cfn-lint/blob/main/LICENSE) uses MIT No Attribution. [Ruff](https://github.com/astral-sh/ruff) offers MIT or Apache-2.0.
- [Lucide](https://github.com/lucide-icons/lucide/blob/main/LICENSE) provides icons under ISC and MIT terms. [Inter](https://github.com/rsms/inter/blob/master/LICENSE.txt) uses the SIL Open Font License and is bundled through [Fontsource](https://fontsource.org/fonts/inter).
