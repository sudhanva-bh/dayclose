-- Run after deploying the mobile-push Edge Function and configuring its secrets.
-- In Supabase Vault, store the project URL as dayclose_mobile_push_url and
-- the same random secret as MOBILE_PUSH_TRIGGER_SECRET as dayclose_mobile_push_secret.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('dayclose-mobile-push', '* * * * *', $job$
  select net.http_post(
    url := project.decrypted_secret || '/functions/v1/mobile-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-dayclose-push-secret', secret.decrypted_secret
    ),
    body := '{}'::jsonb
  )
  from vault.decrypted_secrets project
  cross join vault.decrypted_secrets secret
  where project.name = 'dayclose_mobile_push_url'
    and secret.name = 'dayclose_mobile_push_secret';
$job$);
