-- deploy/check-task-engine.sh 가 읽기 전용으로 돌린다. 갈래 이름과 수만 낸다.
with graph_done as (
  select id from tasks where engine = 'graph' and status = 'succeeded' and error_code is null
)
select 'engine' as key, coalesce(engine, 'none') as a, status as b, count(*)::int as n from tasks group by 2, 3
union all
select 'done', '-', '-', count(*)::int from graph_done
union all
select 'card', '-', '-', count(*)::int from graph_done g
where exists (select 1 from permission_requests p where p.task_id = g.id and p.status = 'answered' and p.answered_by is distinct from 'expired')
union all
select 'fail', coalesce(error_code, 'none'), '-', count(*)::int from tasks where engine = 'graph' and status = 'failed' group by 2
union all
select 'engine_fail', error_code, '-', count(*)::int from tasks where error_code in ('engine_mismatch', 'engine_unsupported') group by 2
union all
select 'no_checkpoint', '-', '-', count(*)::int from tasks t
where t.engine = 'graph' and t.status = 'awaiting_permission' and t.resume is null
  and not exists (select 1 from checkpoints c where c.thread_id = t.id::text)
order by 1, 2, 3;
