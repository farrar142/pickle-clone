-- 걸어 온 전화에서 다시 걸지 말라고 한 번호는 그 기능을 걷어 낸 뒤에도 막는다.
INSERT INTO "phone_blocks" ("number_hash")
SELECT DISTINCT "phone_usage"."number_hash"
FROM "phone_inbound"
JOIN "phone_usage" ON "phone_usage"."call_id" = "phone_inbound"."id"
WHERE "phone_inbound"."refused" AND "phone_usage"."number_hash" IS NOT NULL
ON CONFLICT DO NOTHING;
