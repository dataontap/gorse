-- The GLOBAL PAYG plan that Stripe orders refer to. It stays inactive on purpose:
-- it is sold only through /checkout, never through the older free activation paths.
INSERT INTO service_profiles(code,name,description,country,category,enabled_services,optional_services,connectivity,sim_type,is_active,is_system)
VALUES('data_only_sim_usa','Data-Only SIM (USA)','Data-only SIM profile for the United States — no voice or SMS, ideal for tablets, hotspots, and IoT data devices.','USA','data_only','["data", "hotspot"]','[]','["LTE", "5G"]','Both',true,true)
ON CONFLICT(code) DO NOTHING;
INSERT INTO plans(id,name,description,eligibility,country,plan_class,recurrence,duration,enable_roaming,
  general_data_amount,general_data_unit,voice_type,voice_minutes,sms_type,sms_count,enable_hotspot,
  roaming_type,price,currency,status,plan_identifier,is_global,service_profile_id)
SELECT '07e0b1a8-9958-4417-9571-b7d1c1bfa2c8','GLOBAL PAYG','10 GB of global data for 30 days.','Individual',ARRAY['US','CA','MX'],'Base','PayAsYouGo','CalendarMonth',true,
  10,'GB','NoVoice',0,'NoSMS',0,false,'PAYG','20.00','USD','inactive','PLAN-PAYG-GLOBAL-001',true,(SELECT id FROM service_profiles WHERE code='data_only_sim_usa')
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE id='07e0b1a8-9958-4417-9571-b7d1c1bfa2c8');
UPDATE templates SET plan_data=jsonb_set(plan_data::jsonb,'{price}','"20.00"'),updated_at=now()
WHERE template_uid='83100000-0000-4000-8000-000000000010' AND plan_data::jsonb->>'price'='10.00';
-- The carrier plan was raised from 1 GB to 10 GB on 2026-12-22.
UPDATE plans SET general_data_amount=10,description='10 GB of global data for 30 days.',updated_at=now()
WHERE id='07e0b1a8-9958-4417-9571-b7d1c1bfa2c8' AND general_data_amount=1;
UPDATE templates SET plan_data=jsonb_set(plan_data::jsonb,'{generalDataAmount}','10'),updated_at=now()
WHERE template_uid='83100000-0000-4000-8000-000000000010' AND plan_data::jsonb->>'generalDataAmount'='1';
