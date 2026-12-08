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

-- ============================================================
-- VidFlip: short comments with a server-side word filter.
-- Safe to run more than once. Also included at the end of schema.sql.
--
-- How moderation works (all inside the database, so it can't be skipped):
--   * Comments are 1 to 140 characters, one every 8 seconds per student.
--   * Every new comment is checked against public.blocked_terms after
--     lowercasing, undoing look-alike characters (sh1t, @ss, $) and joining
--     spaced-out letters (s h i t). Repeated letters (fuuuuck) still match.
--   * A comment that matches is saved as 'blocked' (only the teacher sees it),
--     and the student is flagged: comment_holds.held = true.
--   * While a student is flagged, everything they write is saved as 'held' and
--     stays invisible to classmates until the teacher approves it or clears
--     the student (clear_comment_hold releases their held comments).
--   * Links, emails and @handles are refused outright (no flag).
-- ============================================================

create table if not exists public.comments (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions on delete cascade,
  class_id      uuid not null references public.classes on delete cascade,
  user_id       uuid not null default auth.uid() references auth.users on delete cascade,
  name          text not null default '',
  body          text not null check (char_length(btrim(body)) between 1 and 140),
  status        text not null default 'visible' check (status in ('visible','held','blocked','hidden')),
  matched       text,
  created_at    timestamptz not null default now()
);
create index if not exists comments_sub_idx on public.comments (submission_id, created_at);
create index if not exists comments_class_idx on public.comments (class_id, created_at);

create table if not exists public.comment_holds (
  class_id    uuid not null references public.classes on delete cascade,
  user_id     uuid not null references auth.users on delete cascade,
  held        boolean not null default true,
  strikes     int not null default 0,
  last_try    text,
  updated_at  timestamptz not null default now(),
  primary key (class_id, user_id)
);

create table if not exists public.blocked_terms (
  term text primary key,
  mode text not null default 'word' check (mode in ('word','any'))  -- word: whole word/phrase; any: anywhere, even glued to other words
);

-- 'any' = distinctive enough to catch even when glued to other letters.
insert into public.blocked_terms (term, mode) values
 ('fuck','any'),('fuk','word'),('fck','word'),('fk','word'),('fking','word'),('fkn','word'),('mf','word'),('motherfucker','any'),
 ('shit','word'),('shits','word'),('shitty','word'),('bullshit','any'),('sht','word'),('bs','word'),
 ('bitch','any'),('btch','word'),('biatch','any'),('bastard','word'),('damn','word'),('dammit','word'),('goddamn','any'),('hell','word'),
 ('ass','word'),('asses','word'),('asshole','any'),('dumbass','any'),('jackass','any'),('badass','word'),('arse','word'),
 ('dick','word'),('dicks','word'),('dickhead','any'),('cock','word'),('pussy','word'),('cunt','any'),('piss','word'),('pissed','word'),
 ('crap','word'),('crappy','word'),('wtf','word'),('stfu','word'),('gtfo','word'),('omfg','word'),('lmfao','word'),
 ('slut','word'),('sluts','word'),('whore','any'),('hoe','word'),('hoes','word'),('thot','word'),('porn','any'),('sex','word'),('sexy','word'),
 ('nude','word'),('nudes','word'),('naked','word'),('boobs','word'),('boob','word'),('tits','word'),('titties','word'),('penis','word'),
 ('vagina','word'),('dildo','any'),('horny','word'),('rape','word'),('raped','word'),('molest','any'),('pedo','word'),('cum','word'),
 ('nigger','any'),('nigga','any'),('niga','word'),('faggot','any'),('fag','word'),('fags','word'),('retard','any'),('retarded','any'),
 ('tranny','word'),('dyke','word'),('chink','word'),('spic','word'),('kike','word'),('wetback','any'),('beaner','word'),('gook','word'),
 ('coon','word'),('towelhead','any'),('raghead','any'),('negro','word'),('homo','word'),('lesbo','word'),('spaz','word'),('cripple','word'),
 ('kill yourself','word'),('kill urself','word'),('kill your self','word'),('kys','word'),('go die','word'),('hope you die','word'),
 ('hope u die','word'),('kill you','word'),('kill u','word'),('gonna kill','word'),('shoot you','word'),('neck yourself','word'),
 ('you suck','word'),('u suck','word'),('it sucks','word'),('this sucks','word'),('sucks','word'),('suck','word'),
 ('stupid','word'),('idiot','word'),('idiots','word'),('dumb','word'),('moron','word'),('loser','word'),('losers','word'),
 ('ugly','word'),('fatty','word'),('fatso','word'),('fat ugly','word'),('pathetic','word'),('worthless','word'),('freak','word'),
 ('i hate you','word'),('i hate u','word'),('hate this','word'),('hate it','word'),('hate you','word'),('hate u','word'),
 ('trash','word'),('garbage','word'),('worst','word'),('boring','word'),('cringe','word'),('cringy','word'),('lame','word'),
 ('terrible','word'),('awful','word'),('horrible','word'),('shut up','word'),('nobody likes you','word'),
 ('no one likes you','word'),('nobody cares','word'),('who cares','word'),('thats gay','word'),('so gay','word'),('ur gay','word'),
 ('your gay','word'),('youre gay','word'),('weed','word'),('vape','word'),('vaping','word'),('cocaine','any'),('meth','word'),
 ('nazi','word'),('hitler','word'),('kkk','word'),('suicide','word')
on conflict (term) do nothing;

-- Lowercase, undo look-alikes, keep letters only, join spaced-out single letters.
create or replace function public.vf_norm(t text) returns text
language sql immutable as $$
  select btrim(regexp_replace(regexp_replace(
           regexp_replace(translate(lower(coalesce(t, '')), '0134578@$!|+', 'oieastbasiit'), '[^a-z]+', ' ', 'g'),
         '(\m[a-z]) (?=[a-z]\M)', '\1', 'g'), '\s+', ' ', 'g'));
$$;

-- Returns the first blocked term found in the text, or null.
create or replace function public.vf_bad(t text) returns text
language sql stable security definer set search_path = public as $$
  with n as (select ' ' || public.vf_norm(t) || ' ' as sp, replace(public.vf_norm(t), ' ', '') as sq)
  select b.term from public.blocked_terms b, n
  where (b.mode = 'word' and n.sp ~ ('[^a-z]' || regexp_replace(regexp_replace(public.vf_norm(b.term), '([a-z])', '\1+', 'g'), ' ', '[^a-z]+', 'g') || '[^a-z]'))
     or (b.mode = 'any'  and n.sq ~ regexp_replace(replace(public.vf_norm(b.term), ' ', ''), '([a-z])', '\1+', 'g'))
  limit 1;
$$;

create or replace function public.comments_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare s record; teacher boolean; bad text;
begin
  select * into s from submissions where id = new.submission_id;
  if not found then raise exception 'That video is gone.'; end if;
  new.user_id := auth.uid();
  new.class_id := s.class_id;
  new.body := btrim(regexp_replace(new.body, '\s+', ' ', 'g'));
  new.created_at := now();
  new.matched := null;
  if char_length(new.body) > 140 then raise exception 'Comments can be up to 140 characters.'; end if;
  teacher := is_teacher_of(s.class_id);
  if teacher then
    new.name := 'Teacher'; new.status := 'visible'; return new;
  end if;
  select m.name into new.name from members m where m.class_id = s.class_id and m.user_id = auth.uid();
  if exists (select 1 from comments c where c.user_id = auth.uid() and c.created_at > now() - interval '8 seconds') then
    raise exception 'Slow down a little before your next comment.';
  end if;
  if new.body ~* '(https?://|www\.|\m[a-z0-9-]+\.(com|net|org|io|gg|ly|me|co|tv|link)\M|@[a-z0-9_]{2,}|\d{3}\D?\d{3}\D?\d{4})' then
    raise exception 'Links, emails, handles and phone numbers are not allowed in comments.';
  end if;
  bad := vf_bad(new.body);
  if bad is not null then
    new.status := 'blocked'; new.matched := bad;
    insert into comment_holds (class_id, user_id, held, strikes, last_try, updated_at)
    values (s.class_id, auth.uid(), true, 1, new.body, now())
    on conflict (class_id, user_id) do update
      set held = true, strikes = comment_holds.strikes + 1, last_try = excluded.last_try, updated_at = now();
  elsif exists (select 1 from comment_holds h where h.class_id = s.class_id and h.user_id = auth.uid() and h.held) then
    new.status := 'held';
  else
    new.status := 'visible';
  end if;
  return new;
end $$;
drop trigger if exists comments_before_insert on public.comments;
create trigger comments_before_insert before insert on public.comments
  for each row execute function public.comments_before_insert();

-- Teachers may only change a comment's status, never its words or author.
create or replace function public.comments_before_update() returns trigger
language plpgsql as $$
begin
  if new.body <> old.body or new.user_id <> old.user_id or new.submission_id <> old.submission_id
     or new.class_id <> old.class_id or new.name <> old.name then
    raise exception 'Only the status of a comment can change.';
  end if;
  return new;
end $$;
drop trigger if exists comments_before_update on public.comments;
create trigger comments_before_update before update on public.comments
  for each row execute function public.comments_before_update();

-- Teacher: flag or clear a student. Clearing releases their held (not blocked) comments.
create or replace function public.set_comment_hold(cid uuid, uid uuid, hold boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_teacher_of(cid) then raise exception 'Only the class teacher can do that.'; end if;
  insert into comment_holds (class_id, user_id, held, updated_at) values (cid, uid, hold, now())
  on conflict (class_id, user_id) do update set held = hold, updated_at = now();
  if not hold then
    update comments set status = 'visible' where class_id = cid and user_id = uid and status = 'held';
  end if;
end $$;
grant execute on function public.set_comment_hold(uuid, uuid, boolean) to authenticated;

alter table public.comments      enable row level security;
alter table public.comment_holds enable row level security;
alter table public.blocked_terms enable row level security;

drop policy if exists comments_read on public.comments;
drop policy if exists comments_create on public.comments;
drop policy if exists comments_moderate on public.comments;
drop policy if exists comments_remove on public.comments;
drop policy if exists holds_read on public.comment_holds;
drop policy if exists terms_teacher on public.blocked_terms;

create policy comments_read on public.comments for select
  using (user_id = auth.uid() or public.is_teacher_of(class_id)
         or (status = 'visible' and exists (select 1 from public.submissions s where s.id = submission_id)));
create policy comments_create on public.comments for insert
  with check (exists (select 1 from public.submissions s
                      where s.id = submission_id
                        and (public.is_teacher_of(s.class_id)
                             or (s.on_wall and public.is_member_of(s.class_id) and public.wall_unlocked(s.topic_id)))));
create policy comments_moderate on public.comments for update
  using (public.is_teacher_of(class_id)) with check (public.is_teacher_of(class_id));
create policy comments_remove on public.comments for delete
  using (user_id = auth.uid() or public.is_teacher_of(class_id));
create policy holds_read on public.comment_holds for select
  using (user_id = auth.uid() or public.is_teacher_of(class_id));
-- Teachers can read the word list; only the SQL editor can change it.
create policy terms_teacher on public.blocked_terms for select using (public.is_teacher());

-- ============================================================
-- VidFlip: students sign back in with class code + name + a PIN.
-- Safe to run more than once. Also included at the end of schema.sql.
--
-- Students have no email or password. Each browser gets its own anonymous
-- account. To get back to "themselves" on a new device (or after clearing
-- the browser), a student enters the class code, their name and the 4-digit
-- PIN they chose when they joined. reclaim_student() then moves everything
-- that belonged to the old account (classes, videos, stickers, comments,
-- watch history) onto the new one.
--   * PINs are stored hashed (bcrypt), never readable by anyone.
--   * 5 wrong PINs lock that student for 15 minutes.
--   * The teacher can reset a student's PIN and read the new one out.
-- ============================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.student_pins (
  user_id      uuid primary key references auth.users on delete cascade,
  pin_hash     text not null,
  fails        int not null default 0,
  locked_until timestamptz,
  updated_at   timestamptz not null default now()
);
alter table public.student_pins enable row level security;
-- No policies: nobody reads this table directly. Only the functions below touch it.

create or replace function public.has_pin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from student_pins where user_id = auth.uid());
$$;

create or replace function public.set_my_pin(p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then raise exception 'Your PIN must be 4 digits.'; end if;
  insert into student_pins (user_id, pin_hash) values (auth.uid(), crypt(p_pin, gen_salt('bf')))
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, fails = 0, locked_until = null, updated_at = now();
end $$;

create or replace function public.reclaim_student(p_code text, p_name text, p_pin text) returns json
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record; m record; p record; old uuid; me uuid := auth.uid(); tried int := 0;
begin
  if me is null then raise exception 'Sign in first'; end if;
  select * into c from classes where lower(code) = lower(btrim(coalesce(p_code, '')));
  if not found then raise exception 'No class has that code'; end if;
  for m in select * from members
           where class_id = c.id and lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'))
  loop
    select * into p from student_pins where user_id = m.user_id;
    if not found then continue; end if;
    tried := tried + 1;
    if p.locked_until is not null and p.locked_until > now() then
      return json_build_object('error', 'Too many wrong PINs. Wait 15 minutes or ask your teacher to reset your PIN.');
    end if;
    if p.pin_hash = crypt(coalesce(p_pin, ''), p.pin_hash) then old := m.user_id; exit; end if;
    update student_pins set fails = fails + 1,
      locked_until = case when fails + 1 >= 5 then now() + interval '15 minutes' else null end
      where user_id = m.user_id;
  end loop;
  if old is null then
    if tried = 0 then raise exception 'No PIN is set for that name in this class. Check the spelling, or ask your teacher to set one.'; end if;
    -- Returned (not raised) so the failed-try count above is saved.
    return json_build_object('error', 'That PIN does not match. Check it and try again.');
  end if;
  update student_pins set fails = 0, locked_until = null where user_id = old;
  if old = me then return json_build_object('id', c.id, 'name', c.name, 'moved', false); end if;

  -- Clear anything the new browser made that would collide, then move it all over.
  delete from members mm where mm.user_id = me and mm.class_id in (select class_id from members where user_id = old);
  delete from reactions r where r.user_id = me and exists (select 1 from reactions o where o.user_id = old and o.submission_id = r.submission_id and o.emoji = r.emoji);
  delete from comment_holds h where h.user_id = me and exists (select 1 from comment_holds o where o.user_id = old and o.class_id = h.class_id);
  delete from student_pins where user_id = me;
  alter table submissions disable trigger submissions_before_update;
  update submissions set user_id = me where user_id = old;
  alter table submissions enable trigger submissions_before_update;
  alter table comments disable trigger comments_before_update;
  update comments set user_id = me where user_id = old;
  alter table comments enable trigger comments_before_update;
  alter table views disable trigger views_before_write;
  update views set viewer_id = me where viewer_id = old;
  alter table views enable trigger views_before_write;
  update members set user_id = me where user_id = old;
  update reactions set user_id = me where user_id = old;
  update comment_holds set user_id = me where user_id = old;
  update student_pins set user_id = me where user_id = old;
  begin
    update storage.objects set owner_id = me::text, owner = me where owner_id = old::text and bucket_id = 'videos';
  exception when others then null;  -- file ownership is a nice-to-have; posts stay readable either way
  end;
  return json_build_object('id', c.id, 'name', c.name, 'moved', true);
end $$;

-- Teacher: give a student a fresh random PIN and show it once.
create or replace function public.reset_student_pin(cid uuid, uid uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare pin text := lpad((floor(random() * 10000))::int::text, 4, '0');
begin
  if not is_teacher_of(cid) then raise exception 'Only the class teacher can do that.'; end if;
  if not exists (select 1 from members where class_id = cid and user_id = uid) then raise exception 'That student is not in this class.'; end if;
  insert into student_pins (user_id, pin_hash) values (uid, crypt(pin, gen_salt('bf')))
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, fails = 0, locked_until = null, updated_at = now();
  return pin;
end $$;

-- Teacher: which students in my class have a PIN set (yes/no only).
create or replace function public.pin_status(cid uuid) returns table (user_id uuid, has_pin boolean)
language sql stable security definer set search_path = public as $$
  select m.user_id, exists (select 1 from student_pins p where p.user_id = m.user_id)
  from members m where m.class_id = cid and is_teacher_of(cid);
$$;

grant execute on function public.has_pin() to authenticated;
grant execute on function public.set_my_pin(text) to authenticated;
grant execute on function public.reclaim_student(text, text, text) to authenticated;
grant execute on function public.reset_student_pin(uuid, uuid) to authenticated;
grant execute on function public.pin_status(uuid) to authenticated;
