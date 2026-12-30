// lib/api-keys/db.ts
// 서버 라우트 전용 Supabase service_role 클라이언트 (env 는 런타임에 읽는다)
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

function readEnv(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

export function hasServiceEnv(): boolean {
  return !!(readEnv('NEXT_PUBLIC_SUPABASE_URL') && (readEnv('SUPABASE_SERVICE_ROLE_KEY') || readEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY')));
}

export function getServiceClient(): SupabaseClient {
  const url = readEnv('NEXT_PUBLIC_SUPABASE_URL');
  const key = readEnv('SUPABASE_SERVICE_ROLE_KEY') || readEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  if (!url || !key) throw new Error('supabase_env_missing');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
