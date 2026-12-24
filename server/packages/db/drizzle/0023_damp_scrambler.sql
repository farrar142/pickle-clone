CREATE SEQUENCE "public"."outside_seq";--> statement-breakpoint
-- 시각을 따르되 마지막 번호보다 늘 크다. 시퀀스는 되돌려지지 않고, 잠금은 함수 안에서 바로 놓아 트랜잭션끼리 물리지 않는다.
CREATE FUNCTION next_outside() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM pg_advisory_lock(hashtext('outside_seq'));
  n := GREATEST(nextval('outside_seq'), floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint);
  PERFORM setval('outside_seq', n);
  PERFORM pg_advisory_unlock(hashtext('outside_seq'));
  RETURN n;
END $$;--> statement-breakpoint
-- 기본값은 열을 더한 뒤에 건다: 있던 기억이 새 번호를 받지 않게(그것은 알게 된 때를 번호로 쓴다).
ALTER TABLE "memories" ADD COLUMN "outside_at" bigint;--> statement-breakpoint
ALTER TABLE "memories" ALTER COLUMN "outside_at" SET DEFAULT next_outside();
