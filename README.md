# BreakGraph

**Test a hostel closure date before students lose a place to stay.** BreakGraph shows university housing offices which students would be left without confirmed overnight accommodation if winter-break closure dates change, and the earliest closure that leaves no known gaps. Every student, hall and plan in it is fictional.

![BreakGraph what-if explorer: a Dec 20 closure leaves 3 fictional students with 7 uncovered nights](docs/screenshots/desktop.png)

**Live on AWS (ap-southeast-2):** [hosted simulator](https://demo.d1q48ypolwoo1.amplifyapp.com/) · [public simulation API](https://hhmb9polv2.execute-api.ap-southeast-2.amazonaws.com/demo/api/simulation)

## Why

Closure dates move, and students with fixed travel or no other place to stay find out last.

- In November 2024, Amherst College reversed a winter housing change after international students raised concerns about accommodation and travel. [The Amherst Student](https://amherststudent.com/article/winter-break-housing-policy-revised-over-international-student-complaints/)
- In November 2023, amid campus protests, NIT Srinagar brought its winter vacation forward by ten days and told hostel residents to vacate with immediate effect. [Careers360](https://news.careers360.com/nit-srinagar-declares-winter-vacation-10-days-ahead-of-schedule-vacate-hostels/amp)

Neither report is about this simulator, and its data does not describe either institution.

## Deployment status

| Item | Status |
| --- | --- |
| Backend stack (API Gateway, two Lambdas, DynamoDB with Streams, CloudWatch log groups) | Created Dec 17, 2026 with AWS SAM in ap-southeast-2 (16 resources). Updated Dec 19 from commit `7e4c397`. |
| Hosted frontend | Amplify Hosting over HTTPS, redeployed Dec 19 from commit `7e4c397` (manual deployment, job 2). |
| What-if explorer route (`GET /api/simulation?view=explore`) | Live since the Dec 19 update. |

### Dec 19, 2026 deployment of `7e4c397`

- Before deployment: Ruff, 48 pytest tests, cfn-lint, ESLint, TypeScript, the production build and 9 browser regression tests passed. `sam validate --lint` passed.
- The reviewed change set held three modifications and no additions, deletions or replacements: new code for `ApiFunction` and `NotificationFunction`, and a dynamic re-evaluation of the REST API body because it references the API function's ARN. The template, IAM roles, authorization, table and stream were unchanged. The stack reached `UPDATE_COMPLETE`.
- The public explorer route returned 7, 4, 2, 1 and 0 uncovered nights for Dec 20 to Dec 24 with Student C’s stay pending, and 5, 2, 0, 0 and 0 with it assumed confirmed. Earliest closure with no known gaps: Dec 24 pending, Dec 22 confirmed.
- Unsigned `POST /review`, `POST /publish`, `POST /confirm-alternative` and `GET /updates` returned 403. The public `GET /simulation` returned 200.
- With IAM-signed requests: a review created no updates; publishing without approval returned 400; stale policy and stale itinerary versions returned 409; the approved publish of Dec 24 returned policy v3 in 0.53 s.
- The DynamoDB Stream started the notifier, which logged `policy_version=3 itinerary_version=2 targets=1`. Student F’s update was delivered (1 of 1) about 5 seconds after the publish, measured by polling `/updates` once a second.
- Replaying the captured publication stream record into the notifier twice returned no batch failures and left exactly one stored receipt for policy v3.
- The public HTTPS site served the new build on desktop (1440 px) and mobile (375 px): first result in 1.5 s and 1.0 s, 7 → 2 → 0 through the walkthrough states, no console errors, no horizontal overflow, and the live panel read-only with policy v3 and itinerary v2.
- The account is on the AWS Free plan. No upgrade, purchase or IAM change was made.

Checks run against the deployed stack on Dec 17, 2026:

- The four restricted routes returned 403 without SigV4 signing. The signed operator workflow succeeded.
- Dec 20 gave 3 affected students and 7 uncovered nights. Dec 22 gave 1 and 2. Confirming Student C’s stay left 0 known gaps and 1 incomplete plan.
- A draft created no updates, publishing without approval returned 400, and stale policy and itinerary writes returned 409.
- DynamoDB Streams produced exactly one update for Student F. Replaying the captured event left one receipt. CloudWatch recorded delivery, publication and the stale-write rejection.

On Dec 19, after the verification publish, the live stack holds policy v3 (Dec 24) and itinerary v2 with Student C’s stay confirmed. The live policy and the explorer’s fictional Dec 24 baseline are deliberately separate.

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

The page has two parts.

**What-if explorer.** The page opens on one number: uncovered nights at the selected closure, with the existing closure beside it field by field (affected students, uncovered nights, incomplete plans). The break curve plots uncovered nights against every closure date in the operating window. It shares one horizontal axis with the night-by-night timeline below it, so the selected closure is a single line through both: select a point on the curve and every night after the line is closed. The axis starts at the earliest closure in the operating window, because earlier nights are the same under every option. **Assume confirmed** tests Student C’s pending Cedar Guesthouse stay as a hypothesis. **Play walkthrough** steps through the three scenarios the demo tells (Dec 20, Dec 22, then Dec 22 with the stay assumed confirmed), and the Student C panel below shows what each one means for that student. The explorer comes from a public, read-only API route that never reads or writes stored state, and nothing in it is saved.

| Closure | Stay pending: affected · nights | Stay assumed confirmed: affected · nights | Incomplete plans |
| --- | ---: | ---: | ---: |
| Dec 20 (proposed) | 3 · 7 | 3 · 5 | 1 |
| Dec 21 | 2 · 4 | 2 · 2 | 1 |
| Dec 22 | 1 · 2 | 0 · 0 | 1 |
| Dec 23 | 1 · 1 | 0 · 0 | 1 |
| Dec 24 (existing) | 0 · 0 | 0 · 0 | 1 |

The earliest closure with no known gaps is Dec 24 while the stay is pending, and Dec 22 once it is confirmed. Student F has not submitted dates, so every scenario counts one incomplete plan rather than calling the student safe.

**Live policy.** This panel shows the stored policy: published closure, policy and itinerary versions, and whether Student C’s stay is actually confirmed. Locally, choose a proposed closure, select **Confirm stay in live record** in Student C’s panel if needed, then **Review policy**. Check the review box and publish to create targeted in-app updates. The panel then traces the publish through to delivery, using the stored delivery receipts, and shows the first targeted student’s inbox. The **Updates** inbox shows each delivered message in a phone-style preview for the selected fictional student. The [demo guide](DEMO.md) and [AWS operator runbook](AWS-OPERATOR.md) cover the recorded walkthrough and a repeatable live publication.

## Architecture

```mermaid
flowchart LR
  Browser["Browser (Amplify Hosting)"] -->|"GET /simulation, public, read-only"| APIGW["API Gateway"]
  Operator["Loopback operator (SigV4)"] -->|"review / publish / confirm / updates, IAM"| APIGW
  APIGW --> ApiFn["API Lambda"]
  ApiFn -->|"conditional transaction"| DDB[("DynamoDB")]
  DDB -->|"Stream: publication events"| NotifyFn["Notification Lambda"]
  NotifyFn -->|"idempotent receipts"| DDB
  ApiFn -.-> CW["CloudWatch Logs"]
  NotifyFn -.-> CW
```

Locally, Vite proxies API requests to a Python server with a thread-safe, in-memory store. The closure engine, review checks, and notification rules are shared with the Lambda adapters.

In the AWS design, Amplify Hosting serves the React build. API Gateway routes requests to a Python Lambda, which reads the fictional roster and stores versions and publications in DynamoDB. A separate Lambda consumes DynamoDB Streams and creates targeted in-app updates. CloudWatch log groups retain function logs for seven days. [AWS SAM API authorization](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-property-api-apiauth.html) · [AWS SAM DynamoDB event sources](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-property-function-dynamodb.html)

- All dates refer to campus-local calendar nights. A stay includes its start date and excludes its departure date. The closure date is the first unavailable hostel night.
- The engine subtracts the union of hostel availability, confirmed alternatives and approved exceptions from the required stay. Missing dates remain unknown and are counted separately.
- The fixture’s confirmed operating window is Dec 20–24, 2026, inclusive. Both proposed and comparison dates must fall within it.
- The review is tied to the chosen date, planned messages, policy version, and itinerary version. Publication requires human confirmation. The DynamoDB transaction checks both versions and records the policy and event together. Drafts and reviews create no updates.
- Each publication or subsequent itinerary change creates a notice plan for the active policy and itinerary versions. The current inbox reads that version only. An old stream event can finish writing historical receipts without resurfacing old messages. A student whose gap resolves drops out of the current plan.
- The stream consumer conditionally writes each student’s receipt once per policy and itinerary revision. The inbox reports pending, partial, or delivered using stored receipt counts and polls while delivery is in progress. Publication acknowledgement is separate from delivery.
- `GET /api/simulation?view=explore` returns the what-if explorer for every closure in the operating window, with Student C’s stay pending and assumed confirmed. It is computed from the fixture alone and never touches DynamoDB, so the hosted explorer always matches the fictional baseline.
- Hosted GET `/api/simulation` is read-only and allows cross-origin access to the fictional scenario. Updates and every review or mutation route require IAM authorization in API Gateway. The hosted frontend is read-only. The [AWS operator runbook](AWS-OPERATOR.md) shows how to launch the loopback-only SigV4 proxy, review and publish policies, and preview delivered updates for a fictional student.
- Each Lambda has its own execution role and log group. The API role reads and writes the demo table. The notification role reads its specific stream and writes notification receipts to the same table. DynamoDB requires wildcard resource syntax for `ListStreams` metadata discovery, which is restricted to the stack Region. [DynamoDB service authorization](https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html)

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

The tests cover night boundaries, overlaps, missing plans, the comparison, the explorer’s values and its isolation from stored state, stale and concurrent writes, review confirmation, and notification retries. AWS adapter tests use stubbed DynamoDB requests and synthetic stream events. Browser regressions cover failed date changes, mutation refresh failures, asynchronous delivery, the explorer’s separation from the live record, an explorer outage, the walkthrough, the reduced-motion readout, and a 375-pixel mobile layout. Run them against the Vite server using an external Playwright Core install and a compatible Chrome or Chromium binary. The tests intercept API traffic and use the Python fixture for the initial simulation.

```sh
BREAKGRAPH_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs \
BREAKGRAPH_CHROME=/absolute/path/to/chrome \
BREAKGRAPH_PYTHON=.venv/bin/python \
node --test frontend/tests/simulator.browser.mjs
```

## Prepare the AWS build locally

Use an isolated SAM environment alongside the application environment. CRT lets both environments use a profile created with `aws login`. [AWS SAM installation](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) · [AWS login credentials provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-login-credentials.html)

```sh
python3.12 -m venv .venv/sam-cli
.venv/sam-cli/bin/python -m pip install 'aws-sam-cli==1.175.0' 'botocore[crt]'
export PATH="$PWD/.venv/sam-cli/bin:$PATH"
export SAM_CLI_TELEMETRY=0
sam build --profile breakgraph --region ap-southeast-2
sam validate --lint --template-file .aws-sam/build/template.yaml \
  --profile breakgraph --region ap-southeast-2
```

The build writes only local artifacts. SAM Local invocation also requires a running container runtime and a local DynamoDB environment for stateful requests. The loopback API supports the complete demo independently.

Cloud staging and change-set creation require explicit approval. Keep the stack in `ap-southeast-2`, review the processed change set and its IAM roles before execution, and use `VITE_API_BASE` from the stack output for the Amplify build. The current stack was deployed this way on Dec 17, 2026. See [Deployment status](#deployment-status).

## Limitations

- One fictional campus: 10 students, two halls and a five-day operating window. There are no real student records and no administrator validation yet.
- The engine models when a closure starts, not when hostels reopen.
- The review token is a hash of the reviewed inputs, not a stored record of a human review. IAM authorization and version checks limit who can publish and reject stale decisions, but the server does not prove a person opened the review.
- All policy state is one DynamoDB item, so the design holds one campus and one active policy.

## Attribution

- Project license is [MIT](LICENSE). AI tools used during the hackathon: OpenAI Codex (implementation, tests, documentation), ChatGPT (planning and review), and Claude Code (strategy review, the what-if explorer, the v3 interface and documentation). The v3 interface was designed with the Taste skill and reviewed screenshot by screenshot, used the [awesome-design-md](https://github.com/VoltAgent/awesome-design-md) collection (MIT) as a style reference only, and was checked with the 21st CLI review. No third-party code or assets were copied. The app has no runtime AI dependency.
- [React](https://github.com/facebook/react/blob/main/LICENSE), [Vite](https://github.com/vitejs/vite/blob/main/LICENSE), [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss/blob/main/LICENSE), [ESLint](https://github.com/eslint/eslint/blob/main/LICENSE), [typescript-eslint](https://github.com/typescript-eslint/typescript-eslint/blob/main/LICENSE), and [pytest](https://github.com/pytest-dev/pytest/blob/main/LICENSE) use MIT licenses.
- [TypeScript](https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt), and [Boto3](https://github.com/boto/boto3/blob/develop/LICENSE) use Apache-2.0. [cfn-lint](https://github.com/aws-cloudformation/cfn-lint/blob/main/LICENSE) uses MIT No Attribution. [Ruff](https://github.com/astral-sh/ruff) offers MIT or Apache-2.0.
- [Lucide](https://github.com/lucide-icons/lucide/blob/main/LICENSE) provides icons under ISC and MIT terms. [Inter](https://github.com/rsms/inter/blob/master/LICENSE.txt) uses the SIL Open Font License and is bundled through [Fontsource](https://fontsource.org/fonts/inter).
