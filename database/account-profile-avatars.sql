-- Personal profile images are private, immutable uploads in the account's folder.
begin;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('stallrun-account-avatars','stallrun-account-avatars',false,5242880,array['image/jpeg','image/png','image/webp']);

create policy account_avatar_insert on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-account-avatars'
    and owner_id=(select auth.uid())::text
    and (select auth.jwt())->>'is_anonymous'='false'
    and split_part(name,'/',1)=(select auth.uid())::text
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$');

create policy account_avatar_select on storage.objects for select to authenticated
  using (bucket_id='stallrun-account-avatars' and owner_id=(select auth.uid())::text
    and (select auth.jwt())->>'is_anonymous'='false'
    and split_part(name,'/',1)=(select auth.uid())::text);

-- The app does not replace an object in place. Older avatars remain valid until
-- an explicit owner cleanup so uncertain profile updates never break the old image.
create policy account_avatar_delete on storage.objects for delete to authenticated
  using (bucket_id='stallrun-account-avatars' and owner_id=(select auth.uid())::text
    and (select auth.jwt())->>'is_anonymous'='false'
    and split_part(name,'/',1)=(select auth.uid())::text);

commit;
