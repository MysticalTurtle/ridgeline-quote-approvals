# Ridgeline Quote Approvals

A service that prices AI-generated draft quotes, checks stock, and routes each one to the right approver at once. A person approves every quote, every action is audited, and nothing writes to SAP.

## Repository

https://github.com/MysticalTurtle/ridgeline-quote-approvals

## How to Run

You need Node 24 and Python 3.9 or later.

```bash
npm install
npm run mock:stock        # terminal 1: mock stock API on port 8080
npm run process:samples   # terminal 2: writes outputs/routing_results.json
npm run start:demo        # terminal 2: service and demo page on http://localhost:3000
npm test                  # approval rules, API, retries and audit tests
```

`process:samples` and `start:demo` start the clock at the policy's assumed time, 2026-10-12 09:30 Central. `npm start` uses the real time.

**Demo page:** open http://localhost:3000, select **Load sample drafts**, and pick who you act as. Find an RFQ by its number, quote or customer, or tick **Only mine** to see the ones that person prepared or approves. To start over, stop the service and delete the `storage` folder.

**Stock outage:** stop the mock API and write to another file, so the real results stay untouched:

```bash
DATABASE_PATH=:memory: npm run process:samples -- outputs/outage.json
```

Every setting is optional:

| Variable | Default |
|---|---|
| `PORT` | `3000` |
| `DATABASE_PATH` | `storage/quotes.db` |
| `REPORTING_DB_PATH` | `data/reporting_db` |
| `STOCK_API_URL` | `http://localhost:8080` |
| `BUSINESS_NOW` | Real time |

## Approach

**The decision that matters most: route on the effective discount, not the one on the draft.** Contract prices are already below list, so the draft's discount understates what Ridgeline gives away. DQ-24103 proposes 22% but gives 26.22%, so it goes to the VP. DQ-24107 proposes 12% but gives 15.38%, so it needs a manager.

- **Pricing:** a contract price applies when it is valid today; otherwise the list price does. An expired contract is flagged. Amounts stay unrounded until output, so rounding never moves a quote across a threshold.
- **Stock:** the API is read in batches. Lines are flagged when a part is missing, out of stock, short, older than 24 hours, or needs a split shipment.
- **Routing:** the rules live in [`config/approval-rules.json`](config/approval-rules.json) and are validated at startup. The first matching tier wins. If the approver is out, the quote follows the backup chain.
- **Review:** a specialist who didn't prepare the quote signs off first and acknowledges its flags. The routed manager or VP then makes the final decision.
- **Audit:** each change and its audit entry are saved in one transaction. The database refuses to edit or delete audit entries.

| Method and path | Purpose |
|---|---|
| `POST /v1/drafts` | Send drafts (as `extraction-service`) |
| `GET /v1/quotes` | List quotes, with optional `status` and `approver_id` |
| `GET /v1/quotes/:id` | Quote detail |
| `POST /v1/quotes/:id/approve` | Sign off or approve |
| `POST /v1/quotes/:id/reject` | Reject, with a `reason` |
| `GET /v1/quotes/:id/audit` | History |
| `GET /health` | Service and pricing data status |

| Stub | In production |
|---|---|
| Editing a quote (`PATCH` returns 501) | Saves a new version, prices and routes it again, and cancels earlier approvals |
| `X-User-Id` header | Company single sign-on |
| Mock stock API and CSV files | Ridgeline's stock API and reporting database, read only |
| Notifications (nothing is sent) | Slack messages |
| Deploy job in the [pipeline](.github/workflows/ci-cd.yml) (prints the AWS steps, then smoke-tests the service) | Pushes an image to ECR and updates ECS Fargate with AWS CDK |

Requirements and decisions are in the [PRD](docs/PRD.md).

## Reliability

- **Stock API retries:** each call has a timeout and up to four attempts, with growing, partly random waits. If the API says how long to wait, the service waits that long, up to 10 seconds.
- **Stock unavailable:** after the last attempt the quote is flagged "stock unavailable after retries" and still routed. Stock is never guessed.
- **Old pricing data:** quotes are flagged when the export is over 36 hours old. The sample export is 31.5 hours old, so quotes aren't flagged, but `/health` reports the missed refresh.
- **Missing prices or approvers:** the quote is held and can't be approved. In the results it shows `approver_required` with no approver.
- **Duplicates:** the same RFQ and lines within 24 hours is a duplicate, even if the original was rejected. It is saved and audited, but nobody is asked to approve it.
- **Repeated deliveries:** sending the same draft again returns the first result. Reusing its ID with different content is refused.
- **Double approvals:** a decision is saved only if the quote hasn't changed since it was read. A second one gets a 409.
- **Roles:** only specialists can sign off, never their own quotes, and only the routed approver can approve. Others get a 403. The header is a demo check that anyone could fake, so production needs single sign-on.
- **Slow approvers:** a quote waiting over 120 minutes shows as overdue and keeps its approver.

## Production

This is the proposed design, not something deployed. See [the architecture document](docs/ARCHITECTURE.md) for the reasoning.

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

**Deployment and connections**
- GitHub Actions checks types and runs the tests on every pull request. Merging to `main` repeats them, then runs the deploy job, which is a mock today.
- One container on ECS Fargate is enough for about 400 RFQs a week, with PostgreSQL instead of SQLite.
- A private VPN gives read-only access to the reporting database and stock API. No component has an SAP connection.
- Approved quotes are sent and entered in SAP by staff, as they are today.

**Monitoring**
- Time from draft to approval, median and p90, by approval tier.
- Overdue quotes and quotes with no available approver.
- Stock API failures, age of the pricing data, and drafts that could not be processed.

**Changing approval rules without a code release**
- The rules move to AWS AppConfig, which validates, rolls out and rolls back changes.
- A second person approves each change after seeing which recent quotes would route differently.
- Each quote records the rules version that routed it.

**With two more weeks**
- Quote editing, with new pricing and routing.
- Single sign-on and Slack notifications.
- The move to PostgreSQL, tested against Ridgeline's real reporting database and stock API.
- A trial with one region, to measure the change in approval time.
