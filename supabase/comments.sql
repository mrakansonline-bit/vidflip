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
