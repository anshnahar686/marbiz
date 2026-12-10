import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import {
  isMissingRelationError,
  loadPublicAiSettings,
  saveAiSettings,
} from '@/lib/ai/config';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const settings = await loadPublicAiSettings(session.user.id);
    return NextResponse.json({ settings });
  } catch (error) {
    console.error('[ai/config GET]', error);
    return NextResponse.json(
      { error: 'Failed to load AI settings' },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const settings = await saveAiSettings(session.user.id, body);
    return NextResponse.json({ settings });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to save AI settings';
    const status = isMissingRelationError(error) ? 503 : 400;
    console.error('[ai/config POST]', message);
    return NextResponse.json({ error: message }, { status });
  }
}
