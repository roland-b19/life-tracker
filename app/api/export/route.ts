import { NextResponse } from "next/server";
import { requireUser, UnauthorizedError } from "@/server/auth";
import { exportFile, isExportFile } from "@/lib/export";
import { toISODate } from "@/lib/format-date";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

/** `GET /api/export?file=all|meals|weight|metrics|gym|tasks|shopping|wishlist`: the signed-in user's data as a download (D-087). */
export async function GET(request: Request) {
  let userId: string;
  try {
    userId = await requireUser();
  } catch (error) {
    if (error instanceof UnauthorizedError) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers: noStore });
    throw error;
  }

  const file = new URL(request.url).searchParams.get("file");
  if (!isExportFile(file)) return NextResponse.json({ error: "Unknown file." }, { status: 400, headers: noStore });

  const { body, ext, type } = await exportFile(userId, file);
  return new Response(body, {
    headers: {
      ...noStore,
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="life-tracker-${file}-${toISODate()}.${ext}"`,
    },
  });
}
