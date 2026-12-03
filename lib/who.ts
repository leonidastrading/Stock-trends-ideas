/** Which login is making this request (server components and route handlers): 1 the owner, 2 the second login. */
import { headers } from "next/headers";
import { authUser, type Who } from "./auth";

/** The login of the current request; the owner when it cannot be told (a job, a build). */
export async function currentWho(): Promise<Who> {
  try {
    return authUser((await headers()).get("authorization")) ?? 1;
  } catch {
    return 1;
  }
}
