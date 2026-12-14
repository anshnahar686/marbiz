import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { isMissingRelationError } from '@/lib/ai/config';
import type { AiReplyLog } from '@/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = createAdminClient();
    // `select('*')` keeps this working both before and after migration 028
    // (which adds `action` / `metadata`).
    const { data, error } = await admin
      .from('ai_reply_logs')
      .select('*')
      .eq('user_id', session.user.id)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      if (isMissingRelationError(error)) return NextResponse.json({ logs: [] });
      throw error;
    }

    return NextResponse.json({ logs: (data ?? []) as AiReplyLog[] });
  } catch (error) {
    console.error('[ai/logs]', error);
    return NextResponse.json(
      { error: 'Failed to load AI activity' },
      { status: 500 },
    );
  }
}
