# Architecture: Ridgeline Quote Approvals

The same service runs in both environments. Locally it uses SQLite, CSV files and a mock stock API. In production it runs on AWS and reads Ridgeline's systems over a private connection. **Neither environment has a path that writes to SAP.**

Requirements and decisions are in the [PRD](PRD.md). Nothing here is built yet.

## 1. Mock environment (local)

Everything runs on one machine, with the clock set to 2026-10-12 09:30 Central.

```mermaid
flowchart LR
    drafts["draft_quotes.json"]
    user["Specialist or approver<br/>curl with X-User-Id header"]

    subgraph service["Quote service: Node 24, TypeScript, Express 5"]
        web["Web layer<br/>routes, Zod validation, user check"]
        app["Use cases<br/>process, approve, reject, list"]
        domain["Domain rules<br/>pricing, routing, duplicates"]
        web --> app
        app --> domain
    end

    rules["config/approval-rules.json"]
    csv["reporting_db CSV files"]
    stock["Mock stock API<br/>Python, port 8080, 10% failures"]
    db[("SQLite<br/>quotes, approvals, audit log")]
    out["outputs/routing_results.json"]

    drafts --> app
    user --> web
    rules -->|"validated at startup"| app
    csv -->|"read only"| app
    stock -->|"read only, timeout and retries"| app
    app --> db
    app --> out
```

| Part | Technology | Stands in for |
|---|---|---|
| Service | Node 24, TypeScript, Express 5 | Same code in production |
| Validation and money | Zod, decimal.js | Same code in production |
| Quotes and audit log | SQLite through `node:sqlite` | Amazon RDS for PostgreSQL |
| Pricing data | CSV files | Nightly reporting database |
| Stock | Python mock with a JSON fixture | Ridgeline's hourly stock API |
| Identity | `X-User-Id` header | Company single sign-on |
| Rules | JSON file | AWS AppConfig |
| Notifications | Stub, nothing is sent | Slack |
| Tests | Vitest | Same tests in the pipeline |

## 2. Production environment (AWS)

Sized for about 400 RFQs a week, or roughly 10 per working hour. One small container handles that easily, so the design protects quotes and audit records rather than chasing scale.

```mermaid
flowchart LR
    users["Specialists and approvers"]
    idp["Company identity provider"]
    extraction["RFQ extraction service"]
    slack["Slack<br/>notifications"]

    subgraph onprem["Ridgeline on premises"]
        sap["SAP<br/>system of record"]
        reporting[("Reporting database")]
        stock["Stock API"]
        sap -->|"nightly export, 02:00"| reporting
    end

    subgraph aws["AWS"]
        gateway["API Gateway HTTP API<br/>HTTPS and token check"]
        queue["Amazon SQS<br/>draft queue"]
        dlq["Dead-letter queue"]

        subgraph vpc["Private network"]
            service["Quote service<br/>one ECS Fargate task"]
            rds[("RDS for PostgreSQL<br/>one instance, automatic backups")]
        end

        vpn["Site-to-Site VPN"]
        config["AWS AppConfig<br/>approval rules"]
        archive["S3 with Object Lock<br/>audit archive"]
        nat["NAT gateway<br/>outbound only"]
        watch["CloudWatch<br/>logs, metrics, alarms"]
    end

    users -->|"sign in"| idp
    users -->|"request with token"| gateway
    gateway -->|"VPC link"| service
    extraction --> queue
    queue --> service
    queue -->|"repeated failures"| dlq

    service --> rds
    config --> service
    service -->|"daily audit export"| archive
    service -->|"send notification"| nat
    nat -->|"HTTPS"| slack
    service --> watch

    service -->|"read stock and prices"| vpn
    vpn -->|"read only"| stock
    vpn -->|"read only"| reporting
```

Arrows to on-premises systems show who starts the request. Data only comes back as reads.

| Need | Technology | Why |
|---|---|---|
| Run the service | One ECS Fargate task | One container runs the review API, reads the queue and refreshes prices. ECS replaces it if it fails |
| HTTPS and token check | API Gateway HTTP API | Reaches the container through a VPC link and AWS Cloud Map, with no load balancer |
| Sign in | Company identity provider (OIDC) | The gateway checks the token; the service maps the user to a role |
| Take in drafts | SQS with a dead-letter queue | Keeps drafts safe while the single container restarts. `draft_id` makes repeated deliveries harmless |
| Store quotes and audit | RDS for PostgreSQL, one small instance | One transaction covers a status change and its audit entry. Backups allow point-in-time recovery |
| Reach on-premises systems | Site-to-Site VPN | Private access to the two systems we read |
| Refresh prices | Timer inside the service | Copies the export after 02:00, and at startup if a refresh was missed |
| Change rules | AppConfig | Validates and rolls out a rule change without a code release |
| Keep audit evidence | S3 Object Lock | Archived records can't be changed or deleted during the retention period |
| Notify people | Slack app with a bot token | Tells people where they already work as soon as a quote is waiting |
| Reach Slack | NAT gateway | Lets the private container call out to the internet; nothing can call in through it |
| Keep secrets | Secrets Manager | The Slack token and the stock API and database credentials stay out of code |
| Deploy | GitHub Actions, ECR, AWS CDK | Tested images and repeatable infrastructure |

The gateway only checks tokens; it doesn't show a login page. A future web app would handle sign-in with the identity provider.

### Slack notifications

| Event | Who is told |
|---|---|
| A quote is ready for review | Shared specialist channel, naming the preparer, who can't sign it off |
| A specialist signs off a quote that needs approval | Direct message to the routed approver, or the backup if they are out |
| A quote is overdue | Reminder to the same person or channel. It is not reassigned |
| A quote has no available approver | Shared specialist channel |

- **Slack only notifies.** Approvals happen in the quote service, which checks the user's role and writes the audit entry.
- **Messages carry little data:** quote ID, reason for routing and waiting time. Customer names and prices stay in the service.
- **No message is lost.** Each one is saved in the same database transaction as the status change, then sent and retried until Slack accepts it. A retry can occasionally send a message twice, which is harmless.
- **People are matched by work email**, which must be added to the approver data because the reporting export doesn't include it.
- **Permissions:** `chat:write` to send messages and `users:read.email` to find people.

### Kept simple on purpose

| Left out | What we accept | Add it when |
|---|---|---|
| Load balancer | Traffic goes to one container | We need several containers with load-balancer health checks |
| Separate API, worker and sync services | They restart together | Draft processing slows down the review API |
| Second container, always running | Approvals pause briefly during a restart. Queued drafts wait | Ridgeline needs approvals without interruption |
| Multi-AZ database | Recovery from backup takes longer, and the last few minutes of changes could be lost | Ridgeline can't accept that recovery time or loss |
| Approve buttons in Slack | People open the quote service to decide | Approvers ask for it. It needs a public endpoint, verified Slack requests and a trusted link between Slack and company accounts |
| Direct Connect | The VPN depends on the internet | The VPN proves unreliable |

The database is the trade-off to agree with Ridgeline first, because it also holds the approval record. Multi-AZ is a settings change, not a redesign.

## 3. How a quote moves through production

1. The extraction service puts a draft on the queue.
2. The service checks for duplicates, prices the draft from the latest price copy, and reads stock with retries.
3. It applies the active rules, then saves the quote, flags, audit entry and pending Slack message in one transaction.
4. A specialist who didn't prepare the quote reviews it and signs off.
5. If needed, the manager or VP gets a Slack message and makes the final decision.
6. The quote is marked `approved`. Staff send it and enter it in SAP through their existing process.

## 4. Protecting SAP

- No component has an SAP connection or SAP credentials.
- The reporting database account has read-only permission.
- The stock client only makes `GET` requests.
- Firewall rules allow the VPN to reach only the reporting database and the stock API.

## 5. When something fails

| Failure | Result |
|---|---|
| Stock API is down | Retries, then the quote is flagged "stock unavailable after retries" and moves on |
| VPN is down | Stock is flagged as above. Pricing uses the last copy, flagged once the export is over 36 hours old |
| Nightly refresh is missed | Alarm. The original export time is kept, so an old copy never looks fresh |
| The container crashes | ECS starts a new one and approvals pause until it is ready. An unfinished draft returns to the queue. After repeated failures it goes to the dead-letter queue and raises an alarm |
| The database is lost | Restore from backup to a recent point in time. Approvals and draft processing stop until then |
| Slack is down or limits requests | Messages wait and are retried, respecting `Retry-After`. Quotes still appear in the review list and can be approved |
| Two people approve at once | Only the first succeeds; the second gets a 409 |
| A bad rule change | Validation rejects invalid rules. For valid but wrong rules, roll back in AppConfig |

## 6. Monitoring

| Measure | Alarm when |
|---|---|
| Draft-to-approval time, median and p90 by tier | p90 goes above the agreed target |
| Quotes waiting, by approver | Any quote is overdue |
| Quotes with no available approver | More than zero |
| Stock API failure rate after retries | Above the agreed level |
| Oldest unsent Slack message | Older than 5 minutes (starting value) |
| Age of reporting export | The 02:00 refresh is missed |
| Dead-letter queue size | More than zero |

## 7. Changing approval rules

1. A sales operations owner proposes a change to the rules.
2. The change is checked against the rules schema and tested on recent quotes to show which would route differently.
3. A second person approves it, and AppConfig rolls it out.
4. Each new routing decision records the rules version. Quotes already routed keep theirs unless they are edited.

Steps 2 and 3 need a small review workflow around AppConfig. It isn't part of the local build.

## 8. References

- [API Gateway private integrations](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-private.html): VPC link and Cloud Map without a load balancer
- [API Gateway JWT authorizers](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html): token checks
- [Slack chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage): channel and direct messages
- [Slack users.lookupByEmail](https://docs.slack.dev/reference/methods/users.lookupByEmail): finding people by email
- [Slack rate limits](https://docs.slack.dev/apis/web-api/rate-limits): `429` and `Retry-After`

## 9. To confirm with Ridgeline

- An AWS account and region, and approval for the VPN
- Reporting database engine and a read-only account
- Stock API authentication and rate limits
- Identity provider and the groups that map to each role
- Approval to install the Slack app, the specialist channel, and the work email of each approver
- How long audit records must be kept
- How long approvals can be down, and how much recent data could be lost, before Multi-AZ is worth its cost
