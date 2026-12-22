import { NextResponse } from "next/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { resolveBookCover, isBadCoverUrl } from "@/services/books/cover-service";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    // 1. Authenticate user session
    const serverClient = await createServerClient();
    const {
      data: { user },
      error: authError,
    } = await serverClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "Unauthorized. Please sign in to refresh book cover art." },
        { status: 401 }
      );
    }

    // 2. Rate-limit protection (max 15 cover refreshes per minute per user)
    const clientIp = getClientIp(req);
    const rateLimitKey = `refresh-cover:${user.id}:${clientIp}`;
    const rateLimit = checkRateLimit(rateLimitKey, {
      maxRequests: 15,
      windowMs: 60 * 1000,
    });

    if (!rateLimit.success) {
      return NextResponse.json(
        {
          error: "Too many cover refresh requests. Please wait a moment before trying again.",
          retryAfter: rateLimit.reset,
        },
        { status: 429 }
      );
    }

    // 3. Validate request payload
    const body = await req.json().catch(() => ({}));
    const bookId = typeof body?.book_id === "string" ? body.book_id.trim() : "";

    if (!bookId) {
      return NextResponse.json(
        { error: "book_id is required" },
        { status: 400 }
      );
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const supabaseKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    const adminSupabase = createAdminClient(supabaseUrl, supabaseKey);

    // 4. Verify book exists in the authenticated user's library
    const { data: userBook, error: lookupError } = await adminSupabase
      .from("user_books")
      .select(`
        id,
        book_id,
        books (
          id,
          title,
          author,
          isbn,
          isbn13,
          cover_url
        )
      `)
      .eq("user_id", user.id)
      .eq("book_id", bookId)
      .maybeSingle();

    if (lookupError) {
      console.error("Error verifying user book for cover refresh:", lookupError);
      return NextResponse.json(
        { error: "Failed to verify book in your library." },
        { status: 500 }
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const book: any = userBook?.books;
    if (!userBook || !book) {
      return NextResponse.json(
        { error: "Book not found in your library." },
        { status: 404 }
      );
    }

    // 5. Query 3-tier cover resolution waterfall
    const { coverUrl, source } = await resolveBookCover({
      title: book.title || "",
      author: book.author || "",
      isbn: book.isbn || null,
      isbn13: book.isbn13 || null,
    });

    // Never overwrite an existing cover with null or junk
    if (!coverUrl || isBadCoverUrl(coverUrl)) {
      return NextResponse.json({
        success: false,
        updated: false,
        cover_url: book.cover_url || null,
        source: null,
        message: "No verified cover art found right now.",
      });
    }

    const changed = coverUrl !== book.cover_url;

    // 6. Persist verified cover_url to public.books when changed
    if (changed) {
      const { error: updateError } = await adminSupabase
        .from("books")
        .update({ cover_url: coverUrl })
        .eq("id", book.id);

      if (updateError) {
        console.error("Failed to persist refreshed cover_url:", updateError);
        return NextResponse.json(
          { error: "Found cover art, but failed to save it to the catalog." },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({
      success: true,
      updated: changed,
      cover_url: coverUrl,
      source,
      message: changed
        ? "Cover art updated!"
        : "Cover art is already up to date.",
    });
  } catch (err: any) {
    console.error("POST /api/books/refresh-cover error:", err);
    return NextResponse.json(
      { error: err?.message || "Failed to refresh cover art." },
      { status: 500 }
    );
  }
}
