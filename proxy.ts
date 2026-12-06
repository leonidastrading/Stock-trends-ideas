import { NextResponse, type NextRequest } from "next/server";
import { isCardApiRequest } from "@/lib/scout/card-api-path";
import { isReadApiRequest } from "@/lib/scout/read-api";
import { authUser, basicHeader, makeSession, SESSION_COOKIE, SESSION_DAYS, sessionUser, viewerMay } from "@/lib/auth";

/**
 * Basic auth on everything except the cron endpoints (own secret), /api/health and the read-only card API (GET
 * /api/cards/<id>, own bearer token). After one successful sign-in the
 * browser gets a signed cookie, so new tabs and phone browsers do not ask again; with a valid cookie the request is
 * passed on with the login header added, so every route's own check keeps working. A second login (DASHBOARD_USER2 /
 * DASHBOARD_PASSWORD2) reads everything, chats with the scout and keeps its own Favorites; anything else it tries to change is refused here.
 */
export async function proxy(request: NextRequest) {
  // The read-only card API (GET /api/cards/<id>) takes only its own bearer token, never the site login.
  if (isCardApiRequest(request.nextUrl.pathname, request.method)) return NextResponse.next();
  // The read-only query API (POST /api/read) likewise: its own bearer token only.
  if (isReadApiRequest(request.nextUrl.pathname, request.method)) return NextResponse.next();
  const refused = () => NextResponse.json({ error: "This login can read every page, chat with the scout and keep its own Favorites; it cannot change anything else." }, { status: 403 });
  const signedIn = authUser(request.headers.get("authorization"));
  if (signedIn) {
    if (signedIn === 2 && !viewerMay(request.nextUrl.pathname, request.method)) return refused();
    const res = NextResponse.next();
    // A cookie for the login that just signed in (also when the browser still holds the other login's cookie).
    if ((await sessionUser(request.cookies.get(SESSION_COOKIE)?.value)) !== signedIn) {
      const value = await makeSession(process.env, Date.now(), signedIn);
      if (value) res.cookies.set(SESSION_COOKIE, value, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SESSION_DAYS * 86400 });
    }
    return res;
  }
  const remembered = await sessionUser(request.cookies.get(SESSION_COOKIE)?.value);
  if (remembered) {
    if (remembered === 2 && !viewerMay(request.nextUrl.pathname, request.method)) return refused();
    const header = basicHeader(process.env, remembered);
    if (header) {
      const headers = new Headers(request.headers);
      headers.set("authorization", header);
      return NextResponse.next({ request: { headers } });
    }
  }
  return new NextResponse("Authentication required", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="trend-scout", charset="UTF-8"' } });
}

export const config = {
  matcher: ["/((?!api/cron|api/health|api/schwab/callback|_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png).*)"],
};
