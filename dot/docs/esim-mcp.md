# Dot eSIM tools for ChatGPT

Sells one eSIM profile for US$1.00 with no data plan. Payment happens on Stripe, never in chat.

## Connection

| Setting | Value |
|---|---|
| MCP server URL | `https://gorse.dotmobile.app/mcp/esim` |
| Transport | Streamable HTTP (POST, stateless) |
| Authentication | OAuth 2.1, authorization code with PKCE (S256) |
| Client ID | Shown as `client_id` at `https://gorse.dotmobile.app/mcp/esim/setup` once published |
| Client secret | None. Token endpoint authentication method is `none`. |
| Scopes | `openid email profile` |
| Redirect address | `https://chatgpt.com/connector_platform_oauth_redirect` |
| Resource metadata | `https://gorse.dotmobile.app/.well-known/oauth-protected-resource/mcp/esim` |
| Authorization server | `https://gorse.dotmobile.app/api/__clerk` |

API keys are not accepted. Use a predefined OAuth client: automatic client registration is off. Each customer signs in with a verified email address, and the tools reach only that customer's orders. If ChatGPT shows a different redirect address, add it in `redirectUris` in `server/checkout/mcp.ts` and on the "Dot eSIM for ChatGPT" OAuth application in Clerk.

## How an order moves

`awaiting_payment` -> `preparing_esim` -> `sending_email` -> `access_email_sent`. Other results: `needs_review`, `refunded`, `canceled`.

- Only a verified Stripe payment moves an order past `awaiting_payment`.
- Repeating `create_checkout` returns the same unfinished order and payment page.
- The email has a private link that works once and expires after 24 hours. A resend turns off the earlier link.
- Activation codes never appear in tool answers, emails or the order record.
- An uncertain carrier answer goes to `needs_review`; it is never sent twice.
- Failed emails are retried with growing pauses for about nine hours.
- Refunds and disputes turn off the link. They do not remove an eSIM that is already installed.

In the sandbox (preview) the carrier is never contacted: orders get a labelled eSIM that cannot be installed, and emails are saved in `.dot-dev/mail`.

## Tool schemas

### `get_products`

```json
{
  "name": "get_products",
  "title": "Get eSIM products",
  "description": "Use this to see the Dot eSIM for sale, its price and what is included.",
  "inputSchema": {
    "type": "object",
    "properties": {},
    "$schema": "http://json-schema.org/draft-07/schema#"
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "products": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string"
            },
            "name": {
              "type": "string"
            },
            "description": {
              "type": "string"
            },
            "amount": {
              "type": "integer"
            },
            "currency": {
              "type": "string"
            },
            "dotm_reward": {
              "type": "string"
            },
            "recurring": {
              "type": "boolean"
            },
            "includes_data_plan": {
              "type": "boolean"
            },
            "delivery": {
              "type": "string"
            }
          },
          "required": [
            "id",
            "name",
            "description",
            "amount",
            "currency",
            "dotm_reward",
            "recurring",
            "includes_data_plan",
            "delivery"
          ],
          "additionalProperties": false
        }
      },
      "test_mode": {
        "type": "boolean"
      }
    },
    "required": [
      "products",
      "test_mode"
    ],
    "additionalProperties": false,
    "$schema": "http://json-schema.org/draft-07/schema#"
  },
  "annotations": {
    "readOnlyHint": true,
    "destructiveHint": false,
    "openWorldHint": false
  },
  "execution": {
    "taskSupport": "forbidden"
  },
  "_meta": {
    "securitySchemes": [
      {
        "type": "oauth2",
        "scopes": [
          "openid",
          "email",
          "profile"
        ]
      }
    ]
  }
}
```

### `create_checkout`

```json
{
  "name": "create_checkout",
  "title": "Create eSIM checkout",
  "description": "Use this when the customer wants to buy one Dot eSIM profile for US$1.00. Returns a Stripe payment page; it does not charge anyone. The eSIM goes to the signed-in email address. Repeating the request returns the same unfinished order.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "product_id": {
        "type": "string",
        "const": "esim_beta",
        "description": "Product id from get_products"
      }
    },
    "required": [
      "product_id"
    ],
    "additionalProperties": false,
    "$schema": "http://json-schema.org/draft-07/schema#"
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "order_id": {
        "type": "string"
      },
      "status": {
        "type": "string",
        "enum": [
          "awaiting_payment",
          "preparing_esim",
          "sending_email",
          "access_email_sent",
          "needs_review",
          "refunded",
          "canceled"
        ]
      },
      "message": {
        "type": "string"
      },
      "checkout_url": {
        "type": [
          "string",
          "null"
        ]
      },
      "amount": {
        "type": "integer"
      },
      "currency": {
        "type": "string"
      },
      "dotm_reward": {
        "type": "string"
      },
      "email": {
        "type": "string"
      },
      "created_at": {
        "type": "string"
      },
      "paid_at": {
        "type": [
          "string",
          "null"
        ]
      },
      "access_email_sent_at": {
        "type": [
          "string",
          "null"
        ]
      },
      "access_link_expires_at": {
        "type": [
          "string",
          "null"
        ]
      },
      "access_link_used": {
        "type": "boolean"
      },
      "test_mode": {
        "type": "boolean"
      }
    },
    "required": [
      "order_id",
      "status",
      "message",
      "checkout_url",
      "amount",
      "currency",
      "dotm_reward",
      "email",
      "created_at",
      "paid_at",
      "access_email_sent_at",
      "access_link_expires_at",
      "access_link_used",
      "test_mode"
    ],
    "additionalProperties": false,
    "$schema": "http://json-schema.org/draft-07/schema#"
  },
  "annotations": {
    "readOnlyHint": false,
    "destructiveHint": false,
    "idempotentHint": true,
    "openWorldHint": true
  },
  "execution": {
    "taskSupport": "forbidden"
  },
  "_meta": {
    "securitySchemes": [
      {
        "type": "oauth2",
        "scopes": [
          "openid",
          "email",
          "profile"
        ]
      }
    ]
  }
}
```

### `get_order_status`

```json
{
  "name": "get_order_status",
  "title": "Get eSIM order status",
  "description": "Use this to check whether an eSIM order was paid, prepared and emailed. Leave out order_id for the latest order.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "order_id": {
        "type": "string",
        "pattern": "^acp_cs_[a-f0-9]{24}$",
        "description": "The order_id returned by create_checkout"
      }
    },
    "additionalProperties": false,
    "$schema": "http://json-schema.org/draft-07/schema#"
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "order_id": {
        "type": "string"
      },
      "status": {
        "type": "string",
        "enum": [
          "awaiting_payment",
          "preparing_esim",
          "sending_email",
          "access_email_sent",
          "needs_review",
          "refunded",
          "canceled"
        ]
      },
      "message": {
        "type": "string"
      },
      "checkout_url": {
        "type": [
          "string",
          "null"
        ]
      },
      "amount": {
        "type": "integer"
      },
      "currency": {
        "type": "string"
      },
      "dotm_reward": {
        "type": "string"
      },
      "email": {
        "type": "string"
      },
      "created_at": {
        "type": "string"
      },
      "paid_at": {
        "type": [
          "string",
          "null"
        ]
      },
      "access_email_sent_at": {
        "type": [
          "string",
          "null"
        ]
      },
      "access_link_expires_at": {
        "type": [
          "string",
          "null"
        ]
      },
      "access_link_used": {
        "type": "boolean"
      },
      "test_mode": {
        "type": "boolean"
      }
    },
    "required": [
      "order_id",
      "status",
      "message",
      "checkout_url",
      "amount",
      "currency",
      "dotm_reward",
      "email",
      "created_at",
      "paid_at",
      "access_email_sent_at",
      "access_link_expires_at",
      "access_link_used",
      "test_mode"
    ],
    "additionalProperties": false,
    "$schema": "http://json-schema.org/draft-07/schema#"
  },
  "annotations": {
    "readOnlyHint": true,
    "destructiveHint": false,
    "openWorldHint": false
  },
  "execution": {
    "taskSupport": "forbidden"
  },
  "_meta": {
    "securitySchemes": [
      {
        "type": "oauth2",
        "scopes": [
          "openid",
          "email",
          "profile"
        ]
      }
    ]
  }
}
```

### `resend_access_email`

```json
{
  "name": "resend_access_email",
  "title": "Resend eSIM email",
  "description": "Use this when the customer did not get the eSIM email, or the link expired or was already used. Emails a new private link to the address on the order and turns off the earlier link.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "order_id": {
        "type": "string",
        "pattern": "^acp_cs_[a-f0-9]{24}$",
        "description": "The order_id returned by create_checkout"
      }
    },
    "required": [
      "order_id"
    ],
    "additionalProperties": false,
    "$schema": "http://json-schema.org/draft-07/schema#"
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "order_id": {
        "type": "string"
      },
      "sent": {
        "type": "boolean"
      },
      "message": {
        "type": "string"
      },
      "email": {
        "type": "string"
      },
      "access_link_expires_at": {
        "type": [
          "string",
          "null"
        ]
      }
    },
    "required": [
      "order_id",
      "sent",
      "message",
      "email",
      "access_link_expires_at"
    ],
    "additionalProperties": false,
    "$schema": "http://json-schema.org/draft-07/schema#"
  },
  "annotations": {
    "readOnlyHint": false,
    "destructiveHint": true,
    "idempotentHint": false,
    "openWorldHint": true
  },
  "execution": {
    "taskSupport": "forbidden"
  },
  "_meta": {
    "securitySchemes": [
      {
        "type": "oauth2",
        "scopes": [
          "openid",
          "email",
          "profile"
        ]
      }
    ]
  }
}
```
