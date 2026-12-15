-- Trade & Funding History Indexer schema for TreaPerps + TreaPools
-- Intended for a dedicated Supabase project (separate from cg-proxy).

create table if not exists public.perp_trade_history (
  id uuid primary key default gen_random_uuid(),
  tx_signature text not null unique,
  slot bigint,
  block_time timestamptz not null default now(),
  pool_address text not null,
  market_address text not null,
  symbol text not null,
  trader_address text not null,
  direction text not null check (direction in ('Open Long', 'Close Long', 'Open Short', 'Close Short', 'Liquidate')),
  price_usd numeric(20, 8) not null,
  size_usd numeric(20, 6) not null,
  collateral_usd numeric(20, 6) not null default 0,
  fee_usd numeric(20, 6) not null default 0,
  closed_pnl_usd numeric(20, 6) not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists idx_perp_trade_pool_time
  on public.perp_trade_history (pool_address, block_time desc);

create index if not exists idx_perp_trade_trader_time
  on public.perp_trade_history (trader_address, block_time desc);

create index if not exists idx_perp_trade_market_time
  on public.perp_trade_history (market_address, block_time desc);

create table if not exists public.perp_funding_history (
  id uuid primary key default gen_random_uuid(),
  tx_signature text not null,
  block_time timestamptz not null default now(),
  pool_address text not null,
  market_address text not null,
  symbol text not null,
  trader_address text not null,
  side text not null check (side in ('Long', 'Short')),
  size_usd numeric(20, 6) not null,
  payment_usd numeric(20, 6) not null,
  rate_bps numeric(12, 6) not null default 0,
  created_at timestamptz not null default now(),
  unique (tx_signature, trader_address, market_address)
);

create index if not exists idx_perp_funding_pool_time
  on public.perp_funding_history (pool_address, block_time desc);

create index if not exists idx_perp_funding_trader_time
  on public.perp_funding_history (trader_address, block_time desc);

alter table public.perp_trade_history enable row level security;
alter table public.perp_funding_history enable row level security;

drop policy if exists "Allow public read perp_trade_history" on public.perp_trade_history;
create policy "Allow public read perp_trade_history"
  on public.perp_trade_history
  for select
  using (true);

drop policy if exists "Allow public read perp_funding_history" on public.perp_funding_history;
create policy "Allow public read perp_funding_history"
  on public.perp_funding_history
  for select
  using (true);
