// lf-auth-reset-v3
// Client used ONLY to send password-reset mails.
// The main client uses PKCE: its code verifier is saved only in the browser
// that pressed the button, so the mail link fails when opened in a mail app,
// on a phone or on another PC. The implicit flow needs no verifier, so the
// link (/auth/reset#access_token=...&type=recovery) works on any device.
import { createClient } from '@supabase/supabase-js';

export const supabaseReset = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL as string,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
  {
    auth: {
      flowType: 'implicit',
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'lf-reset-mailer',
    },
  }
);