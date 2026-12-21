
# MCP Integration Guide: 2025-11-25

This guide explains how to integrate with the DOTM MCP server using the current specification (2025-11-25).

## Overview

The MCP specification version 2025-11-25 includes:

1. **Protocol Version**: `2025-11-25`
2. **CIMD (Client-Initiated Message Discovery)**: Recommended discovery mechanism
3. **Enhanced Authorization**: Bearer token authentication patterns

## Integration Steps

### 1. Initialize Connection

**Initialize Request:**
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-11-25",
    "capabilities": {},
    "clientInfo": {"name": "my-client", "version": "1.0"}
  }
}
```

### 2. Implement CIMD Discovery

CIMD (Client-Initiated Message Discovery) is now the recommended discovery mechanism. It provides a standardized way for clients to discover MCP server capabilities.

#### Add CIMD Endpoint

**Endpoint**: `/.well-known/mcp.json`

**Example Response:**
```json
{
  "schemaVersion": "2025-11-25",
  "server": {
    "name": "DOTM MCP Server",
    "version": "2.1.0"
  },
  "capabilities": {
    "resources": {
      "subscribe": false,
      "listChanged": true
    },
    "tools": {
      "listChanged": true
    },
    "prompts": {
      "listChanged": false
    }
  },
  "endpoints": {
    "messages": "/mcp/messages",
    "info": "/mcp",
    "docs": "/mcp/docs"
  }
}
```

#### Client Implementation

**Before (Manual Discovery):**
```python
# Client had to know the endpoint URL
MCP_ENDPOINT = "https://gorse.dotmobile.app/mcp/messages"
```

**After (CIMD Discovery):**
```python
import requests

# Discover MCP server capabilities
def discover_mcp_server(base_url):
    response = requests.get(f"{base_url}/.well-known/mcp.json")
    discovery_info = response.json()
    
    messages_endpoint = base_url + discovery_info["endpoints"]["messages"]
    return {
        "endpoint": messages_endpoint,
        "capabilities": discovery_info["capabilities"],
        "version": discovery_info["schemaVersion"]
    }

# Use discovery
server_info = discover_mcp_server("https://gorse.dotmobile.app")
MCP_ENDPOINT = server_info["endpoint"]
```

### 3. Update Authorization Headers

The 2025-11-25 specification provides clearer guidance on authorization patterns.

#### API Key Authentication

**Header Format:**
```
Authorization: Bearer mcp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

**Implementation:**
```python
import requests

API_KEY = "mcp_your_api_key_here"

headers = {
    "Content-Type": "application/json",
    "Authorization": f"Bearer {API_KEY}"
}

response = requests.post(
    MCP_ENDPOINT,
    json=request_payload,
    headers=headers
)
```

#### Firebase Authentication

For user-specific operations, you can also use Firebase tokens:

```python
FIREBASE_TOKEN = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9..."

headers = {
    "Content-Type": "application/json",
    "Authorization": f"Bearer {FIREBASE_TOKEN}"
}
```

### 4. Rate Limiting Headers

The updated specification includes standardized rate limiting headers:

**Response Headers:**
```
X-RateLimit-Limit: 1000
X-RateLimit-Remaining: 995
X-RateLimit-Reset: 2024-12-08T15:30:00Z
```

**Client Implementation:**
```python
def make_mcp_request(endpoint, payload, headers):
    response = requests.post(endpoint, json=payload, headers=headers)
    
    # Check rate limit headers
    rate_limit = response.headers.get('X-RateLimit-Limit')
    remaining = response.headers.get('X-RateLimit-Remaining')
    reset_time = response.headers.get('X-RateLimit-Reset')
    
    if remaining and int(remaining) < 10:
        print(f"Warning: Only {remaining} requests remaining until {reset_time}")
    
    return response.json()
```

## Complete Integration Example

```python
import requests

# CIMD Discovery
def discover_mcp_server(base_url):
    response = requests.get(f"{base_url}/.well-known/mcp.json")
    return response.json()

# Discover server
BASE_URL = "https://gorse.dotmobile.app"
discovery = discover_mcp_server(BASE_URL)
MCP_ENDPOINT = BASE_URL + discovery["endpoints"]["messages"]

# Initialize with new version
init_request = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-11-25",
        "capabilities": {},
        "clientInfo": {"name": "my-app", "version": "2.0"}
    }
}

# Include authorization header
API_KEY = "mcp_your_api_key_here"
headers = {
    "Content-Type": "application/json",
    "Authorization": f"Bearer {API_KEY}"
}

# Make request with rate limit awareness
response = requests.post(MCP_ENDPOINT, json=init_request, headers=headers)
result = response.json()

# Check rate limiting
if 'X-RateLimit-Remaining' in response.headers:
    remaining = int(response.headers['X-RateLimit-Remaining'])
    if remaining < 10:
        print(f"Warning: Low rate limit remaining: {remaining}")
```

## Integration Checklist

- [ ] Set `protocolVersion` to `2025-11-25` in initialize calls
- [ ] Use CIMD discovery endpoint `/.well-known/mcp.json` (recommended)
- [ ] Add `Authorization: Bearer` header for authenticated requests
- [ ] Implement rate limit header handling
- [ ] Test all integration points
- [ ] Update API documentation to reference 2025-11-25 spec

## Testing Your Migration

### 1. Test CIMD Discovery

```bash
curl https://gorse.dotmobile.app/.well-known/mcp.json
```

Expected response includes `schemaVersion: "2025-11-25"`

### 2. Test Initialize with New Version

```bash
curl -X POST https://gorse.dotmobile.app/mcp/messages \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-11-25",
      "capabilities": {},
      "clientInfo": {"name": "test-client", "version": "1.0"}
    }
  }'
```

Expected response: `"protocolVersion": "2025-11-25"`

### 3. Verify Rate Limiting

Check response headers for:
- `X-RateLimit-Limit`
- `X-RateLimit-Remaining`
- `X-RateLimit-Reset`

## Support and Resources

- **Specification**: https://modelcontextprotocol.io/specification/2025-11-25
- **Versioning Guide**: https://modelcontextprotocol.io/specification/versioning
- **DOTM API Docs**: https://gorse.dotmobile.app/mcp/docs
- **Support Email**: aa@dotmobile.app

---

*Last Updated: December 8, 2024*  
*Current Specification: 2025-11-25*
