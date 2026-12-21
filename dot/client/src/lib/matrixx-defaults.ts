// Default Matrixx configuration templates for the 3-step workflow
// These can be customized per template

export const STEP1_DEFAULT_CONFIG = {
  "$": "MtxRequestMulti",
  "ApiEventData": {
    "$": "OXIOApiEventData",
    "TransactionId": "{{TransactionId}}"
  },
  "RequestList": [
    {
      "$": "MtxRequestGroupCreate",
      "ExternalId": "{{EU-ExternalId}}",
      "Name": "End-User Group",
      "TenantId": "Dot",
      "Tier": "EndUser",
      "TimeZone": "America/New_York",
      "Attr": {
        "$": "OXIOGroupExtension",
        "BrandId": "801b0f9a-a979-4c87-9ed6-87c9ae99b369"
      },
      "ServiceAddress": {
        "$": "MtxServiceAddressData",
        "PostalCode": "08854",
        "ExtendedPostalCode": "0000",
        "Region": "New Jersey"
      },
      "RelatedMsgId": "End User Group Creation"
    },
    {
      "$": "MtxRequestGroupPurchaseOffer",
      "GroupSearchData": {
        "$": "MtxGroupSearchData",
        "MultiRequestIndex": "0"
      },
      "OfferRequestArray": [
        {
          "$": "MtxPurchasedOfferData",
          "ExternalId": "Setup_MainBalance"
        }
      ],
      "RelatedMsgId": "Add Main Balance to Wallet"
    }
  ]
};

export const STEP2_DEFAULT_CONFIG = {
  "$": "MtxRequestMulti",
  "ApiEventData": {
    "$": "OXIOApiEventData",
    "TransactionId": "{{TransactionId}}"
  },
  "RequestList": [
    {
      "$": "MtxRequestSubscriptionCreate",
      "ExternalId": "{{Line-ExternalId}}",
      "TimeZone": "America/New_York",
      "GlCenter": "bill to account",
      "Attr": {
        "$": "OXIOSubscriberExtension",
        "BrandId": "801b0f9a-a979-4c87-9ed6-87c9ae99b369"
      },
      "ServiceAddress": {
        "$": "MtxServiceAddressData",
        "PostalCode": "08854",
        "ExtendedPostalCode": "0000",
        "Region": "New Jersey"
      },
      "TenantId": "Dot",
      "Status": 2,
      "RelatedMsgId": "New-Subscription"
    },
    {
      "$": "MtxRequestUserCreate",
      "NotificationPreference": "2",
      "TenantId": "Dot"
    },
    {
      "$": "MtxRequestUserAddSubscription",
      "RelatedMsgId": "Associate subscription to the user",
      "RoleArray": [
        {
          "$": "MtxRoleData",
          "PricingId": "1"
        }
      ],
      "UserSearchData": {
        "$": "MtxUserSearchData",
        "MultiRequestIndex": "1"
      },
      "SubscriptionSearchData": {
        "$": "MtxSubscriptionSearchData",
        "MultiRequestIndex": "0"
      }
    },
    {
      "$": "MtxRequestSubscriberPurchaseOffer",
      "SubscriberSearchData": {
        "$": "MtxSubscriberSearchData",
        "MultiRequestIndex": "0"
      },
      "OfferRequestArray": [
        {
          "$": "MtxPurchasedOfferData",
          "ExternalId": "Setup_MainBalance"
        },
        {
          "$": "MtxPurchasedOfferData",
          "ExternalId": "Setup_GlobalOffer_Balances"
        }
      ],
      "RelatedMsgId": "Add Main Balance to Wallet"
    },
    {
      "$": "MtxRequestDeviceCreate",
      "Attr": {
        "$": "OXIODeviceExtension",
        "Imsi": "{{Imsi}}",
        "AccessNumberArray": [
          "{{AccessNumber}}"
        ]
      },
      "TenantId": "Dot",
      "RelatedMsgId": "New-Device creation with Imsi and MSISDN"
    },
    {
      "$": "MtxRequestSubscriberAddDevice",
      "RelatedMsgId": "Add-Device-Subscription",
      "SubscriberSearchData": {
        "$": "MtxSubscriberSearchData",
        "MultiRequestIndex": "0"
      },
      "DeviceSearchData": {
        "$": "MtxDeviceSearchData",
        "MultiRequestIndex": "4"
      }
    },
    {
      "$": "MtxRequestGroupAddMembership",
      "GroupSearchData": {
        "$": "MtxGroupSearchData",
        "ExternalId": "{{EU-ExternalId}}"
      },
      "SubscriberArray": [
        {
          "$": "MtxSubscriberSearchData",
          "MultiRequestIndex": "0"
        }
      ],
      "RelatedMsgId": "Add Owner Line to the End User"
    }
  ]
};

export const STEP3_DEFAULT_CONFIG = {
  "$": "MtxRequestMulti",
  "ApiEventData": {
    "$": "OXIOApiEventData",
    "TransactionId": "{{TransactionId}}"
  },
  "RequestList": [
    {
      "$": "MtxRequestSubscriberRecharge",
      "Amount": "{{RechargeAmount}}",
      "Reason": "Plan TopUp",
      "RelatedMsgId": "Recharge by the customer",
      "SubscriberSearchData": {
        "$": "MtxSubscriberSearchData",
        "AccessNumber": "{{AccessNumber}}"
      }
    },
    {
      "$": "MtxRequestSubscriberPurchaseOffer",
      "SubscriberSearchData": {
        "$": "MtxSubscriberSearchData",
        "ExternalId": "{{Line-ExternalId}}"
      },
      "OfferRequestArray": [
        {
          "$": "MtxPurchasedOfferData",
          "ChargePurchaseProrationType": 3,
          "ExternalId": "US_Charge_TaxExcl_Recurring",
          "Attr": {
            "$": "OXIOPurchasedOfferExtension",
            "ChargeAmount": "{{PlanPrice}}",
            "CurrencyType": "USD"
          },
          "ParameterArray": [
            {
              "$": "MtxParameterData",
              "ParameterDefnId": "4",
              "ParameterName": "DataChargePercentage",
              "Value": {
                "$": "MtxParameterDecimalValue",
                "Value": "0.8"
              }
            },
            {
              "$": "MtxParameterData",
              "ParameterDefnId": "2",
              "ParameterName": "VoiceChargePercentage",
              "Value": {
                "$": "MtxParameterDecimalValue",
                "Value": "0.15"
              }
            },
            {
              "$": "MtxParameterData",
              "ParameterDefnId": "3",
              "ParameterName": "TextChargePercentage",
              "Value": {
                "$": "MtxParameterDecimalValue",
                "Value": "0.05"
              }
            }
          ]
        },
        {
          "$": "MtxPurchasedOfferData",
          "GrantPurchaseProrationType": 1,
          "ExternalId": "US_Voice_Recurring",
          "Attr": {
            "$": "OXIOPurchasedOfferExtension",
            "Grant": "{{VoiceMinutes}}",
            "Priority": 200,
            "BalanceId": "42423423425231",
            "OriginationLocations": [
              "US",
              "PR",
              "MX",
              "CA"
            ],
            "DestinationLocations": [
              "US",
              "PR",
              "MX",
              "CA"
            ]
          }
        },
        {
          "$": "MtxPurchasedOfferData",
          "GrantPurchaseProrationType": 1,
          "ExternalId": "US_Text_Recurring",
          "Attr": {
            "$": "OXIOPurchasedOfferExtension",
            "Grant": "{{SMSCount}}",
            "Priority": 200,
            "BalanceId": "42423423425234",
            "OriginationLocations": [
              "US",
              "PR",
              "MX",
              "CA"
            ],
            "DestinationLocations": [
              "US",
              "PR",
              "MX",
              "CA"
            ]
          }
        },
        {
          "$": "MtxPurchasedOfferData",
          "ExternalId": "Data_Recurring",
          "Attr": {
            "$": "OXIOPurchasedOfferExtension",
            "Grant": "{{DataAmountMB}}",
            "GrantUOM": "MB",
            "Priority": 210,
            "BalanceId": "42423423425237",
            "TrafficLabelId": "00000000-0000-0000-0000-000000000000",
            "RatingGroupList": [
              "1"
            ],
            "OriginationLocations": [
              "US",
              "PR",
              "MX",
              "CA"
            ],
            "DailyRoamingFUPLimit": "100"
          },
          "ParameterArray": [
            {
              "$": "MtxParameterData",
              "ParameterDefnId": "8",
              "ParameterName": "DataServiceSpeed",
              "Value": {
                "$": "MtxParameterStringValue",
                "Value": "MAX"
              }
            },
            {
              "$": "MtxParameterData",
              "ParameterDefnId": "9",
              "ParameterName": "RoamingFUPDefaultSpeed",
              "Value": {
                "$": "MtxParameterStringValue",
                "Value": "MAX"
              }
            },
            {
              "$": "MtxParameterData",
              "ParameterDefnId": "10",
              "ParameterName": "RoamingFUPLimitSpeed",
              "Value": {
                "$": "MtxParameterStringValue",
                "Value": "512Kbps"
              }
            }
          ]
        },
        {
          "$": "MtxPurchasedOfferData",
          "ExternalId": "Policy_Recurring",
          "ParameterArray": [
            {
              "$": "MtxParameterData",
              "ParameterDefnId": "11",
              "ParameterName": "DefaultTraficLabelId",
              "Value": {
                "$": "MtxParameterStringValue",
                "Value": "00000000-0000-0000-0000-000000000000"
              }
            },
            {
              "$": "MtxParameterData",
              "ParameterDefnId": "16",
              "ParameterName": "DefaultSpeed",
              "Value": {
                "$": "MtxParameterStringValue",
                "Value": "512Kbps"
              }
            }
          ]
        }
      ],
      "PurchasePackageData": {
        "$": "MtxPurchasePackageData",
        "Attr": {
          "$": "OXIOPurchasePackage",
          "OfferId": "{{PlanOfferId}}",
          "OfferName": "{{PlanName}}",
          "OfferType": "PLAN",
          "BillToAccount": "{{BillToAccount}}"
        },
        "CycleOffsetType": 3,
        "CycleOffset": 15,
        "PeriodInterval": "1",
        "PeriodType": 4,
        "CycleStartType": 3
      }
    }
  ]
};

export const STEP_CONFIGS = {
  1: STEP1_DEFAULT_CONFIG,
  2: STEP2_DEFAULT_CONFIG,
  3: STEP3_DEFAULT_CONFIG,
};

export const STEP_NAMES = {
  1: "User/Group Setup",
  2: "Line/Subscription Creation",
  3: "Plan Purchase",
};

export const STEP_DESCRIPTIONS = {
  1: "Create end-user group with brand association and main balance wallet",
  2: "Provision the line with IMSI, phone number, device, and user associations",
  3: "Apply plan with pricing, data/voice/SMS allowances, and speed policies",
};
