import { redirect } from "next/navigation";

/** Home 2 became Home: old links and bookmarks land there. */
export default function Home2() {
  redirect("/");
}
