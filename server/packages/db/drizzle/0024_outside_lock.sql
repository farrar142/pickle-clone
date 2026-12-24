-- 잠금을 하위 트랜잭션에서 잡고 늘 되돌려 놓는다: 오류·취소 어느 길로 끝나도 잠금이 남지 않는다.
-- 잡고 있는 동안 기다리는 일이 없어 대기 한도는 두지 않는다. 시퀀스 값과 변수는 되돌려지지 않는다.
CREATE OR REPLACE FUNCTION next_outside() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('outside_seq'));
    n := GREATEST(nextval('outside_seq'), floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint);
    PERFORM setval('outside_seq', n);
    RAISE EXCEPTION USING ERRCODE = 'PKL01';
  EXCEPTION WHEN SQLSTATE 'PKL01' THEN
    NULL;
  END;
  RETURN n;
END $$;
