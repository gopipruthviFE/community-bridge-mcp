# Architecture

Diagrams of the system as built (GitHub renders the Mermaid blocks). [SPEC.md](SPEC.md) defines the behaviour; this page shows where it lives in the code.

## 1. High-level design (as built: local stdio)

```mermaid
flowchart LR
    subgraph Client["MCP client (Claude Desktop, demo script, E2E test)"]
        C[MCP Client SDK]
    end
    L["Launcher config<br/>CB_STAFF_ID, CB_DB_PATH"] -. env .-> S
    C <-- "JSON-RPC over stdio<br/>(stdout = protocol only)" --> S
    subgraph S["MCP server process (node dist/src/server.js)"]
        direction TB
        T["tools.ts<br/>10 tools, zod input/output schemas,<br/>error envelope"]
        I["identity.ts<br/>resolveCaller() per call"]
        P["permissions.ts<br/>role matrix, authorize()"]
        V["service.ts<br/>business rules, transactions"]
        M["money.ts<br/>integer cents"]
        G["logger.ts<br/>JSON lines"]
        T --> I --> P --> V
        V --> M
    end
    V <-- "better-sqlite3<br/>BEGIN IMMEDIATE" --> D[("SQLite file (WAL)<br/>CHECK, triggers,<br/>composite FKs")]
    G -- stderr --> E[Logs]
    R["npm run db:reset<br/>(scripts/reset-db.ts)"] -- "drop, create, seed" --> D
```

- **One process per identity.** The launcher fixes `CB_STAFF_ID`; no tool argument can change who the caller is.
- **Several processes, one database.** Case worker, manager and finance clients each run their own server process against the same SQLite file. SQLite's single-writer lock serializes every mutation across processes.
- **Startup never writes data.** Only `db:reset` creates or wipes it.

## 2. Request lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING: create_assistance_request<br/>(CASE_WORKER, no reservation)
    PENDING --> APPROVED: approve_request<br/>(PROGRAM_MANAGER)<br/>committed += amount
    PENDING --> REJECTED: reject_request<br/>(PROGRAM_MANAGER, reason)
    APPROVED --> PAID: record_payment<br/>(FINANCE)<br/>committed -= amount, paid += amount
    PENDING --> PENDING: approve fails<br/>INSUFFICIENT_FUNDS
    REJECTED --> [*]
    PAID --> [*]
```

Same-state retries (approve an APPROVED request, pay a PAID one, reject a REJECTED one) return `alreadyApplied: true` with no new effect. Every other transition is `INVALID_TRANSITION`, and a DB trigger refuses it even if code tried.

## 3. Approval: sequence and concurrency control

```mermaid
sequenceDiagram
    autonumber
    participant C as MCP client (manager)
    participant T as tools.ts
    participant I as identity.ts
    participant P as permissions.ts
    participant S as service.ts
    participant DB as SQLite
    C->>T: tools/call approve_request {requestId}
    T->>T: validate args (zod schema)
    T->>I: resolveCaller(CB_STAFF_ID)
    I->>DB: SELECT staff JOIN nonprofit
    I-->>T: Caller {role, nonprofitId} or UNAUTHENTICATED
    T->>S: approveRequest(caller, args)
    S->>P: authorize(caller, decide_request)
    P-->>S: ok or FORBIDDEN
    S->>DB: BEGIN IMMEDIATE (waits for the write lock)
    S->>DB: SELECT request WHERE id AND nonprofit_id
    alt already APPROVED
        S-->>T: alreadyApplied = true (no change)
    else not PENDING
        S->>DB: ROLLBACK
        S-->>T: INVALID_TRANSITION
    else PENDING
        S->>DB: UPDATE funds SET committed += amount<br/>WHERE allocation - committed - paid >= amount
        alt 0 rows changed
            S->>DB: ROLLBACK
            S-->>T: INSUFFICIENT_FUNDS
        else 1 row changed
            S->>DB: UPDATE requests SET status = APPROVED WHERE status = PENDING
            S->>DB: COMMIT
            S-->>T: request + fund summary
        end
    end
    T-->>C: structuredContent, or isError + error envelope
```

Three layers stop overspending: the write lock (`BEGIN IMMEDIATE`), the guarded `UPDATE`, and the `CHECK (committed + paid <= allocation)` constraint. `test/concurrency.test.ts` proves it with 10 competing OS processes.

## 4. Data model

```mermaid
erDiagram
    NONPROFITS ||--o{ STAFF : employs
    NONPROFITS ||--o{ PARTICIPANTS : serves
    NONPROFITS ||--o{ FUNDS : owns
    NONPROFITS ||--o{ REQUESTS : owns
    PARTICIPANTS ||--o{ REQUESTS : "receives"
    FUNDS ||--o{ REQUESTS : "pays for"
    STAFF ||--o{ REQUESTS : "creates / decides / pays"

    NONPROFITS {
        text id PK
        text name
    }
    STAFF {
        text id PK
        text nonprofit_id FK
        text role "CASE_WORKER | PROGRAM_MANAGER | FINANCE"
        int active
    }
    PARTICIPANTS {
        text id PK
        text nonprofit_id FK
        text name
        text city
    }
    FUNDS {
        text id PK
        text nonprofit_id FK
        int allocation_cents
        int committed_cents "CHECK committed + paid <= allocation"
        int paid_cents
    }
    REQUESTS {
        text id PK
        text nonprofit_id FK "same nonprofit as participant, fund, creator"
        text participant_id FK
        text fund_id FK
        text category
        text purpose "immutable"
        int amount_cents "immutable, > 0"
        text status "PENDING | APPROVED | REJECTED | PAID"
        text idempotency_key "UNIQUE per nonprofit + creator"
        text created_by FK
        text decided_by
        text paid_by
        text payment_id "UNIQUE"
    }
```

Composite foreign keys `(participant_id, nonprofit_id)`, `(fund_id, nonprofit_id)` and `(created_by, nonprofit_id)` make it impossible to store a request that mixes nonprofits.

## 5. Low-level design (modules)

```mermaid
classDiagram
    direction LR
    class tools_ts {
        createMcpServer(db, staffId) McpServer
        handle(tool, fn) ToolResult
        ok(data) ToolResult
        fail(AppError) ToolResult
    }
    class identity_ts {
        resolveCaller(db, staffId) Caller
    }
    class Caller {
        staffId
        name
        role
        nonprofitId
        nonprofitName
    }
    class permissions_ts {
        PERMISSIONS Record~Action, Role[]~
        can(role, action) bool
        authorize(caller, action) void
    }
    class service_ts {
        createRequest(db, caller, input) MutationResult
        approveRequest(db, caller, input) MutationResult
        rejectRequest(db, caller, input) MutationResult
        recordPayment(db, caller, input) MutationResult
        getRequest / listRequests / listParticipants
        getFundingSummary(db, caller, fundId?)
    }
    class MutationResult {
        request RequestView
        fund FundSummary
        alreadyApplied bool
    }
    class money_ts {
        parseAmountToCents(string) int
        formatCents(int) string
        money(int) Money
    }
    class AppError {
        code ErrorCode
        message
        details
    }
    class db_ts {
        openDb(file) DB
        SCHEMA_SQL
    }
    tools_ts --> identity_ts : resolves caller
    tools_ts --> service_ts : calls
    identity_ts --> Caller : returns
    service_ts --> permissions_ts : authorize first
    service_ts --> money_ts
    service_ts --> db_ts : transactions
    service_ts --> MutationResult : returns
    service_ts ..> AppError : throws
    tools_ts ..> AppError : maps to error envelope
```

Rule of the layers: `tools.ts` knows MCP but no business rules; `service.ts` knows business rules but not MCP. That is why the same service is exercised directly by unit tests and through MCP by the E2E tests.

## 6. Production target (spec §9, not built)

```mermaid
flowchart LR
    U[Staff in an MCP client] --> A["OAuth provider<br/>(Okta / Entra / Auth0)"]
    A -- "access token (aud = this server)" --> U
    U -- "Streamable HTTP + Bearer token" --> G["MCP server (HTTP)"]
    G -- "JWKS: verify signature, iss, aud, exp, scopes" --> A
    G -- "sub -> staff row -> role + nonprofit" --> DB[("Postgres<br/>row locks, audit log")]
    G --> SV["same service.ts"]
```

Only the transport and how the `Caller` is produced change; the service layer, permission matrix and tests stay the same.
