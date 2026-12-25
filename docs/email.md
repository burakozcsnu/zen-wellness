# Email

Login emails are sent by Supabase Auth through Resend (custom SMTP, set in the Supabase dashboard: Authentication > Emails > SMTP Settings).
Keep click tracking off for the domain in Resend: rewritten links break the login links.

## Templates

The source is `supabase/templates/`. The first line of each file names the Supabase template and its subject.
Changing a file here does **not** change the live email: copy it into the dashboard afterwards.

| File | Supabase template | Sent when |
|---|---|---|
| `confirmation.html` | Confirm sign up | A client signs up |
| `recovery.html` | Reset password | "Şifremi Unuttum" |
| `password-changed.html` | Password changed (security notification) | A password was changed |

Invite, magic link and change-email templates are not used by the app and keep Supabase's default text.

Do not put health data in any email (KVKK).
