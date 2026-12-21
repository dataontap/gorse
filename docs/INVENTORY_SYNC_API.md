# eSIM Inventory Sync API

This document describes the REST endpoints exposed by Gorse.dotmobile.app for
keeping the ICCID inventory in sync with [OXIOnetwork.com](https://oxionetwork.com).
The API supports both directions:

* **Pull**: OXIOnetwork can fetch the current inventory (full or incremental).
* **Push**: OXIOnetwork can upsert one or many ICCID records.

All endpoints live under the `/api/inventory/` prefix.

## Authentication

Every request must include a valid MCP API key via the standard
`Authorization` header:

```
Authorization: Bearer mcp_<your_api_key>
```

Keys are issued by the Gorse team via the existing MCP key management system,
each with its own per-hour rate limit. Failed auth returns `401`; exceeding the
rate limit returns `429`.

Successful responses include the standard MCP rate limit headers:

```
X-RateLimit-Limit: 1000
X-RateLimit-Remaining: 998
X-RateLimit-Reset: 2026-04-20T15:00:00.000000
```

Each call (read or write) is also written to `admin_audit_logs` for traceability.

## Data model

Each inventory record carries the full set of `iccid_inventory` columns:

| Field | Type | Notes |
|-------|------|-------|
| `id` | integer | server-assigned primary key |
| `iccid` | string | 18–22 digit ICCID, unique |
| `lpa_code` | string | LPA activation string |
| `country` | string | ISO country code (default `US`) |
| `line_id` | string | OXIO line id once activated |
| `status` | string | one of `available`, `allocated`, `active`, `inactive`, `reserved`, `retired`, `suspended` |
| `allocated_to_firebase_uid` | string | Firebase UID the SIM is reserved for |
| `assigned_to` | string | human-readable assignee (email, name) |
| `assigned_at` | ISO-8601 timestamp | when the SIM was assigned |
| `batch_upload_date` | ISO-8601 timestamp | when the SIM was loaded into stock |
| `created_at` | ISO-8601 timestamp | row creation |
| `updated_at` | ISO-8601 timestamp | last mutation (used for incremental sync) |

## Endpoints

### `GET /api/inventory/iccids`

Paginated list of inventory records, newest update first.

Query parameters:

| Param | Default | Description |
|-------|---------|-------------|
| `page` | `1` | 1-indexed page number |
| `page_size` | `100` | rows per page (max `500`) |
| `status` | – | filter by status (must be in the whitelist) |
| `country` | – | filter by ISO country code |
| `updated_since` | – | ISO-8601 timestamp; only rows with `updated_at >= value` |

Response:

```json
{
  "success": true,
  "page": 1,
  "page_size": 100,
  "total": 12345,
  "count": 100,
  "records": [
    {
      "id": 42,
      "iccid": "8910300000000000001",
      "lpa_code": "LPA:1$rsp.example.com$ABC123",
      "country": "US",
      "line_id": null,
      "status": "available",
      "allocated_to_firebase_uid": null,
      "assigned_to": null,
      "assigned_at": null,
      "batch_upload_date": "2026-04-01T12:00:00",
      "created_at": "2026-04-01T12:00:00",
      "updated_at": "2026-04-01T12:00:00"
    }
  ]
}
```

Example:

```bash
curl -H "Authorization: Bearer mcp_xxx" \
  "https://gorse.dotmobile.app/api/inventory/iccids?status=available&page_size=200&updated_since=2026-04-19T00:00:00Z"
```

### `GET /api/inventory/iccids/<iccid>`

Single record lookup. Returns `404` if the ICCID is unknown.

```bash
curl -H "Authorization: Bearer mcp_xxx" \
  https://gorse.dotmobile.app/api/inventory/iccids/8910300000000000001
```

```json
{
  "success": true,
  "record": { "iccid": "8910300000000000001", "status": "available", ... }
}
```

### `POST /api/inventory/iccids`

Upsert one or many ICCID records. The body may be:

* a single object: `{ "iccid": "...", "status": "available", ... }`
* an array: `[ { "iccid": "..." }, { "iccid": "..." } ]`
* a wrapped object: `{ "records": [ ... ] }`

Maximum batch size: **500** records per request.

Mutable fields: `lpa_code`, `country`, `line_id`, `status`,
`allocated_to_firebase_uid`, `assigned_to`, `assigned_at`,
`batch_upload_date`. Any other fields are ignored.

#### Active-row guard

ICCIDs already in `active` status are **not** mutated. They appear in the
result list as `"result": "skipped"` with a reason. This protects live SIMs
from being silently overwritten by a sync. To change an active SIM, update it
directly in Gorse.

#### Response

```json
{
  "success": true,
  "received": 3,
  "counts": { "created": 1, "updated": 1, "skipped": 1, "error": 0 },
  "results": [
    { "iccid": "8910300000000000001", "result": "created", "id": 101 },
    { "iccid": "8910300000000000002", "result": "updated", "id": 42 },
    { "iccid": "8910300000000000003", "result": "skipped",
      "reason": "iccid is already active and cannot be mutated via sync" }
  ]
}
```

Per-record results: `created`, `updated`, `skipped`, or `error` (with a
`reason`). The HTTP status is `200` even when individual records fail —
inspect the `results` array.

Example:

```bash
curl -X POST \
  -H "Authorization: Bearer mcp_xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "records": [
      {
        "iccid": "8910300000000000001",
        "lpa_code": "LPA:1$rsp.example.com$ABC123",
        "country": "US",
        "status": "available",
        "batch_upload_date": "2026-04-20T00:00:00Z"
      },
      {
        "iccid": "8910300000000000002",
        "status": "allocated",
        "allocated_to_firebase_uid": "firebase_uid_xyz",
        "assigned_to": "user@example.com",
        "assigned_at": "2026-04-20T10:15:00Z"
      }
    ]
  }' \
  https://gorse.dotmobile.app/api/inventory/iccids
```

## Error format

All errors return JSON with at least an `error` code and a human-readable
`message`:

```json
{ "error": "invalid_request", "message": "invalid iccid format: 12345" }
```

| HTTP | `error` | When |
|------|---------|------|
| 400 | `invalid_request` | Body/query is malformed, bad ICCID format, unknown status, bad timestamp, batch too large |
| 401 | `Unauthorized` | Missing or invalid MCP API key |
| 404 | `not_found` | Single-record lookup with unknown ICCID |
| 429 | `Rate Limit Exceeded` | API key rate limit hit; see `rate_limit` payload |
| 503 | `service_unavailable` / `database_unavailable` | Server not configured or DB down |
| 500 | `internal_error` | Unexpected server error |

## Recommended sync pattern

For an incremental pull, OXIOnetwork should:

1. Persist the last `updated_at` seen.
2. Page through `GET /api/inventory/iccids?updated_since=<last>&page=N` until
   `count < page_size`.
3. Update the local mirror.

For pushes, batch up to ~500 records and send them via `POST`. Inspect the
`results` array and retry only the ones that failed.
