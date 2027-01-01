# Email

Login emails are sent by Supabase Auth through Resend (custom SMTP, set in the Supabase dashboard: Authentication > Emails > SMTP Settings).
Keep click tracking off for the domain in Resend: rewritten links break the login links.

## Templates

The source is `supabase/templates/`. The first line of each file names the Supabase template and its subject.
Changing a file here does **not** change the live email. Upload it with the Supabase CLI from a temporary folder, not from the repository:

1. Create `supabase/config.toml` there with `project_id` and only the templates to change (`[auth.email.template.recovery]` with `subject` and `content_path = "./supabase/templates/recovery.html"`; the security email is `[auth.email.notification.password_changed]`). Copy the template files next to it.
2. Preview: run `npx supabase@2.122.1 config push --project-ref mdcvljbbnoxqsfwcjvqz --workdir <folder>` and answer `n`. Only the templates may be listed.
3. Run it again and answer `y`. Settings that are not in the file (such as SMTP) stay as they are.

| File | Supabase template | Sent when |
|---|---|---|
| `invite.html` | Invite user | The trainer approves a membership application |
| `confirmation.html` | Confirm sign up | Not sent while public sign-up is closed |
| `recovery.html` | Reset password | "Şifremi Unuttum" |
| `password-changed.html` | Password changed (security notification) | A password was changed |

The buttons open `https://www.zensinop.live/uygulama.html#davet=…` or `#sifre=…` (`{{ .TokenHash }}`), which forwards to the app; the app exchanges the token. The link matches the sender's domain, and mail scanners that open links cannot use the token up, because the part after `#` is never sent. Release order: app, then website, then templates.

Magic link and change-email templates are not used by the app and keep Supabase's default text.

## Receiving

The domain's MX record points to Resend. The `inbound-mail` Edge Function forwards every received mail to the owner's inbox; answering it writes to the original sender.

Setup, once:
1. Resend > API Keys: create a key with **Full access** (a sending key cannot read received mail).
2. Resend > Webhooks: add `https://mdcvljbbnoxqsfwcjvqz.supabase.co/functions/v1/inbound-mail` with the event `email.received`, and copy its signing secret.
3. Supabase > Edge Functions > Secrets: `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `FORWARD_TO` (the inbox), `FORWARD_FROM` (a sender on the domain).
4. `npx supabase@2.122.1 functions deploy inbound-mail --project-ref mdcvljbbnoxqsfwcjvqz --use-api --no-verify-jwt`

To stop forwarding, disable the webhook in Resend.

Do not put health data in any email (KVKK).

## Members-only sign-up

Public sign-up is off in Supabase Auth (Authentication > Sign In / Providers > Allow new users to sign up). Never turn it on: that alone would let strangers in.

1. A visitor applies in the app (`?basvuru`) with name, e-mail and phone. The `membership` function saves it in `uyelik_basvurulari` and tells the trainer by mail (`FORWARD_TO`) and push (`admin_push_subscriptions`).
2. The trainer approves or rejects on the Üyeler screen. Approval makes Supabase send `invite.html`; "Daveti yeniden gönder" sends it again.
   If the mail lands in junk, "Davet bağlantısını kopyala" gives a link to send by hand (WhatsApp). It replaces the link in the mail and works once.
   If the applicant already has a login, the trainer is asked first: a current member gets a password mail (nothing is deleted); a login left over from a deleted membership is replaced only after a yes. Deleting a client also deletes the login and the approved application.
3. The link opens `?davet=1`, where the member chooses a password, logs in and gets the questionnaire. Links last as long as the "Email OTP expiration" setting: keep it at 24 hours, the mail says so.

Deploy: `npx supabase@2.122.1 functions deploy membership --project-ref mdcvljbbnoxqsfwcjvqz --use-api --no-verify-jwt`. It uses the secrets `RESEND_API_KEY`, `FORWARD_FROM`, `FORWARD_TO` and the `VAPID_*` keys.

## Weekly summary

`weekly-summary` mails every client who finished the questionnaire: training days compared with the week before and over four weeks, sets logged, planned sessions and the client's answers, sessions of this week, and a general nutrition reminder. No weight, measurement, nutrition plan or health data. It is a plain letter whose links stay on www.zensinop.live (`website/uygulama.html` forwards to the app; publish it with the website first): banners, big buttons and links to other domains push mail to Promotions or junk. It needs the table `weekly_email_optouts`, the page `website/abonelik.html` online, and the `RESEND_API_KEY` and `FORWARD_FROM` secrets described in the receiving setup (branch `feature/inbound-mail`).

1. Set the secret `UNSUBSCRIBE_SECRET` (long and random; changing it breaks the links in old mails).
2. `npx supabase@2.122.1 functions deploy weekly-summary --project-ref mdcvljbbnoxqsfwcjvqz --use-api --no-verify-jwt`
3. Send yourself an example first: POST `…/functions/v1/weekly-summary?test=1` with the cron secret as Bearer value. One mail with the subject `[TEST] …` goes to `FORWARD_TO`; no client is mailed.
4. Schedule it with pg_cron for Monday 05:00 UTC (08:00 in Türkiye), as a POST with the same Bearer value as `send-schedule-reminders`.

Each mailed client also gets a notification in the app (and as a push) that the mail is there, through `schedule_notifications`.

To stop it, unschedule the job (`weekly-summary`).

## Holiday greetings

The same function called with `?greetings` sends a greeting on 31 December, 23 April, 19 May, 30 August, 29 October and the first day of the Ramazan and Kurban holidays; on any other day it does nothing. Everyone with a login gets a notification (and push); the mail skips those who unsubscribed, and unsubscribing stops the weekly summary too. Texts and dates are in `HOLIDAYS` in `supabase/functions/weekly-summary/index.ts`.

- Schedule: pg_cron job `holiday-greetings`, every day at 07:00 UTC (10:00 in Türkiye), a POST like `weekly-summary` to `…/functions/v1/weekly-summary?greetings`. To stop it, unschedule that job.
- See one first: `?greetings=2027-03-09&test=1` mails one `[TEST]` example to `FORWARD_TO`; no client is reached. Without `test=1` a date sends the real greeting.
- **The two religious holidays are listed up to 2032** (their dates move every year). Add later years from Diyanet's calendar, `vakithesaplama.diyanet.gov.tr`.
