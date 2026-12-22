import { createClient, SupabaseClient } from '@supabase/supabase-js';

let cachedAdminClient: SupabaseClient | null = null;

/**
 * Khởi tạo và tái sử dụng Supabase client quyền service_role (chỉ dùng phía backend)
 * để ghi lịch sử, chốt điểm và truy vấn bảng xếp hạng bỏ qua RLS.
 */
export function getSupabaseAdmin(): SupabaseClient | null {
  if (cachedAdminClient) return cachedAdminClient;

  const url = process.env.SUPABASE_URL || '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!url || !serviceRoleKey) {
    const message = '[Supabase Admin] Thiếu SUPABASE_URL hoặc SUPABASE_SERVICE_ROLE_KEY trong biến môi trường backend.';
    if (process.env.NODE_ENV === 'production') {
      throw new Error(message);
    }
    console.warn(`[CẢNH BÁO] ${message}`);
    return null;
  }

  cachedAdminClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
  return cachedAdminClient;
}
