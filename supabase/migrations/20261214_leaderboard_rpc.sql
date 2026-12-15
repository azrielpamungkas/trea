-- Leaderboard aggregation RPC over perp_trade_history
-- Intended for the dedicated Indexer Supabase project.

create or replace function public.get_leaderboard(
  p_window_hours int default 720,
  p_sort_by text default 'total_pnl',
  p_limit int default 100,
  p_search text default ''
)
returns table (
  trader_address text,
  trades_count bigint,
  wins_count bigint,
  volume_usd numeric,
  realized_pnl numeric,
  fees_usd numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with filtered as (
    select *
    from public.perp_trade_history
    where (p_window_hours <= 0 or block_time >= now() - make_interval(hours => p_window_hours))
      and (coalesce(trim(p_search), '') = '' or trader_address ilike '%' || trim(p_search) || '%')
  ),
  agg as (
    select
      f.trader_address,
      count(*)::bigint as trades_count,
      count(*) filter (where f.closed_pnl_usd > 0)::bigint as wins_count,
      coalesce(sum(f.size_usd), 0)::numeric as volume_usd,
      coalesce(sum(f.closed_pnl_usd) - sum(f.fee_usd), 0)::numeric as realized_pnl,
      coalesce(sum(f.fee_usd), 0)::numeric as fees_usd
    from filtered f
    group by f.trader_address
  )
  select
    a.trader_address,
    a.trades_count,
    a.wins_count,
    a.volume_usd,
    a.realized_pnl,
    a.fees_usd
  from agg a
  order by
    case when p_sort_by = 'volume' then a.volume_usd end desc nulls last,
    case when p_sort_by = 'trades' then a.trades_count::numeric end desc nulls last,
    case when p_sort_by = 'fees' then a.fees_usd end desc nulls last,
    a.realized_pnl desc nulls last,
    a.volume_usd desc nulls last
  limit greatest(1, least(coalesce(p_limit, 100), 200));
$$;

grant execute on function public.get_leaderboard(int, text, int, text) to anon, authenticated;
