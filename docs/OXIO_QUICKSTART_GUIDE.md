
# OXIO API Quickstart Guide

This guide demonstrates the three core OXIO API operations needed to provision an eSIM:

1. **Create End User** - Register a new user in the OXIO system
2. **Activate Line** - Provision and activate an eSIM line for the user
3. **Retrieve Activation Details** - Get the eSIM profile information

---

## Base Configuration

**Base URL (Staging):** `https://api-staging.brandvno.com`

**Base URL (Production):** `https://api.brandvno.com`

**Authentication:** Basic Auth (API Key as username, Auth Token as password)

```python
import base64

api_key = "your_api_key"
auth_token = "your_auth_token"
credentials = f"{api_key}:{auth_token}"
encoded_credentials = base64.b64encode(credentials.encode('utf-8')).decode('utf-8')

headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Authorization': f'Basic {encoded_credentials}'
}
```

---

## 1. Create End User

Creates a new end user account in the OXIO system.

### Request

**Endpoint:** `POST /v2/end-users`

**Headers:**
```
Content-Type: application/json
Accept: application/json
Authorization: Basic <base64_encoded_credentials>
```

**Request Body:**
```json
{
  "sex": "UNSPECIFIED",
  "firstName": "John",
  "lastName": "Doe",
  "email": "john.doe@example.com"
}
```

### Response

**Success (200 OK):**
```json
{
  "endUserId": "550e8400-e29b-41d4-a716-446655440000",
  "firstName": "John",
  "lastName": "Doe",
  "email": "john.doe@example.com",
  "sex": "UNSPECIFIED",
  "createdAt": "2024-12-30T12:00:00Z",
  "status": "ACTIVE"
}
```

**Key Field:** Save the `endUserId` - you'll need it for the next step.

---

## 2. Activate Line (eSIM)

Activates an eSIM line for the end user.

### Request

**Endpoint:** `POST /v3/lines/line`

**Headers:**
```
Content-Type: application/json
Accept: application/json
Authorization: Basic <base64_encoded_credentials>
```

**Request Body:**
```json
{
  "lineType": "LINE_TYPE_MOBILITY",
  "countryCode": "US",
  "sim": {
    "simType": "EMBEDDED"
  },
  "endUser": {
    "brandId": "91f70e2e-d7a8-4e9c-afc6-30acc019ed67",
    "endUserId": "550e8400-e29b-41d4-a716-446655440000"
  },
  "activateOnAttach": false
}
```

**Field Descriptions:**
- `lineType`: Always use `"LINE_TYPE_MOBILITY"` for mobile lines
- `countryCode`: ISO country code (e.g., "US", "CA")
- `sim.simType`: Use `"EMBEDDED"` for eSIM
- `endUser.brandId`: Your OXIO brand identifier (get from OXIO support)
- `endUser.endUserId`: The `endUserId` from step 1
- `activateOnAttach`: Set to `false` to require manual activation

### Response

**Success (200 OK):**
```json
{
  "lineId": "line_abc123def456",
  "phoneNumbers": [
    {
      "phoneNumber": "+12125551234",
      "isPrimary": true,
      "status": "ACTIVE"
    }
  ],
  "iccid": "8910650420001501340F",
  "status": "ACTIVE",
  "activationUrl": "LPA:1$smdp.example.com$ABC123DEF456",
  "activationCode": "ABC123DEF456",
  "qrCodeUrl": "https://api.qrserver.com/v1/create-qr-code/?data=LPA:1$smdp.example.com$ABC123DEF456",
  "createdAt": "2024-12-30T12:05:00Z",
  "planId": "basic_esim_plan"
}
```

**Key Fields:**
- `lineId`: Unique identifier for this line
- `phoneNumbers[0].phoneNumber`: Assigned phone number
- `iccid`: SIM card identifier
- `activationUrl`: LPA string for eSIM installation
- `activationCode`: Manual activation code
- `qrCodeUrl`: QR code for easy eSIM installation

---

## 3. Retrieve Line Details

Get detailed information about an activated line.

### Request

**Endpoint:** `GET /v3/end-users/{endUserId}/lines`

**Headers:**
```
Accept: application/json
Authorization: Basic <base64_encoded_credentials>
```

**URL Parameters:**
- `{endUserId}`: The end user ID from step 1

**Example URL:**
```
GET /v3/end-users/550e8400-e29b-41d4-a716-446655440000/lines
```

### Response

**Success (200 OK):**
```json
{
  "lines": [
    {
      "lineId": "line_abc123def456",
      "phoneNumbers": [
        {
          "phoneNumber": "+12125551234",
          "isPrimary": true,
          "status": "ACTIVE"
        }
      ],
      "iccid": "8910650420001501340F",
      "status": "ACTIVE",
      "activationUrl": "LPA:1$smdp.example.com$ABC123DEF456",
      "activationCode": "ABC123DEF456",
      "planId": "basic_esim_plan",
      "dataUsage": {
        "used": "512000000",
        "limit": "10737418240",
        "unit": "BYTES"
      },
      "createdAt": "2024-12-30T12:05:00Z",
      "updatedAt": "2024-12-30T12:05:00Z"
    }
  ],
  "totalCount": 1
}
```

**Key Fields:**
- `lines[]`: Array of all lines for this user
- `dataUsage.used`: Data consumed in bytes
- `dataUsage.limit`: Total data allowance in bytes
- `status`: Current line status (ACTIVE, SUSPENDED, etc.)

---

## Complete Python Example

```python
import requests
import base64
import json

# Configuration
BASE_URL = "https://api-staging.brandvno.com"
API_KEY = "your_api_key"
AUTH_TOKEN = "your_auth_token"
BRAND_ID = "91f70e2e-d7a8-4e9c-afc6-30acc019ed67"

# Setup authentication
credentials = f"{API_KEY}:{AUTH_TOKEN}"
encoded_creds = base64.b64encode(credentials.encode('utf-8')).decode('utf-8')

headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Authorization': f'Basic {encoded_creds}'
}

# Step 1: Create End User
print("Step 1: Creating end user...")
user_payload = {
    "sex": "UNSPECIFIED",
    "firstName": "John",
    "lastName": "Doe",
    "email": "john.doe@example.com"
}

response = requests.post(
    f"{BASE_URL}/v2/end-users",
    headers=headers,
    json=user_payload,
    timeout=30
)

user_data = response.json()
end_user_id = user_data.get('endUserId')
print(f"✓ User created with ID: {end_user_id}")

# Step 2: Activate Line
print("\nStep 2: Activating eSIM line...")
line_payload = {
    "lineType": "LINE_TYPE_MOBILITY",
    "countryCode": "US",
    "sim": {
        "simType": "EMBEDDED"
    },
    "endUser": {
        "brandId": BRAND_ID,
        "endUserId": end_user_id
    },
    "activateOnAttach": False
}

response = requests.post(
    f"{BASE_URL}/v3/lines/line",
    headers=headers,
    json=line_payload,
    timeout=30
)

line_data = response.json()
line_id = line_data.get('lineId')
phone_number = line_data.get('phoneNumbers', [{}])[0].get('phoneNumber')
activation_url = line_data.get('activationUrl')

print(f"✓ Line activated:")
print(f"  Line ID: {line_id}")
print(f"  Phone Number: {phone_number}")
print(f"  Activation URL: {activation_url}")

# Step 3: Retrieve Line Details
print("\nStep 3: Retrieving line details...")
response = requests.get(
    f"{BASE_URL}/v3/end-users/{end_user_id}/lines",
    headers=headers,
    timeout=30
)

lines_data = response.json()
print(f"✓ Retrieved {lines_data.get('totalCount')} line(s)")
print(f"\nFull Line Details:")
print(json.dumps(lines_data, indent=2))
```

---

## Error Handling

Common error responses:

**401 Unauthorized:**
```json
{
  "error": "Invalid credentials",
  "message": "Authentication failed"
}
```

**400 Bad Request:**
```json
{
  "error": "Validation error",
  "message": "Invalid email format",
  "validation_errors": [
    {
      "field": "email",
      "message": "Must be a valid email address"
    }
  ]
}
```

**409 Conflict:**
```json
{
  "error": "User already exists",
  "message": "An end user with this email already exists"
}
```

---

## Testing in OXIO Test Interface

You can test these API calls using the test calls to environment (certain limitations exists in environments).

---

## Next Steps

After successfully activating an eSIM:

1. **Send activation details to user** - Email the activation URL/QR code
2. **Monitor data usage** - Track usage via the lines endpoint
3. **Manage line lifecycle** - Suspend, resume, or cancel lines as needed

For complete API documentation, refer to the OXIO API documentation or contact OXIO support.
