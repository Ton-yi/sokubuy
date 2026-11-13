-- Access legacy source image URLs through the same booth/day-scoped projections.
begin;

revoke select (item_image_url) on public.source_requests from authenticated;

commit;
