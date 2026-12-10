# 12 · DevOps, Scaling & Load Balancing

> Principles: Infrastructure as Code, immutable deploys, everything observable, scale by measurement, not by guesswork.

---

## 1. Environments
| Env | Purpose | Data | Deploy |
|---|---|---|---|
| `local` | Dev | Docker Compose (Postgres+PostGIS, Redis, OpenSearch, LocalStack, Mailpit, PSP/KYC mocks) | — |
| `preview` | Per-PR ephemeral (web/admin on Vercel-style previews, API in shared dev cluster namespace) | Seeded fake data | On PR |
| `staging` | Pre-prod, prod-like, PSP/KYC **sandboxes** | Synthetic data only, never prod PII | On merge to `main` |
| `prod` | Live | Real | Promoted build after approval, progressive rollout |
| `dr` | Warm standby (Y2) | Replicated | Failover runbook |

## 2. Infrastructure (AWS af-south-1 + Cloudflare)

```mermaid
flowchart TB
  U[Users: Lagos, Abuja, Kano…] --> CF[Cloudflare edge\nLagos PoP · WAF · DDoS · Bot mgmt · CDN · Workers]
  CF -->|static & media| R2[(R2 / S3 media)]
  CF -->|API, WS| ALB[Application Load Balancer\n3 AZs · TLS · HTTP/2 · WS]
  subgraph VPC [VPC af-south-1 · private subnets in 3 AZs]
    ALB --> API[api pods\nHPA 3→60]
    ALB --> RT[realtime pods\nHPA 2→30]
    ALB --> SAF[safety pods\nmin 3, PDB, dedicated nodes]
    WK[worker pods\nKEDA on queue depth] 
    API & WK --> PGB[PgBouncer]
    PGB --> PGP[(RDS Postgres primary\nMulti-AZ)]
    PGP --> PGR[(Read replicas ×2)]
    API & RT & WK --> REDIS[(ElastiCache Redis cluster)]
    API & WK --> OSR[(OpenSearch 3-node)]
    API --> SQS[[SQS/SNS → MSK later]]
    SAF --> SPG[(Safety RDS Multi-AZ)]
  end
  API -.NAT/egress allowlist.-> EXT[PSP · KYC · SMS · LLM]
```

- **Compute:** start on **ECS Fargate** (lowest ops). Move to **EKS** when service count > 6 or a spot/GPU mix is needed. Pods/tasks are stateless, 12-factor
- **Ingress / load balancing:**
  - L7 at edge: Cloudflare (Anycast, WAF, rate limiting, caching of public GETs such as public profiles and the category catalog)
  - L7 in region: ALB with path routing (`/v1/*` → api, `/ws` → realtime with **sticky sessions off**; state lives in the Redis adapter so any pod can serve any socket), health checks on `/healthz` (liveness) and `/readyz` (DB+Redis reachability)
  - Least-outstanding-requests algorithm for the API target group. Slow-start 30 s for new targets
  - Connection draining 30 s on deploy. WebSocket clients reconnect with backoff + resume token
- **Database scaling path:**
  1. Vertical (r7g) + PgBouncer transaction pooling + read replicas for feed/admin/reporting
  2. Partition hot tables by time (`clock_events`, `location_pings`, `postings`, `notifications`) with pg_partman
  3. Move search and feeds fully to OpenSearch. Analytics to ClickHouse
  4. Shard by region (state cluster) only if needed (> 50k writes/s). The ledger remains single-primary for strong consistency
- **Caching:** Redis read-through for catalog, rate bands, profiles (TTL 5 min + event invalidation). HTTP caching (ETag) for feed pages. CDN for media with image resizing at edge (WebP/AVIF, 3 sizes)
- **Queues:** SQS standard + DLQ for side effects, FIFO for per-engagement ordering (payouts). BullMQ for delayed timers (offer expiry, auto-approve)

## 3. Capacity plan (estimates)
| Metric | Launch | Year 1 | Year 2 |
|---|---|---|---|
| Registered users | 50k | 400k | 1.5M |
| DAU | 8k | 60k | 200k |
| Peak API RPS | 150 | 1,200 | 5,000 |
| Concurrent WebSockets | 2k | 20k | 80k |
| Clock events / day | 5k | 60k | 300k |
| Location pings / day (shift + SOS) | 200k | 3M | 15M |
| Est. monthly infra | ~$3–5k | ~$12–18k | ~$40–60k |

Autoscaling:
- API: HPA on CPU 60% + p95 latency custom metric. Min 3 (one per AZ)
- Realtime: connection count per pod (target 5k)
- Workers: KEDA on queue depth / age (target < 30 s age)
- Safety: fixed minimum (3) + HPA. Never scaled to zero. Dedicated capacity

## 4. CI/CD (GitHub Actions)

```mermaid
flowchart LR
  PR[Pull request] --> L[Lint · typecheck · unit · Semgrep · osv-scanner]
  L --> I[Integration tests\nTestcontainers]
  I --> B[Build images · SBOM · cosign sign]
  B --> P[Preview env + Playwright smoke + axe + Lighthouse budget]
  P --> M[Merge to main]
  M --> S[Deploy staging · DB migrations (expand) · E2E full · k6 smoke · ZAP]
  S --> A{Manual approval\n+ change ticket}
  A --> C[Prod canary 5% → 25% → 100%\nauto-rollback on SLO burn]
  C --> X[Contract migrations later release]
```

- **Trunk-based** development, short-lived branches, feature flags (Unleash / LaunchDarkly / GrowthBook) to decouple deploy from release
- **Migrations:** expand → migrate → contract across ≥ 2 releases. No destructive DDL in the same release as code that stops using it. Online index creation (`CONCURRENTLY`)
- **Mobile:** EAS Build + EAS Update (OTA for JS-only fixes, with staged rollout), Play Console staged rollout 10% → 50% → 100%, TestFlight for iOS. Minimum-version gate API to force-upgrade insecure builds
- **Web/PWA:** Workbox service worker with versioned precache, "Update available" prompt, Lighthouse CI budgets (LCP ≤ 2.5 s, TBT ≤ 200 ms, JS ≤ 170 KB)
- **IaC:** Terraform modules, remote state (S3 + DynamoDB lock), `terraform plan` on PR, Atlantis or GitHub OIDC-based apply (no static cloud keys)

## 5. Observability
| Signal | Tooling | Notes |
|---|---|---|
| Traces | OpenTelemetry SDK → Grafana Tempo / Datadog | Trace IDs propagated to mobile logs |
| Metrics | Prometheus / CloudWatch → Grafana | RED per endpoint, USE per resource, business KPIs (hours paid, fill rate) |
| Logs | Structured JSON (pino) → Loki / OpenSearch | PII redaction middleware. 30-day hot, 1-year cold |
| Errors | Sentry (web, mobile, API) | Release health, source maps |
| RUM | Sentry/Datadog RUM, Web Vitals | Segmented by network type & state |
| Synthetics | Checkly / Grafana synthetic | Login, feed, funding sandbox, **SOS every 5 min** |

### SLOs
| Service | SLI | SLO |
|---|---|---|
| Core API | Successful requests / total (excluding 4xx) | 99.9% / 30 d |
| Core API | p95 latency | < 300 ms reads |
| Safety | SOS accepted + console notified < 5 s | 99.95% |
| Payouts | Approved → settled < 24 h | 99.5% |
| Notifications | Job alert delivered < 60 s after publish | 99% |

Alerting on **error-budget burn rate** (multi-window: 2% in 1 h, 5% in 6 h), routed to on-call (PagerDuty / Opsgenie). Safety pages Safety on-call and Eng on-call at the same time.

## 6. Resilience & DR
- Multi-AZ for every stateful store. RDS PITR. Daily snapshots copied to a second region (eu-west-1) encrypted with a separate KMS key
- **RPO / RTO:** core 5 min / 1 h. Ledger 0 / 1 h (synchronous standby)
- Graceful degradation matrix:

| Dependency down | Behaviour |
|---|---|
| PSP A | Route funding/payouts to PSP B (adapter abstraction). Queue payouts |
| KYC provider | Queue checks. Allow browse. Fall back to secondary provider |
| SMS vendor | Failover chain. WhatsApp fallback for OTP |
| OpenSearch | Feed falls back to PostGIS query (reduced ranking) |
| Redis | Rate limits fail-closed for auth, fail-open for feed. Sockets reconnect |
| LLM | Category templates used for job drafts |

- Quarterly game days: AZ failure simulation, DB failover, restore-from-backup drill

## 7. Cost management
- Tagging per module/env. Budgets with alerts. Graviton instances. Savings Plans after 6 months of steady state
- Media: client-side compression + edge resizing + lifecycle to IA/Glacier
- SMS is a major cost: prefer push/WhatsApp, and use SMS only for OTP and critical alerts

## 8. Team & on-call (initial)
| Role | Count | Notes |
|---|---|---|
| Platform/DevOps engineer | 1 → 2 | Owns IaC, CI/CD, observability |
| Backend | 3 | Ledger/payments owner, matching owner, safety owner |
| Frontend web | 2 | PWA + admin |
| Mobile | 2 | RN/Expo |
| QA/automation | 1 | E2E + load |
| Security (fractional → FT Y2) | 0.5 | AppSec, compliance liaison |

On-call rotation weekly, with runbooks in the repo (`docs/runbooks/*`) for: payouts stuck, PSP outage, SOS path failure, DB failover, credential leak.
