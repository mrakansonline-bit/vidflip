-- VidFlip database setup for Supabase.
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- It is safe to run again: it drops and recreates its own policies and functions.
--
-- What it enforces on the server (not just in the page):
--   * Students only see classes they joined with a class code.
--   * A student sees classmates' videos for a topic only when the teacher has
--     opened that topic for sharing AND the student has posted to that topic.
--   * Students can't opt out of sharing; they can leave a request, and the teacher
--     decides per video whether it goes on the class wall (on_wall).
--   * Stickers can only be added once that wall is unlocked, and only from a
--     fixed set of positive emoji.
--   * Watch tracking (how long each student watched, where they skipped or
--     scrolled away) can be written only by that student and read only by the teacher.
--   * Only teacher accounts can create classes. The first real (email) account
--     to sign in becomes the teacher automatically; nobody else can after that
--     unless you add them to the teachers table.

create extension if not exists pgcrypto;

-- ---------- Tables ----------

create table if not exists public.teachers (
  user_id uuid primary key references auth.users on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.classes (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  code text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  class_id uuid not null references public.classes on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  joined_at timestamptz not null default now(),
  primary key (class_id, user_id)
);

create table if not exists public.topics (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  prompt text not null default '' check (char_length(prompt) <= 800),
  open boolean not null default true,
  shared boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists classes_code_lower_idx on public.classes (lower(code));
create index if not exists topics_class_idx on public.topics (class_id);

create table if not exists public.submissions (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references public.topics on delete cascade,
  class_id uuid not null references public.classes on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  name text not null default '',
  title text not null check (char_length(title) between 1 and 120),
  kind text not null check (kind in ('canva', 'link', 'file')),
  url text check (url is null or (url ~ '^https://' and char_length(url) <= 1000)),
  storage_path text unique,
  created_at timestamptz not null default now(),
  check ((kind = 'file' and storage_path is not null and url is null)
      or (kind <> 'file' and url is not null and storage_path is null))
);
-- A student can only *suggest* a preference ('' = no preference, 'share', 'private');
-- the teacher decides with on_wall. Videos are on the wall by default.
alter table public.submissions add column if not exists wall_request text not null default '';
alter table public.submissions add column if not exists on_wall boolean not null default true;
do $$ begin
  alter table public.submissions add constraint submissions_wall_request_choice
    check (wall_request in ('', 'share', 'private'));
exception when duplicate_object then null; end $$;
create index if not exists submissions_topic_idx on public.submissions (topic_id);
create index if not exists submissions_class_idx on public.submissions (class_id);
create index if not exists submissions_user_idx on public.submissions (user_id);

create table if not exists public.reactions (
  submission_id uuid not null references public.submissions on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  emoji text not null check (emoji in ('👏','🔥','💯','⭐','❤️','🙌','😂','💡')),
  created_at timestamptz not null default now(),
  primary key (submission_id, user_id, emoji)
);

create table if not exists public.reviews (
  submission_id uuid primary key references public.submissions on delete cascade,
  reviewed boolean not null default false,
  note text not null default '' check (char_length(note) <= 4000),
  updated_at timestamptz not null default now()
);


-- Watch tracking: one row per student per video per page visit.
create table if not exists public.views (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions on delete cascade,
  class_id uuid not null references public.classes on delete cascade,
  viewer_id uuid not null references auth.users on delete cascade,
  viewer_name text not null default '',
  kind text not null check (kind in ('file', 'canva', 'link')),
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  watched_seconds real not null default 0 check (watched_seconds between 0 and 86400),
  duration_seconds real check (duration_seconds is null or duration_seconds between 0 and 86400),
  last_position real check (last_position is null or last_position between 0 and 86400),
  ended_how text not null default 'watching'
    check (ended_how in ('watching', 'paused', 'finished', 'scrolled', 'left', 'opened_outside')),
  skips jsonb not null default '[]'
    check (jsonb_typeof(skips) = 'array' and jsonb_array_length(skips) <= 200)
);
create index if not exists views_class_idx on public.views (class_id);
create index if not exists views_submission_idx on public.views (submission_id);

-- ---------- Helper functions (run with owner rights so policies don't loop) ----------

create or replace function public.is_teacher() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from teachers where user_id = auth.uid());
$$;

create or replace function public.is_teacher_of(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from classes where id = cid and teacher_id = auth.uid());
$$;

create or replace function public.is_member_of(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where class_id = cid and user_id = auth.uid());
$$;

-- The Flipgrid rule: the topic is open for sharing AND I have posted to it.
create or replace function public.wall_unlocked(tid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from topics t
    where t.id = tid and t.shared
      and exists (select 1 from submissions s where s.topic_id = t.id and s.user_id = auth.uid())
  );
$$;

create or replace function public.folder_member(folder text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  return is_member_of(folder::uuid);
exception when others then
  return false;
end $$;

create or replace function public.folder_teacher(folder text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  return is_teacher_of(folder::uuid);
exception when others then
  return false;
end $$;

-- First email account to sign in becomes the teacher. Returns whether the caller is a teacher.
create or replace function public.claim_first_teacher() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    return false;
  end if;
  if exists (select 1 from teachers where user_id = auth.uid()) then
    return true;
  end if;
  lock table teachers in exclusive mode;
  if not exists (select 1 from teachers) then
    insert into teachers (user_id) values (auth.uid());
    return true;
  end if;
  return false;
end $$;

-- Class codes are a classroom item plus a number, like Apple3, Eraser5 or Paper7.
-- Students can type them in any capitalization.
create or replace function public.new_class_code() returns text
language plpgsql security definer set search_path = public as $$
declare
  words text[] := array['Apple','Eraser','Paper','Pencil','Crayon','Marker','Ruler','Glue',
    'Book','Desk','Chair','Globe','Map','Clock','Chalk','Folder','Binder','Notebook',
    'Backpack','Lunchbox','Stapler','Tape','Paint','Brush','Easel','Laptop','Sticker',
    'Bell','Locker','Lamp','Plant','Rug','Board','Pen','Magnet','Puzzle','Story','Poster',
    'Scissors','Calendar'];
  c text;
  tries int := 0;
begin
  loop
    tries := tries + 1;
    c := words[1 + floor(random() * array_length(words, 1))::int]
         || (case when tries <= 100 then 1 + floor(random() * 9)::int
                  else 10 + floor(random() * 90)::int end)::text;
    exit when not exists (select 1 from classes where lower(code) = lower(c));
  end loop;
  return c;
end $$;

create or replace function public.classes_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.teacher_id := auth.uid();
  new.code := new_class_code();
  new.created_at := now();
  return new;
end $$;
drop trigger if exists classes_before_insert on public.classes;
create trigger classes_before_insert before insert on public.classes
  for each row execute function public.classes_before_insert();

-- Teacher can get a fresh code if the old one leaks.
create or replace function public.new_code_for(cid uuid) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if not is_teacher_of(cid) then raise exception 'Only the class teacher can change the code'; end if;
  c := new_class_code();
  update classes set code = c where id = cid;
  return c;
end $$;

-- Student joins a class with a code. Works for brand-new anonymous student accounts.
create or replace function public.join_class(p_code text, p_name text) returns json
language plpgsql security definer set search_path = public as $$
declare
  c record;
  n text := btrim(coalesce(p_name, ''));
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if char_length(n) < 1 or char_length(n) > 80 then raise exception 'Enter your name'; end if;
  select * into c from classes where lower(code) = lower(btrim(coalesce(p_code, '')));
  if not found then raise exception 'No class has that code'; end if;
  insert into members (class_id, user_id, name) values (c.id, auth.uid(), n)
    on conflict (class_id, user_id) do update set name = excluded.name;
  return json_build_object('id', c.id, 'name', c.name);
end $$;

-- Fill in who posted, from the class roster, so names can't be faked.
create or replace function public.submissions_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.user_id := auth.uid();
  select class_id into new.class_id from topics where id = new.topic_id;
  select name into new.name from members where class_id = new.class_id and user_id = auth.uid();
  if new.name is null then raise exception 'Join the class before posting'; end if;
  new.created_at := now();
  new.on_wall := true;
  new.wall_request := btrim(coalesce(new.wall_request, ''));
  return new;
end $$;

-- The teacher can only flip on_wall; everything else about a post stays as the student made it.
create or replace function public.submissions_before_update() returns trigger
language plpgsql as $$
declare keep boolean := new.on_wall;
begin
  new := old;
  new.on_wall := keep;
  return new;
end $$;
drop trigger if exists submissions_before_update on public.submissions;
create trigger submissions_before_update before update on public.submissions
  for each row execute function public.submissions_before_update();
drop trigger if exists submissions_before_insert on public.submissions;
create trigger submissions_before_insert before insert on public.submissions
  for each row execute function public.submissions_before_insert();

create or replace function public.reactions_before_insert() returns trigger
language plpgsql as $$
begin
  new.user_id := auth.uid();
  new.created_at := now();
  return new;
end $$;
drop trigger if exists reactions_before_insert on public.reactions;
create trigger reactions_before_insert before insert on public.reactions
  for each row execute function public.reactions_before_insert();


-- Views: fill in who watched from the roster, and lock the identity columns on update.
create or replace function public.views_before_write() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.viewer_id := auth.uid();
    select class_id into new.class_id from submissions where id = new.submission_id;
    select name into new.viewer_name from members where class_id = new.class_id and user_id = auth.uid();
    new.viewer_name := coalesce(new.viewer_name, 'Teacher');
    new.started_at := now();
  else
    new.id := old.id;
    new.submission_id := old.submission_id;
    new.class_id := old.class_id;
    new.viewer_id := old.viewer_id;
    new.viewer_name := old.viewer_name;
    new.kind := old.kind;
    new.started_at := old.started_at;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists views_before_write on public.views;
create trigger views_before_write before insert or update on public.views
  for each row execute function public.views_before_write();

-- ---------- Row-level security ----------

alter table public.teachers    enable row level security;
alter table public.classes     enable row level security;
alter table public.members     enable row level security;
alter table public.topics      enable row level security;
alter table public.submissions enable row level security;
alter table public.reactions   enable row level security;
alter table public.reviews     enable row level security;
alter table public.views       enable row level security;

do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies
           where schemaname = 'public'
             and tablename in ('teachers','classes','members','topics','submissions','reactions','reviews','views')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

create policy teachers_self on public.teachers for select using (user_id = auth.uid());

create policy classes_read on public.classes for select
  using (teacher_id = auth.uid() or public.is_member_of(id));
create policy classes_create on public.classes for insert with check (public.is_teacher());
create policy classes_edit on public.classes for update
  using (teacher_id = auth.uid()) with check (teacher_id = auth.uid());
create policy classes_remove on public.classes for delete using (teacher_id = auth.uid());

create policy members_read on public.members for select
  using (user_id = auth.uid() or public.is_teacher_of(class_id));
create policy members_remove on public.members for delete
  using (user_id = auth.uid() or public.is_teacher_of(class_id));

create policy topics_read on public.topics for select
  using (public.is_member_of(class_id) or public.is_teacher_of(class_id));
create policy topics_create on public.topics for insert with check (public.is_teacher_of(class_id));
create policy topics_edit on public.topics for update
  using (public.is_teacher_of(class_id)) with check (public.is_teacher_of(class_id));
create policy topics_remove on public.topics for delete using (public.is_teacher_of(class_id));

create policy submissions_read on public.submissions for select
  using (
    user_id = auth.uid()
    or public.is_teacher_of(class_id)
    or (on_wall and public.is_member_of(class_id) and public.wall_unlocked(topic_id))
  );
create policy submissions_teacher_edit on public.submissions for update
  using (public.is_teacher_of(class_id)) with check (public.is_teacher_of(class_id));
create policy submissions_create on public.submissions for insert
  with check (
    user_id = auth.uid()
    and public.is_member_of(class_id)
    and exists (select 1 from public.topics t
                where t.id = topic_id and t.class_id = submissions.class_id and t.open)
  );
create policy submissions_remove on public.submissions for delete
  using (user_id = auth.uid() or public.is_teacher_of(class_id));

create policy reactions_read on public.reactions for select
  using (exists (select 1 from public.submissions s where s.id = submission_id));
create policy reactions_create on public.reactions for insert
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.submissions s
                where s.id = submission_id
                  and (public.is_teacher_of(s.class_id)
                       or (public.is_member_of(s.class_id) and public.wall_unlocked(s.topic_id))))
  );
create policy reactions_remove on public.reactions for delete using (user_id = auth.uid());

create policy reviews_teacher on public.reviews for all
  using (exists (select 1 from public.submissions s
                 where s.id = submission_id and public.is_teacher_of(s.class_id)))
  with check (exists (select 1 from public.submissions s
                      where s.id = submission_id and public.is_teacher_of(s.class_id)));

-- Students record their own watching; only the class teacher can read it.
create policy views_create on public.views for insert
  with check (viewer_id = auth.uid()
              and exists (select 1 from public.submissions s where s.id = submission_id));
create policy views_update on public.views for update
  using (viewer_id = auth.uid()) with check (viewer_id = auth.uid());
create policy views_read on public.views for select
  using (viewer_id = auth.uid() or public.is_teacher_of(class_id));
create policy views_remove on public.views for delete using (public.is_teacher_of(class_id));

-- ---------- Video file storage (last-resort uploads) ----------
-- Files live at videos/<class id>/<student id>/<random>.mp4 and are private.
-- 25 MB per file keeps the free 1 GB of storage from filling up fast.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('videos', 'videos', false, 26214400, array['video/mp4', 'video/quicktime', 'video/webm'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "vidflip videos upload" on storage.objects;
drop policy if exists "vidflip videos read" on storage.objects;
drop policy if exists "vidflip videos delete" on storage.objects;

create policy "vidflip videos upload" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'videos'
    and (storage.foldername(name))[2] = auth.uid()::text
    and public.folder_member((storage.foldername(name))[1])
  );

-- You can read a file if it's yours, or if the submissions rules let you see the post.
create policy "vidflip videos read" on storage.objects for select to authenticated
  using (
    bucket_id = 'videos'
    and (
      owner_id = auth.uid()::text
      or exists (select 1 from public.submissions s where s.storage_path = objects.name)
    )
  );

create policy "vidflip videos delete" on storage.objects for delete to authenticated
  using (
    bucket_id = 'videos'
    and (owner_id = auth.uid()::text or public.folder_teacher((storage.foldername(name))[1]))
  );
