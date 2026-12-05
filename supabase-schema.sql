-- Madinul Uloom Dars — Library Organizer Supabase Schema
-- Applied to Supabase project: shibilhashil-Project (clzrukxpxktxjvsnjtzr)

create table if not exists public.library_books (
  id text primary key,
  accession_no text not null unique,
  title text not null,
  category text not null default 'General',
  letter_category text not null default '',
  author text not null,
  publisher text not null default '',
  cover_url text not null default '',
  copies integer not null default 1,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.library_books
  add column if not exists cover_url text not null default '';

create table if not exists public.library_members (
  id text primary key,
  member_code text not null unique,
  type text not null default 'Student',
  name text not null,
  phone text not null default '',
  email text not null default '',
  department text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.library_loans (
  id text primary key,
  book_id text not null references public.library_books(id) on delete cascade,
  member_id text not null references public.library_members(id) on delete cascade,
  issue_date text not null,
  due_date text not null,
  remarks text not null default '',
  returned_at text,
  created_at timestamptz not null default now()
);

-- Indexes on foreign key columns for fast JOINs and cascade checks
create index if not exists library_loans_book_id_idx on public.library_loans (book_id);
create index if not exists library_loans_member_id_idx on public.library_loans (member_id);

-- Enable Row Level Security (RLS)
alter table public.library_books enable row level security;
alter table public.library_members enable row level security;
alter table public.library_loans enable row level security;

-- Grant Data API role privileges
grant select, insert, update, delete on public.library_books to anon, authenticated;
grant select, insert, update, delete on public.library_members to anon, authenticated;
grant select, insert, update, delete on public.library_loans to anon, authenticated;

-- Starter policies for browser publishable/anon key access (restrict to authenticated users if you add Supabase Auth later)
drop policy if exists "Allow anon access to library_books" on public.library_books;
create policy "Allow anon access to library_books"
  on public.library_books for all
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon access to library_members" on public.library_members;
create policy "Allow anon access to library_members"
  on public.library_members for all
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon access to library_loans" on public.library_loans;
create policy "Allow anon access to library_loans"
  on public.library_loans for all
  to anon, authenticated
  using (true)
  with check (true);

-- Public Storage bucket & RLS policies for Book Cover Photos
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'book-covers',
  'book-covers',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public read book covers" on storage.objects;
create policy "Public read book covers"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'book-covers');

drop policy if exists "Allow upload book covers" on storage.objects;
create policy "Allow upload book covers"
  on storage.objects for insert
  to anon, authenticated
  with check (bucket_id = 'book-covers');

drop policy if exists "Allow update book covers" on storage.objects;
create policy "Allow update book covers"
  on storage.objects for update
  to anon, authenticated
  using (bucket_id = 'book-covers')
  with check (bucket_id = 'book-covers');

drop policy if exists "Allow delete book covers" on storage.objects;
create policy "Allow delete book covers"
  on storage.objects for delete
  to anon, authenticated
  using (bucket_id = 'book-covers');
