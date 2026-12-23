-- The GLOBAL PAYG plan that Stripe orders refer to. It stays inactive on purpose:
-- it is sold only through /checkout, never through the older free activation paths.
INSERT INTO service_profiles(code,name,description,country,category,enabled_services,optional_services,connectivity,sim_type,is_active,is_system)
VALUES('data_only_sim_usa','Data-Only SIM (USA)','Data-only SIM profile for the United States — no voice or SMS, ideal for tablets, hotspots, and IoT data devices.','USA','data_only','["data", "hotspot"]','[]','["LTE", "5G"]','Both',true,true)
ON CONFLICT(code) DO NOTHING;
INSERT INTO plans(id,name,description,eligibility,country,plan_class,recurrence,duration,custom_duration,enable_roaming,
  general_data_amount,general_data_unit,voice_type,voice_minutes,sms_type,sms_count,enable_hotspot,
  roaming_type,price,currency,status,plan_identifier,is_global,service_profile_id)
SELECT '07e0b1a8-9958-4417-9571-b7d1c1bfa2c8','GLOBAL PAYG','10 GB of global data, valid for 10 years from activation.','Individual',ARRAY['US','CA','MX'],'Base','PayAsYouGo','Custom',315360000,true,
  10,'GB','NoVoice',0,'NoSMS',0,false,'PAYG','20.00','USD','inactive','PLAN-PAYG-GLOBAL-001',true,(SELECT id FROM service_profiles WHERE code='data_only_sim_usa')
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE id='07e0b1a8-9958-4417-9571-b7d1c1bfa2c8');
UPDATE templates SET plan_data=jsonb_set(plan_data::jsonb,'{price}','"20.00"'),updated_at=now()
WHERE template_uid='83100000-0000-4000-8000-000000000010' AND plan_data::jsonb->>'price'='10.00';
-- Repair the stale 1 GB catalog default, never subscriber or order records.
UPDATE plans SET general_data_amount=10,updated_at=now()
WHERE id='07e0b1a8-9958-4417-9571-b7d1c1bfa2c8' AND status='inactive'
  AND general_data_amount=1 AND general_data_unit='GB' AND voice_type='NoVoice' AND sms_type='NoSMS';
UPDATE templates SET plan_data=jsonb_set(plan_data::jsonb,'{generalDataAmount}','10'),updated_at=now()
WHERE template_uid='83100000-0000-4000-8000-000000000010' AND is_global
  AND plan_data->>'oxioPlanId'='07e0b1a8-9958-4417-9571-b7d1c1bfa2c8'
  AND plan_data->>'generalDataAmount'='1' AND plan_data->>'generalDataUnit'='GB'
  AND plan_data->>'voiceType'='NoVoice' AND plan_data->>'smsType'='NoSMS';
UPDATE plans SET duration='Custom',custom_duration=315360000,
  description='10 GB of global data, valid for 10 years from activation.',updated_at=now()
WHERE id='07e0b1a8-9958-4417-9571-b7d1c1bfa2c8' AND status='inactive'
  AND general_data_amount=10 AND general_data_unit='GB' AND voice_type='NoVoice' AND sms_type='NoSMS'
  AND (duration IS DISTINCT FROM 'Custom' OR custom_duration IS DISTINCT FROM 315360000);
UPDATE templates SET plan_data=(plan_data::jsonb || '{"duration":"Custom","customDuration":315360000}'::jsonb)::json,
  description='10 GB of global data, valid for 10 years from activation.',updated_at=now()
WHERE template_uid='83100000-0000-4000-8000-000000000010' AND is_global
  AND plan_data::jsonb @> '{"oxioPlanId":"07e0b1a8-9958-4417-9571-b7d1c1bfa2c8","generalDataAmount":10,"generalDataUnit":"GB","voiceType":"NoVoice","smsType":"NoSMS"}'
  AND NOT (plan_data::jsonb @> '{"duration":"Custom","customDuration":315360000}');
