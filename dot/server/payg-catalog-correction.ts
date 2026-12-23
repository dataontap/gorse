import { DEFAULT_TEMPLATE_UID } from '@shared/global-templates';
export const PAYG_PLAN_IDENTIFIER = "PLAN-PAYG-GLOBAL-001";

export const PAYG_CATALOG_CORRECTION_SQL = `
  UPDATE plans
     SET voice_type = 'NoVoice',
         voice_minutes = 0,
         sms_type = 'NoSMS',
         sms_count = 0,
         updated_at = NOW()
   WHERE plan_identifier = '${PAYG_PLAN_IDENTIFIER}'
     AND (COALESCE(voice_minutes, 0) <> 0
          OR COALESCE(sms_count, 0) <> 0
          OR COALESCE(voice_type, '') <> 'NoVoice'
          OR COALESCE(sms_type, '') <> 'NoSMS')
`;

export const PAYG_TEMPLATE_CORRECTION_SQL = `
  UPDATE templates
     SET plan_data = ((plan_data::jsonb - 'voiceMinutes' - 'smsCount') || jsonb_build_object(
       'generalDataAmount', 1,
       'generalDataUnit', 'GB',
       'voiceType', 'NoVoice',
       'smsType', 'NoSMS'
     ))::json
   WHERE is_global = true
     AND template_uid IS DISTINCT FROM '${DEFAULT_TEMPLATE_UID}'
     AND plan_data::jsonb->>'oxioPlanId' = $1
     AND plan_data::jsonb IS DISTINCT FROM
       ((plan_data::jsonb - 'voiceMinutes' - 'smsCount') || jsonb_build_object(
         'generalDataAmount', 1,
         'generalDataUnit', 'GB',
         'voiceType', 'NoVoice',
         'smsType', 'NoSMS'
       ))
`;