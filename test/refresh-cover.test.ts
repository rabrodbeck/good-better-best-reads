import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "@/app/api/books/refresh-cover/route";

const mockGetUser = vi.fn();
const mockFrom = vi.fn();
const mockResolveBookCover = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    from: mockFrom,
  })),
}));

vi.mock("@/services/books/cover-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/books/cover-service")>();
  return {
    ...actual,
    resolveBookCover: vi.fn((params) => mockResolveBookCover(params)),
  };
});

describe("POST /api/books/refresh-cover (Issue #78)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeRequest(body: Record<string, unknown>, ip = "10.0.0.1") {
    return new Request("http://localhost:3000/api/books/refresh-cover", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify(body),
    });
  }

  it("returns 401 Unauthorized when user is not signed in", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: new Error("Not signed in") });

    const res = await POST(makeRequest({ book_id: "book-1" }, "10.0.0.10"));
    const json = await res.json();

    expect(res.status).toBe(401);
    expect(json.error).toContain("Unauthorized");
  });

  it("returns 400 Bad Request when book_id is missing", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

    const res = await POST(makeRequest({}, "10.0.0.11"));
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toContain("book_id");
  });

  it("returns 404 Not Found when book is not in the user's library", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

    mockFrom.mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
          }),
        }),
      }),
    });

    const res = await POST(makeRequest({ book_id: "missing-book" }, "10.0.0.12"));
    const json = await res.json();

    expect(res.status).toBe(404);
    expect(json.error).toContain("not found");
    expect(mockResolveBookCover).not.toHaveBeenCalled();
  });

  it("resolves and persists a new verified cover_url to public.books", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

    const mockBookUpdateEq = vi.fn().mockResolvedValue({ error: null });
    const mockBookUpdate = vi.fn().mockReturnValue({ eq: mockBookUpdateEq });

    mockFrom.mockImplementation((table: string) => {
      if (table === "user_books") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: "ub-1",
                    book_id: "book-979",
                    books: {
                      id: "book-979",
                      title: "The Perfect Marriage",
                      author: "Jeneva Rose",
                      isbn: "9798874866358",
                      isbn13: "9798874866358",
                      cover_url: null,
                    },
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "books") {
        return {
          update: mockBookUpdate,
        };
      }
      return {};
    });

    mockResolveBookCover.mockResolvedValueOnce({
      coverUrl: "https://covers.openlibrary.org/b/id/10833503-L.jpg",
      source: "open_library",
    });

    const res = await POST(makeRequest({ book_id: "book-979" }, "10.0.0.13"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.updated).toBe(true);
    expect(json.cover_url).toBe("https://covers.openlibrary.org/b/id/10833503-L.jpg");
    expect(json.source).toBe("open_library");
    expect(mockBookUpdate).toHaveBeenCalledWith({
      cover_url: "https://covers.openlibrary.org/b/id/10833503-L.jpg",
    });
    expect(mockBookUpdateEq).toHaveBeenCalledWith("id", "book-979");
  });

  it("skips database write when resolved cover matches current cover_url", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

    const existingUrl = "https://covers.openlibrary.org/b/id/10833503-L.jpg";
    const mockBookUpdate = vi.fn();

    mockFrom.mockImplementation((table: string) => {
      if (table === "user_books") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: "ub-1",
                    book_id: "book-979",
                    books: {
                      id: "book-979",
                      title: "The Perfect Marriage",
                      author: "Jeneva Rose",
                      isbn: "9798874866358",
                      isbn13: "9798874866358",
                      cover_url: existingUrl,
                    },
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "books") {
        return { update: mockBookUpdate };
      }
      return {};
    });

    mockResolveBookCover.mockResolvedValueOnce({
      coverUrl: existingUrl,
      source: "open_library",
    });

    const res = await POST(makeRequest({ book_id: "book-979" }, "10.0.0.14"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.updated).toBe(false);
    expect(json.cover_url).toBe(existingUrl);
    expect(mockBookUpdate).not.toHaveBeenCalled();
  });

  it("preserves existing cover_url and never overwrites with null when no cover is found", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

    const existingUrl = "https://covers.openlibrary.org/b/id/999999-L.jpg";
    const mockBookUpdate = vi.fn();

    mockFrom.mockImplementation((table: string) => {
      if (table === "user_books") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: "ub-2",
                    book_id: "book-2",
                    books: {
                      id: "book-2",
                      title: "Obscure Book",
                      author: "Unknown Author",
                      isbn: null,
                      isbn13: null,
                      cover_url: existingUrl,
                    },
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "books") {
        return { update: mockBookUpdate };
      }
      return {};
    });

    mockResolveBookCover.mockResolvedValueOnce({
      coverUrl: null,
      source: null,
    });

    const res = await POST(makeRequest({ book_id: "book-2" }, "10.0.0.15"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(false);
    expect(json.updated).toBe(false);
    expect(json.cover_url).toBe(existingUrl);
    expect(mockBookUpdate).not.toHaveBeenCalled();
  });
});
