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
